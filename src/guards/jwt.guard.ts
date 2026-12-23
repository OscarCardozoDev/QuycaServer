import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  InternalServerErrorException,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { ALLOW_UNVERIFIED_KEY } from 'src/decorators/allow-unverified.decorator';
import type {
  AuthenticatedRequest,
  JwtPayload,
} from 'src/interface/jwtPayload';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const jwtSecret = this.configService.get<string>('config.jwtSecret');

    if (!jwtSecret) {
      throw new InternalServerErrorException('JWT_SECRET is not defined');
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractTokenFromCookies(request);

    if (!token) {
      throw new UnauthorizedException('Missing authentication cookie');
    }

    // 1️⃣ Verificar token
    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: jwtSecret,
      });
      request.user = payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }

    // Una cuenta desactivada pierde la sesión en el acto, no cuando vence el
    // access token (hasta 15 min). Son dos lookups por clave primaria por
    // request; `TenantGuard` ya hace otro. Sin fila en `Users` (onboarding,
    // antes del perfil) no hay nada que revisar.
    const [user, credential] = await Promise.all([
      this.prisma.users.findUnique({
        where: { uid: payload.uid },
        select: { isActive: true, name: true, lastName: true },
      }),
      this.prisma.credentials.findUnique({
        where: { uid: payload.uid },
        select: { isEmailVerified: true },
      }),
    ]);
    if (user && !user.isActive) {
      throw new UnauthorizedException('La cuenta está desactivada');
    }

    // Sin verificar, la cuenta puede tener el correo de otra persona. Lo seguro
    // es el comportamiento por defecto; la excepción se marca en la ruta.
    const allowUnverified = this.reflector.getAllAndOverride<boolean>(
      ALLOW_UNVERIFIED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!allowUnverified && !credential?.isEmailVerified) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verifica tu correo para continuar',
      });
    }

    if (user) request.auditActorName = `${user.name} ${user.lastName}`.trim();

    // Autorizar no es trabajo de este guard: el rol de la institución lo
    // revisa `ContextRoleGuard` y el del equipo de Quyca,
    // `PlatformPermissionGuard`. El `userType` no da permisos.
    return true;
  }

  private extractTokenFromCookies(
    request: AuthenticatedRequest,
  ): string | undefined {
    return request.cookies?.access_token;
  }
}
