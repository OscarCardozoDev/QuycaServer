import { setAuditTarget } from 'src/decorators/audit-target';
import {
  Injectable, Inject, NotFoundException, ConflictException, BadRequestException,
  ForbiddenException, HttpException, HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';
import { hashText } from 'src/utils/crypto.util';
import { randomBytes } from 'crypto';
import {
  CreateInvitationUseCase, RespondInvitationUseCase, ChangeMemberRoleUseCase, TransferDirectorUseCase,
} from './Institution.interface';
import { CreateInstitutionDto } from './Institution.dto';
import { toPlanFeatures } from './plan-features';
import { legalAcceptancesOf } from 'src/common/legal';
import { PLATFORM_SLUG } from 'src/modules/groups/Group.service';
import {
  DIRECTOR_ROLE,
  INVITABLE_ROLES,
  SUBDIRECTOR_ROLE,
  invitableRoles,
} from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';

/** Plan por defecto de toda institución nueva. El director lo cambia después. */
const DEFAULT_PLAN_SLUG = 'empirico';
/** Plan gratuito de los establecimientos (type VENUE). */
const VENUE_PLAN_SLUG = 'espacio';

/**
 * Vida de una invitación, en días. Es un tope absoluto, no un valor por
 * defecto: el cliente ya no puede pedir otra duración (ver CreateInvitationDto).
 */
export const INVITATION_EXPIRY_DAYS = 3;

const DAY_IN_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class InstitutionService {
  constructor(
    @Inject(PrismaService) private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async slugAvailable(slug: string): Promise<{ available: boolean }> {
    const found = await this.prismaService.institution.findUnique({
      where: { slug },
      select: { uid: true },
    });
    return { available: !found };
  }

  async createInstitution(data: CreateInstitutionDto): Promise<{ uid: string }> {
    // El plan ya no viene del caller: la institución nace en el gratuito y el
    // director elige después, una vez verificado el correo. Ver el spec de
    // onboarding multi-institución.
    const isVenue = data.type === 'VENUE';
    if (!isVenue && data.venueKind) {
      throw new BadRequestException('venueKind solo aplica a type VENUE');
    }
    const planSlug = isVenue ? VENUE_PLAN_SLUG : DEFAULT_PLAN_SLUG;
    const plan = await this.prismaService.subscriptionPlan.findUnique({
      where: { slug: planSlug },
    });
    if (!plan) {
      throw new NotFoundException(
        `Plan "${planSlug}" not found — run prisma:seed:static`,
      );
    }

    const existing = await this.prismaService.institution.findUnique({
      where: { slug: data.slug },
    });
    if (existing) throw new ConflictException('Institution slug already taken');

    const institutionTypeId = this.configService.get<string>('config.roles.institution');
    const hashedPassword = await hashText(data.password);
    const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const created = await this.prismaService.$transaction(async (tx) => {
      const institution = await tx.institution.create({
        data: {
          name: data.name,
          slug: data.slug,
          timezone: data.timezone,
          city: data.city,
          type: data.type,
          // El plan Espacio es gratuito: no hay prueba ni pantalla de planes.
          status: isVenue ? 'ACTIVE' : 'TRIAL',
          subscriptionPlanId: plan.uid,
          trialEndsAt: isVenue ? null : trialEndsAt,
          planChosenAt: isVenue ? new Date() : null,
          pendingVenueKind: isVenue ? data.venueKind : null,
        },
        select: { uid: true },
      });

      const credential = await tx.credentials.create({
        data: { mail: data.email, password: hashedPassword },
        select: { uid: true },
      });

      await tx.legalAcceptance.createMany({ data: legalAcceptancesOf(credential.uid) });

      await tx.users.create({
        data: {
          uid: credential.uid,
          name: data.representativeName,
          lastName: data.representativeLastName,
          username: data.slug,
          userTypeId: institutionTypeId!,
        },
      });

      await tx.userInstitution.create({
        data: {
          userId: credential.uid,
          institutionId: institution.uid,
          contextRole: DIRECTOR_ROLE,
        },
      });

      return institution;
    });
    // Ruta pública, sin tenant: la institución va explícita.
    domainEvents.emit('institution.registered', {}, created.uid);
    return created;
  }

  /** Datos del paso `venue` del onboarding. Institution es bootstrap: filtro explícito. */
  async getVenueStep(institutionId: string) {
    const i = await this.prismaService.institution.findUnique({
      where: { uid: institutionId },
      select: { name: true, city: true, pendingVenueKind: true },
    });
    if (!i?.pendingVenueKind) throw new NotFoundException('No hay paso de espacio pendiente');
    return { name: i.name, kind: i.pendingVenueKind, city: i.city };
  }

  async skipVenueStep(institutionId: string): Promise<void> {
    await this.prismaService.institution.update({
      where: { uid: institutionId },
      data: { pendingVenueKind: null },
    });
  }

  async getBySlug(slug: string, requesterUid: string) {
    const institution = await this.prismaService.institution.findUnique({
      where: { slug },
      include: { subscriptionPlan: true },
    });
    if (!institution) throw new NotFoundException('Institution not found');

    const membership = await this.prismaService.userInstitution.findUnique({
      where: { userId_institutionId: { userId: requesterUid, institutionId: institution.uid } }
    });

    if (!membership || !membership.isActive) {
      throw new ForbiddenException('User is not a member of this institution');
    }

    return institution;
  }

  async update(id: string, data: { name?: string; city?: string; semesterEndDate?: Date }): Promise<{ uid: string }> {
    const institution = await this.prismaService.institution.findUnique({ where: { uid: id } });
    if (!institution) throw new NotFoundException('Institution not found');
    setAuditTarget({ type: 'institution', id, label: data.name ?? institution.name });
    await this.prismaService.institution.update({ where: { uid: id }, data });
    return { uid: id };
  }

  /**
   * Crea la invitación y le manda el link por correo al invitado.
   *
   * El correo NO es opcional ni decorativo: la invitación existe justamente
   * para alguien que todavía no tiene cuenta y por lo tanto no puede entrar a
   * ver "mis invitaciones". Sin el correo, la única forma de que le llegue el
   * link es que el director lo copie y lo mande por su cuenta.
   *
   * FALLA BLANDA A PROPÓSITO: si Resend falla, la invitación YA está creada y
   * el token ya es válido. Devolver 500 no la borraría — dejaría al director
   * creyendo que no pasó nada y reintentando, y cada reintento genera OTRA
   * fila PENDING con otro token para el mismo correo. La invitación seguiría
   * funcionando por el link que igual se devuelve, así que el error 500 no
   * protegería nada y sí ensuciaría la tabla. Por eso se loguea, se sigue, y
   * la respuesta lleva `emailSent` para que la pantalla del director pueda
   * decir "no se pudo enviar el correo, copiá el link" en lugar de mentir.
   */
  async createInvitation(
    data: CreateInvitationUseCase,
  ): Promise<{ uid: string; token: string; emailSent: boolean }> {
    const allowed = INVITABLE_ROLES[data.institutionType] as readonly string[];
    if (!allowed.includes(data.targetRole)) {
      throw new BadRequestException('Esta institución no admite ese rol');
    }
    if (!invitableRoles(data.institutionType, data.contextRole).includes(data.targetRole)) {
      throw new ForbiddenException('Solo el director invita Gerentes de espacio');
    }
    await this.assertCanInvite(data.institutionId, data.toEmail);
    const token = randomBytes(32).toString('hex');
    // La expiración se calcula acá y solo acá: no depende de nada que mande el
    // cliente. Ver INVITATION_EXPIRY_DAYS.
    const expiresAt = new Date(Date.now() + INVITATION_EXPIRY_DAYS * DAY_IN_MS);

    const invitation = await this.prismaService.institutionInvitation.create({
      data: {
        institutionId: data.institutionId,
        toEmail: data.toEmail,
        targetRole: data.targetRole,
        token,
        expiresAt,
      },
      select: { uid: true, token: true },
    });

    const emailSent = await this.sendInvitationEmail({
      institutionId: data.institutionId,
      toEmail: data.toEmail,
      targetRole: data.targetRole,
      token,
      expiresAt,
    });

    // Si ya tiene cuenta, también le llega a la campana.
    domainEvents.emit('institution.invited', { toEmail: data.toEmail }, data.institutionId);
    return { ...invitation, emailSent };
  }

  /**
   * Una invitación sobra si la persona ya es miembro activo o si ya tiene una
   * pendiente y vigente: la segunda duplicaba el correo y el registro.
   * `Credentials` e `InstitutionInvitation` son bootstrap: el filtro va explícito.
   */
  private async assertCanInvite(institutionId: string, toEmail: string) {
    const credential = await this.prismaService.credentials.findUnique({
      where: { mail: toEmail },
      select: { uid: true },
    });
    if (credential) {
      const member = await this.prismaService.userInstitution.findFirst({
        where: { userId: credential.uid, institutionId, isActive: true },
        select: { uid: true },
      });
      if (member) throw new ConflictException('Esa persona ya es miembro activo de la institución');
    }
    const pending = await this.prismaService.institutionInvitation.findFirst({
      where: { institutionId, toEmail, status: 'PENDING', expiresAt: { gt: new Date() } },
      select: { uid: true },
    });
    if (pending) throw new ConflictException('Ya hay una invitación pendiente para ese correo');
  }

  /**
   * Manda el correo de invitación. Devuelve si salió o no; nunca lanza — ver
   * el comentario de createInvitation.
   */
  private async sendInvitationEmail(params: {
    institutionId: string;
    toEmail: string;
    targetRole: string;
    token: string;
    expiresAt: Date;
  }): Promise<boolean> {
    try {
      const emailFrom = this.configService.get<string>('config.emailFrom');
      const resendKey = this.configService.get<string>('config.resendKey');
      // Base pública del frontend. NO se hardcodea localhost: el link va a la
      // casilla de una persona que puede abrirlo desde cualquier lado. Ver
      // config.frontendUrl (FRONTEND_URL, con fallback a CORS_URL_FRONT).
      const frontendUrl = this.configService.get<string>('config.frontendUrl');

      if (!emailFrom || !frontendUrl) {
        console.error(
          'No se envió la invitación por correo: falta config.emailFrom o config.frontendUrl',
        );
        return false;
      }

      // Institution y Roles son modelos bootstrap / globales: el where va
      // explícito. El nombre del rol sale de la tabla Roles para no tener una
      // segunda tabla de etiquetas en español que se desincronice; si el rol
      // no está sembrado, se muestra el slug antes que fallar el envío.
      const [institution, role] = await Promise.all([
        this.prismaService.institution.findUnique({
          where: { uid: params.institutionId },
          select: { name: true },
        }),
        this.prismaService.roles.findUnique({
          where: { slug: params.targetRole },
          select: { name: true },
        }),
      ]);

      const institutionName = institution?.name ?? 'una institución en Quyca';
      const roleName = role?.name ?? params.targetRole;
      const link = `${frontendUrl.replace(/\/+$/, '')}/invitation/${params.token}`;
      const vence = params.expiresAt.toLocaleDateString('es-CO', {
        day: '2-digit', month: 'long', year: 'numeric',
      });

      const resend = new Resend(resendKey);
      const { error } = await resend.emails.send({
        from: emailFrom,
        to: params.toEmail,
        subject: `${institutionName} te invitó a Quyca`,
        text: [
          `${institutionName} te invitó a unirte a Quyca como ${roleName}.`,
          '',
          `Para aceptar la invitación, entrá acá: ${link}`,
          '',
          `La invitación vence el ${vence} (${INVITATION_EXPIRY_DAYS} días desde hoy).`,
          'Si todavía no tenés cuenta, el mismo link te deja crearla.',
          '',
          'Si no esperabas esta invitación, ignorá este correo.',
        ].join('\n'),
      });

      if (error) {
        console.error('Error enviando la invitación por correo:', error);
        return false;
      }

      return true;
    } catch (error) {
      console.error('Error enviando la invitación por correo:', error);
      return false;
    }
  }

  async getInvitations(institutionId: string) {
    return this.prismaService.institutionInvitation.findMany({
      where: { institutionId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Invitaciones vigentes dirigidas al usuario autenticado.
   *
   * El correo se lee de Credentials EN LA BASE, no del JWT: el token solo
   * lleva `uid` y `userTypeId`. Mismo patrón que respondToInvitation().
   *
   * InstitutionInvitation es modelo bootstrap — no pasa por la extensión de
   * Prisma, así que las tres condiciones del where van escritas a mano y son
   * las que definen "vigente": dirigida a mi correo, PENDING, y sin vencer.
   *
   * NO lleva TenantGuard, y es deliberado: una invitación es, por definición,
   * de una institución donde el usuario TODAVÍA NO es miembro. El TenantGuard
   * valida membresía activa contra el X-Institution-Slug, así que montarlo acá
   * devolvería 403 exactamente en el único caso que este endpoint existe para
   * resolver. El aislamiento lo da el filtro por correo, no el tenant.
   */
  async getMyInvitations(userId: string) {
    const credential = await this.prismaService.credentials.findUnique({
      where: { uid: userId },
      select: { mail: true },
    });
    if (!credential) throw new NotFoundException('Credentials not found');

    return this.prismaService.institutionInvitation.findMany({
      where: {
        toEmail: credential.mail,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
      },
      select: {
        uid: true,
        token: true,
        // `toEmail` es el correo del propio usuario que consulta, así que no
        // filtra nada de nadie más; `status` es siempre PENDING por el where,
        // pero se devuelve para que la tarjeta comparta forma con la de las
        // invitaciones enviadas y no haya dos contratos parecidos pero
        // distintos.
        toEmail: true,
        status: true,
        targetRole: true,
        expiresAt: true,
        createdAt: true,
        institution: { select: { uid: true, name: true, slug: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Una invitación ajena responde 404, igual que un token inexistente: no se
  // confirma que exista ni se expone a quién iba.
  async getInvitationByToken(token: string, userId: string) {
    const credential = await this.prismaService.credentials.findUnique({
      where: { uid: userId },
      select: { mail: true },
    });
    const invitation = credential
      ? await this.prismaService.institutionInvitation.findFirst({
          where: { token, toEmail: credential.mail },
          select: {
            token: true,
            status: true,
            targetRole: true,
            expiresAt: true,
            institution: { select: { uid: true, name: true, slug: true } },
          },
        })
      : null;
    if (!invitation) throw new NotFoundException('Invitation not found');
    return invitation;
  }

  async respondToInvitation(data: RespondInvitationUseCase): Promise<{ status: string }> {
    const invitation = await this.prismaService.institutionInvitation.findUnique({
      where: { token: data.token },
    });

    if (!invitation) throw new NotFoundException('Invitation not found');
    if (invitation.status !== 'PENDING') {
      throw new BadRequestException('Invitation already responded');
    }
    if (invitation.expiresAt < new Date()) {
      throw new BadRequestException('Invitation has expired');
    }

    const credential = await this.prismaService.credentials.findUnique({
      where: { uid: data.userId },
      select: { mail: true },
    });
    if (!credential || invitation.toEmail !== credential.mail) {
      throw new BadRequestException('This invitation was not sent to your email');
    }

    if (!data.accept) {
      await this.prismaService.institutionInvitation.update({
        where: { token: data.token },
        data: { status: 'REJECTED', respondedAt: new Date(), toUserId: data.userId },
      });
      domainEvents.emit(
        'institution.invitation_answered',
        { accepted: false, actorId: data.userId },
        invitation.institutionId,
      );
      return { status: 'REJECTED' };
    }

    const key = { userId: data.userId, institutionId: invitation.institutionId };
    const current = await this.prismaService.userInstitution.findUnique({
      where: { userId_institutionId: key },
      select: { isActive: true },
    });

    // Quien ya es miembro activo no cambia de rol por aceptar. Quien no lo es
    // —nuevo, desactivado o que salió— entra con el rol de la invitación
    //, siempre que el plan tenga lugar.
    if (!current?.isActive) {
      await this.assertPlanHasRoomForMember(invitation.institutionId);
      await this.prismaService.userInstitution.upsert({
        where: { userId_institutionId: key },
        create: { ...key, contextRole: invitation.targetRole },
        update: { contextRole: invitation.targetRole, isActive: true, leftAt: null, joinedAt: new Date() },
      });
    }

    await this.prismaService.institutionInvitation.update({
      where: { token: data.token },
      data: { status: 'ACCEPTED', respondedAt: new Date(), toUserId: data.userId },
    });

    domainEvents.emit(
      'institution.invitation_answered',
      { accepted: true, actorId: data.userId },
      invitation.institutionId,
    );
    return { status: 'ACCEPTED' };
  }

  /**
   * El tope de usuarios del plan, como `maxGroups` para los grupos: 402 y el
   * mensaje nombra el plan. Cuentan las membresías activas; las invitaciones
   * pendientes no ocupan lugar.
   */
  private async assertPlanHasRoomForMember(institutionId: string) {
    const institution = await this.prismaService.institution.findUnique({
      where: { uid: institutionId },
      select: { subscriptionPlan: { select: { name: true, maxUsers: true } } },
    });
    const plan = institution?.subscriptionPlan;
    if (!plan || plan.maxUsers === null) return;
    const current = await this.prismaService.userInstitution.count({
      where: { institutionId, isActive: true },
    });
    if (current >= plan.maxUsers) {
      throw new HttpException(
        `El plan ${plan.name} permite ${plan.maxUsers} usuarios y la institución ya tiene ${current}. ` +
          'Pedile al director que suba de plan.',
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  }

  /**
   * Planes disponibles para el alta y el cambio de plan.
   *
   * SubscriptionPlan NO está en SCOPED_MODELS, así que la extensión de Prisma
   * ni lo mira: este método es público y NO necesita runWithoutTenant().
   * Agregárselo "por las dudas" sugeriría una protección que no existe.
   *
   * stripePriceId queda fuera del select a propósito: es un identificador de
   * facturación, no información de producto.
   *
   * `features` sigue saliendo como array de slugs crudos — es el contrato que
   * usa FeatureGuard y hay frontend que lo compara. Las etiquetas en español
   * van aparte, en `featureLabels`, para que el cliente tenga qué pintar sin
   * que nadie se vea tentado a renombrar un slug para que "se lea mejor".
   */
  async listPlans() {
    const plans = await this.prismaService.subscriptionPlan.findMany({
      where: { isActive: true },
      select: {
        uid: true, name: true, slug: true,
        features: true, maxUsers: true, maxGroups: true, maxStorageMb: true,
        priceUsd: true,
      },
      orderBy: { priceUsd: 'asc' },
    });

    return plans.map((plan) => ({
      ...plan,
      // Se puede elegir hoy sin pagar. Con precio y `true`, la pantalla muestra
      // "Gratis por ahora" y el precio tachado.
      isFreeNow: !this.requiresPayment(plan),
      featureLabels: toPlanFeatures(plan.features),
    }));
  }

  /** `PLANS_FREE=true` deja elegir los planes con precio sin cobrar. */
  private requiresPayment(plan: { priceUsd: unknown }): boolean {
    return !this.configService.get<boolean>('config.plansFree') && Number(plan.priceUsd ?? 0) > 0;
  }

  /**
   * Cambia el plan de la institución, o solo sella la decisión si planSlug es
   * null ("seguir con el gratuito").
   *
   * Institution es modelo bootstrap: no pasa por la extensión, el where va
   * explícito. El institutionId lo resuelve el TenantGuard desde el header.
   *
   * Con `PLANS_FREE` apagado, solo los planes gratuitos: no hay pasarela. Un
   * plan pago lo asigna el Superadministrador con `assignPlan`, después de
   * cobrarlo por fuera. No toca `status` ni `trialEndsAt`.
   */
  async changePlan(
    institutionId: string,
    planSlug: string | null,
  ): Promise<{ uid: string }> {
    if (!planSlug) {
      await this.prismaService.institution.update({
        where: { uid: institutionId },
        data: { planChosenAt: new Date() },
      });
      return { uid: institutionId };
    }

    const plan = await this.prismaService.subscriptionPlan.findUnique({
      where: { slug: planSlug },
    });
    if (!plan) throw new NotFoundException(`Plan "${planSlug}" not found`);
    if (this.requiresPayment(plan)) {
      throw new HttpException(
        `El plan ${plan.name} es pago y todavía no se puede contratar desde aquí. Escríbenos para activarlo.`,
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    await this.prismaService.institution.update({
      where: { uid: institutionId },
      data: { subscriptionPlanId: plan.uid, planChosenAt: new Date() },
    });

    return { uid: institutionId };
  }

  /**
   * El Superadministrador asigna cualquier plan, pago incluido, una vez
   * cobrado por fuera. La institución deja el período de prueba.
   */
  async assignPlan(institutionId: string, planSlug: string): Promise<{ uid: string }> {
    const plan = await this.prismaService.subscriptionPlan.findUnique({ where: { slug: planSlug } });
    if (!plan) throw new NotFoundException(`Plan "${planSlug}" not found`);
    await this.prismaService.institution.update({
      where: { uid: institutionId },
      data: { subscriptionPlanId: plan.uid, planChosenAt: new Date(), status: 'ACTIVE' },
    });
    return { uid: institutionId };
  }

  /**
   * El usuario se va de una institución por decisión propia.
   *
   * No es lo mismo que `deactivateUser`: ahí un director da de baja a otro, acá
   * cada quien se da de baja a sí mismo. Por eso el endpoint no lleva
   * TenantGuard — se puede salir de una institución que no es la activa — y el
   * `userId` sale del JWT, nunca del body.
   *
   * `UserInstitution` es un modelo bootstrap: no pasa por la extensión de
   * tenant, así que todos los filtros de acá son explícitos y obligatorios.
   *
   * Baja lógica (`isActive: false` + `leftAt`), no borrado: la membresía es la
   * historia de por dónde pasó una persona, y `@@unique([userId,
   * institutionId])` haría que un reingreso chocara con la fila vieja.
   */
  async leaveInstitution(
    userId: string,
    institutionId: string,
  ): Promise<{ uid: string }> {
    const membership = await this.prismaService.userInstitution.findUnique({
      where: { userId_institutionId: { userId, institutionId } },
      include: { institution: { select: { slug: true } } },
    });

    if (!membership || !membership.isActive) {
      throw new NotFoundException('No sos miembro activo de esta institución');
    }

    // quyca-platform es donde vive el artista independiente cuando no
    // pertenece a ninguna otra: salir de ahí deja la cuenta sin ningún lugar
    // donde publicar, y el onboarding la volvería a crear en el próximo login.
    if (membership.institution.slug === PLATFORM_SLUG) {
      throw new ConflictException(
        'No podés salir de Quyca: es tu espacio propio dentro de la plataforma',
      );
    }

    // Una institución sin director queda huérfana: nadie puede nombrar
    // subdirectores ni traspasar la dirección. Hay un solo director, así que
    // primero la traspasa.
    if (membership.contextRole === DIRECTOR_ROLE) {
      throw new ConflictException(
        'Sos el director: traspasá la dirección antes de salir de la institución',
      );
    }

    await this.prismaService.userInstitution.update({
      where: { userId_institutionId: { userId, institutionId } },
      data: { isActive: false, leftAt: new Date() },
    });

    return { uid: institutionId };
  }

  /**
   * Nombra subdirector a un miembro o lo pasa a otro rol que la institución
   * admite. El director no cambia de rol por acá: traspasa la dirección.
   */
  async changeMemberRole({ institutionId, institutionType, userId, role }: ChangeMemberRoleUseCase) {
    const allowed: readonly string[] = [SUBDIRECTOR_ROLE, ...INVITABLE_ROLES[institutionType]];
    if (!allowed.includes(role)) {
      throw new BadRequestException(`Esta institución no admite el rol ${role}`);
    }
    const membership = await this.prismaService.userInstitution.findUnique({
      where: { userId_institutionId: { userId, institutionId } },
      select: { contextRole: true, isActive: true, user: { select: { name: true, lastName: true } } },
    });
    if (!membership?.isActive) throw new NotFoundException('No es miembro activo de la institución');
    setAuditTarget({
      type: 'member',
      id: userId,
      label: `${membership.user.name} ${membership.user.lastName}`,
    });
    if (membership.contextRole === DIRECTOR_ROLE) {
      throw new ConflictException('El director cambia de rol solo al traspasar la dirección');
    }
    await this.prismaService.userInstitution.update({
      where: { userId_institutionId: { userId, institutionId } },
      data: { contextRole: role },
    });
    return { userId, role };
  }

  /**
   * El subdirector pasa a director y el director a subdirector, en una
   * transacción: la institución nunca queda con cero ni con dos directores.
   */
  async transferDirector({ institutionId, directorId, userId }: TransferDirectorUseCase) {
    if (userId === directorId) throw new ConflictException('Ya sos el director');
    const user = await this.prismaService.users.findUnique({
      where: { uid: userId },
      select: { name: true, lastName: true },
    });
    setAuditTarget({ type: 'member', id: userId, label: user ? `${user.name} ${user.lastName}` : null });
    await this.prismaService.$transaction(async (tx) => {
      const promoted = await tx.userInstitution.updateMany({
        where: { userId, institutionId, contextRole: SUBDIRECTOR_ROLE, isActive: true },
        data: { contextRole: DIRECTOR_ROLE },
      });
      if (promoted.count !== 1) {
        throw new ConflictException('La dirección solo se traspasa a un subdirector activo');
      }
      const demoted = await tx.userInstitution.updateMany({
        where: { userId: directorId, institutionId, contextRole: DIRECTOR_ROLE, isActive: true },
        data: { contextRole: SUBDIRECTOR_ROLE },
      });
      if (demoted.count !== 1) throw new ConflictException('Ya no sos el director');
    });
    return { userId, role: DIRECTOR_ROLE };
  }
}
