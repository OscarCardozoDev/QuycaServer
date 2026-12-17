import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'src/prisma/prisma.service';
import type { AuthenticatedRequest } from 'src/interface/jwtPayload';
import { PLATFORM_SLUG } from 'src/modules/groups/Group.service';
import {
  PLATFORM_PERMISSIONS,
  PLATFORM_PERMISSION_KEY,
  type PlatformPermission,
} from './permissions';

/**
 * Resuelve el rol del equipo de Quyca con la membresía activa en
 * `quyca-platform`, sin importar la institución activa ni el `userType`.
 * Corre después de `AuthGuard`.
 */
@Injectable()
export class PlatformPermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permissions = this.reflector.getAllAndOverride<PlatformPermission[]>(
      PLATFORM_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!permissions?.length) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    // UserInstitution es bootstrap: el filtro de institución va explícito.
    const membership = await this.prisma.userInstitution.findFirst({
      where: {
        userId: request.user.uid,
        isActive: true,
        institution: { slug: PLATFORM_SLUG },
      },
      select: { contextRole: true },
    });
    // Cualquiera de los permisos alcanza.
    const roles = permissions.flatMap((p) => PLATFORM_PERMISSIONS[p] as readonly string[]);
    if (!membership || !roles.includes(membership.contextRole)) {
      throw new ForbiddenException(
        'No tenés permiso para esta acción de la plataforma',
      );
    }
    request.platformRole = membership.contextRole;
    return true;
  }
}
