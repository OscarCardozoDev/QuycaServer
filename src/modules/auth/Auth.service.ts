import {
  Injectable,
  Inject,
  BadRequestException,
  NotFoundException,
  InternalServerErrorException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';
import { LoginDto, RegisterDto } from './Auth.dto';
import {
  GetCredentialResult,
  CredentialWithoutProfile,
} from './Auth.interface';
import { resolveOnboardingSteps, OnboardingStep } from './onboarding-steps';
import { PLATFORM_SLUG } from 'src/modules/groups/Group.service';
import { hashText } from 'src/utils/crypto.util';
import { legalAcceptancesOf } from 'src/common/legal';
import { randomInt } from 'crypto';
import { can } from 'src/permissions/permissions';

/** Intentos fallidos por código antes de anularlo. */
export const MAX_CODE_ATTEMPTS = 5;
/** Códigos de verificación que una cuenta puede pedir por hora. */
export const MAX_CODES_PER_HOUR = 5;

/**
 * Código de recuperación rechazado. Mismo mensaje para los dos motivos (no
 * revela nada); el motivo es para el registro de auditoría.
 */
export class ResetCodeRejectedException extends BadRequestException {
  constructor(readonly reason: 'wrong_code' | 'expired_code') {
    super('Código inválido o expirado');
  }
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async getCredentialByEmail(
    mail: string,
  ): Promise<GetCredentialResult | null> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { mail },
      select: { uid: true, mail: true, password: true },
    });

    if (!credential) return null;

    const userProfile = await this.prismaService.users.findUnique({
      where: { uid: credential.uid },
      select: { userTypeId: true, isActive: true },
    });

    return {
      uid: credential.uid,
      password: credential.password,
      userTypeId: userProfile?.userTypeId ?? null,
      // Sin perfil todavía (onboarding) cuenta como activa.
      isActive: userProfile?.isActive ?? true,
      nextSteps: await this.getOnboardingSteps(credential.uid, credential.mail),
    };
  }

  /**
   * Único lugar donde se arma el `OnboardingState`. Lo usan el login y el
   * registro: cuando cada uno lo resolvía por su cuenta, el alta de artista
   * terminaba con la lista de pasos escrita a mano en el frontend y un
   * profesor invitado que se registraba nunca llegaba a `accept-invitation`.
   *
   * Consulta `isEmailVerified` y `hasProfile` por su cuenta a propósito: son
   * dos lookups por clave primaria, y es el precio de que no exista una
   * segunda copia de estas reglas.
   */
  async getOnboardingSteps(
    uid: string,
    mail: string,
  ): Promise<OnboardingStep[]> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { uid },
      select: { isEmailVerified: true },
    });

    const userProfile = await this.prismaService.users.findUnique({
      where: { uid },
      select: { uid: true, telNumber: true, gender: true },
    });

    // UserInstitution e Institution son modelos bootstrap: no pasan por la
    // extensión de Prisma, así que cada filtro va escrito a mano.
    const memberships = await this.prismaService.userInstitution.findMany({
      where: { userId: uid, isActive: true },
      select: { contextRole: true, institution: { select: { planChosenAt: true, pendingVenueKind: true } } },
    });

    // El paso `choose-plan` es de quien puede elegir el plan.
    const planMembership = memberships.find((m) => can(m.contextRole, 'institution.plan'));

    const pendingInvitation =
      await this.prismaService.institutionInvitation.findFirst({
        where: {
          toEmail: mail,
          status: 'PENDING',
          expiresAt: { gt: new Date() },
        },
        select: { uid: true },
      });

    const platform = await this.prismaService.institution.findUnique({
      where: { slug: PLATFORM_SLUG },
      select: { uid: true },
    });

    // UsersGroups es tabla puente y no lleva institutionId: se acota por la
    // relación al grupo.
    const platformGroup = platform
      ? await this.prismaService.usersGroups.findFirst({
          where: { userId: uid, group: { institutionId: platform.uid } },
          select: { uid: true },
        })
      : null;

    return resolveOnboardingSteps({
      isEmailVerified: Boolean(credential?.isEmailVerified),
      hasProfile: Boolean(userProfile),
      profileIncomplete: Boolean(userProfile) && (!userProfile?.telNumber || !userProfile?.gender),
      hasPendingInvitation: Boolean(pendingInvitation),
      isRector: Boolean(planMembership),
      institutionNeedsPlan: planMembership?.institution.planChosenAt == null,
      venueStepPending: planMembership?.institution.pendingVenueKind != null,
      hasPlatformGroup: Boolean(platformGroup),
    });
  }

  /** Los pasos de una sesión ya abierta, para retomar el registro al recargar. */
  async getOnboardingStepsOf(uid: string): Promise<OnboardingStep[]> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { uid },
      select: { mail: true },
    });
    if (!credential) throw new NotFoundException('Credencial no encontrada');
    return this.getOnboardingSteps(uid, credential.mail);
  }

  /** La cuenta y la prueba de que aceptó los documentos nacen juntas o no nacen. */
  async setCredentialData({ mail, password }: RegisterDto): Promise<{ uid: string }> {
    return this.prismaService.$transaction(async (tx) => {
      const credential = await tx.credentials.create({
        data: { mail, password },
        select: { uid: true },
      });
      await tx.legalAcceptance.createMany({ data: legalAcceptancesOf(credential.uid) });
      return credential;
    });
  }

  async putPasswordByEmail(auth: { mail: string; password: string }): Promise<void> {
    // passwordChangedAt se escribe en el MISMO update que la contraseña
    // (mismo objeto `data`, misma sentencia UPDATE de Postgres) para que la
    // futura revocación de refresh tokens (tarea 3) tenga un punto de corte
    // atómico. Escribirlo en un update separado reabre el hueco que describe
    // documentacion/Decisiones/Almacenamiento-de-Refresh-Tokens.md.
    await this.prismaService.credentials.update({
      where: { mail: auth.mail },
      data: { password: auth.password, passwordChangedAt: new Date() },
    });
  }

  async sendVerificationCode(uid: string): Promise<void> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { uid },
      select: { mail: true },
    });
    if (!credential) throw new NotFoundException('Credencial no encontrada');

    // Por cuenta y no por IP: `send-code` no trae correo en el body, así que
    // el throttler global lo contaría por IP y un laboratorio detrás de un NAT
    // se bloquearía entero. Cada envío es un correo pagado por Quyca.
    const recent = await this.prismaService.verificationCodes.count({
      where: { credentialUid: uid, createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } },
    });
    if (recent >= MAX_CODES_PER_HOUR) {
      throw new HttpException(
        'Pediste demasiados códigos. Espera una hora o usa el último que te llegó.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.createAndSendCode({
      credentialUid: uid,
      toEmail: credential.mail,
      subject: 'Código de verificación - Quyca',
      text: `Tu código de verificación es: {CODE}\n\nEste código expira en 10 minutos.`,
    });
  }

  async verifyEmailCode(
    uid: string,
    code: string,
  ): Promise<{ verified: boolean }> {
    // Solo cuenta el último código: crear uno anula los anteriores. Si se
    // anuló por intentos, se sigue respondiendo 429 hasta que pida otro, para
    // que la pantalla diga qué hacer en vez de "inválido o expirado".
    const latest = await this.prismaService.verificationCodes.findFirst({
      where: { credentialUid: uid },
      orderBy: { createdAt: 'desc' },
    });

    if (latest && latest.attempts >= MAX_CODE_ATTEMPTS) {
      throw this.tooManyAttempts();
    }

    const active =
      latest && !latest.usedAt && latest.expiresAt > new Date() ? latest : null;

    if (!active) throw new BadRequestException('Código inválido o expirado');

    // Sin tope, 6 dígitos se adivinan probando. El intento se cobra ANTES de
    // comparar, con la condición en el `where`: varias peticiones a la vez no
    // pueden evaluar más de MAX_CODE_ATTEMPTS códigos entre todas.
    const claimed = await this.prismaService.verificationCodes.updateMany({
      where: { uid: active.uid, usedAt: null, attempts: { lt: MAX_CODE_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) throw this.tooManyAttempts();

    if (active.code !== code) {
      // Al quinto fallo el código se anula y hay que pedir otro.
      const exhausted = await this.prismaService.verificationCodes.updateMany({
        where: { uid: active.uid, usedAt: null, attempts: { gte: MAX_CODE_ATTEMPTS } },
        data: { usedAt: new Date() },
      });
      if (exhausted.count > 0) throw this.tooManyAttempts();
      throw new BadRequestException('Código inválido o expirado');
    }

    await this.prismaService.verificationCodes.update({
      where: { uid: active.uid },
      data: { usedAt: new Date() },
    });

    await this.prismaService.credentials.update({
      where: { uid },
      data: { isEmailVerified: true },
    });

    return { verified: true };
  }

  private tooManyAttempts(): HttpException {
    return new HttpException(
      'Demasiados intentos con este código. Pide uno nuevo.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  async getCredentialsWithoutProfile(): Promise<CredentialWithoutProfile[]> {
    return this.prismaService.$queryRaw<CredentialWithoutProfile[]>`
      SELECT uid::text, mail, "createdAt"
      FROM "Credentials"
      WHERE uid NOT IN (SELECT uid FROM "Users")
      ORDER BY "createdAt" DESC
    `;
  }

  async sendPasswordResetCode(mail: string): Promise<void> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { mail },
      select: { uid: true },
    });
    if (!credential) return; // Do not reveal whether the email exists

    // Sin esperar: tardar lo que tarda Resend solo cuando la cuenta existe
    // delata qué correos tienen cuenta. El fallo queda en el log.
    void this.createAndSendCode({
      credentialUid: credential.uid,
      toEmail: mail,
      subject: 'Recuperar contraseña - Quyca',
      text: `Tu código para recuperar la contraseña es: {CODE}\n\nEste código expira en 10 minutos.\n\nSi no solicitaste este cambio, ignora este correo.`,
    }).catch((error) =>
      console.error('Error enviando el código de recuperación:', error),
    );
  }

  async resetPassword(
    mail: string,
    code: string,
    newPassword: string,
  ): Promise<void> {
    const credential = await this.prismaService.credentials.findUnique({
      where: { mail },
      select: { uid: true },
    });

    if (!credential) {
      throw new BadRequestException('Código inválido o expirado');
    }

    const record = await this.prismaService.verificationCodes.findFirst({
      where: { credentialUid: credential.uid, code, usedAt: null },
    });

    if (!record) throw new ResetCodeRejectedException('wrong_code');
    if (record.expiresAt <= new Date()) throw new ResetCodeRejectedException('expired_code');

    await this.prismaService.verificationCodes.update({
      where: { uid: record.uid },
      data: { usedAt: new Date() },
    });

    const hashedPassword = await hashText(newPassword);
    await this.putPasswordByEmail({ mail, password: hashedPassword });
  }

  private async createAndSendCode(params: {
    credentialUid: string;
    toEmail: string;
    subject: string;
    text: string;
  }): Promise<void> {
    const resendKey = this.configService.get<string>('config.resendKey');
    const emailFrom = this.configService.get<string>('config.emailFrom');
    const resend = new Resend(resendKey);

    if (!emailFrom) {
      throw new Error('config.emailFrom no está configurado');
    }

    await this.prismaService.verificationCodes.updateMany({
      where: { credentialUid: params.credentialUid, usedAt: null },
      data: { usedAt: new Date() },
    });

    const code = randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await this.prismaService.verificationCodes.create({
      data: { credentialUid: params.credentialUid, code, expiresAt },
    });

    const { error } = await resend.emails.send({
      from: emailFrom,
      to: params.toEmail,
      subject: params.subject,
      text: params.text.replace('{CODE}', code),
    });

    if (error) {
      console.error('Error sending email:', error);
      throw new InternalServerErrorException('Error al enviar el correo');
    }
  }
}
