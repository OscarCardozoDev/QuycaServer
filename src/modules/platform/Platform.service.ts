import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import type { Prisma } from 'src/generated/prisma/client';
import { PLATFORM_SLUG } from 'src/modules/groups/Group.service';
import { domainEvents } from 'src/events/domain-events';
import {
  DIRECTOR_ROLE,
  PLATFORM_ROLES,
  platformPermissionsOf,
  type PlatformPermission,
  type PlatformRole,
} from 'src/permissions/permissions';

// Al quitarle el rol del equipo, la persona sigue en quyca-platform como
// autodidacta: pierde los permisos, no la cuenta.
const ROLE_AFTER_REMOVAL = 'self-taught';

const INSTITUTION_SELECT = {
  uid: true,
  name: true,
  slug: true,
  type: true,
  reviewStatus: true,
  createdAt: true,
  subscriptionPlan: { select: { slug: true, name: true } },
  userInstitutions: {
    where: { contextRole: DIRECTOR_ROLE, isActive: true },
    select: { user: { select: { uid: true, name: true, lastName: true } } },
    take: 1,
  },
} as const satisfies Prisma.InstitutionSelect;

const TEAM_SELECT = {
  contextRole: true,
  joinedAt: true,
  user: { select: { uid: true, name: true, lastName: true, username: true } },
} as const satisfies Prisma.UserInstitutionSelect;

export type ReviewInstitution = Prisma.InstitutionGetPayload<{
  select: typeof INSTITUTION_SELECT;
}>;
export type TeamMember = Prisma.UserInstitutionGetPayload<{
  select: typeof TEAM_SELECT;
}>;

/**
 * Equipo de Quyca (AB#62). Todo acá es cross-tenant y sobre modelos
 * bootstrap (`Institution`, `UserInstitution`): los filtros van explícitos.
 */
@Injectable()
export class PlatformService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private platformMembers(where: Prisma.UserInstitutionWhereInput = {}) {
    return { ...where, isActive: true, institution: { slug: PLATFORM_SLUG } };
  }

  async permissionsOf(uid: string): Promise<PlatformPermission[]> {
    const m = await this.prisma.userInstitution.findFirst({
      where: this.platformMembers({ userId: uid }),
      select: { contextRole: true },
    });
    return platformPermissionsOf(m?.contextRole);
  }

  listInstitutions(
    reviewStatus?: ReviewInstitution['reviewStatus'],
  ): Promise<ReviewInstitution[]> {
    return this.prisma.institution.findMany({
      where: {
        slug: { not: PLATFORM_SLUG },
        ...(reviewStatus ? { reviewStatus } : {}),
      },
      select: INSTITUTION_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  async reviewInstitution(
    uid: string,
    reviewStatus: 'APPROVED' | 'SUSPENDED',
  ): Promise<ReviewInstitution> {
    const inst = await this.prisma.institution.findUnique({
      where: { uid },
      select: { slug: true },
    });
    if (!inst) throw new NotFoundException('La institución no existe');
    // Suspender la plataforma dejaría afuera a todo el equipo, incluido quien
    // podría reactivarla.
    if (inst.slug === PLATFORM_SLUG) {
      throw new BadRequestException('quyca-platform no se revisa');
    }
    const updated = await this.prisma.institution.update({
      where: { uid },
      data: { reviewStatus },
      select: INSTITUTION_SELECT,
    });
    // Ruta de plataforma: el tenant del request no es el de la institución.
    domainEvents.emit('institution.reviewed', { status: reviewStatus }, uid);
    return updated;
  }

  listTeam(): Promise<TeamMember[]> {
    return this.prisma.userInstitution.findMany({
      where: this.platformMembers({ contextRole: { in: [...PLATFORM_ROLES] } }),
      select: TEAM_SELECT,
      orderBy: { joinedAt: 'asc' },
    });
  }

  /**
   * Da un rol del equipo. La cuenta tiene que existir, con el correo
   * verificado y el perfil creado; no se crean credenciales. Lo usan la
   * pantalla del equipo y `bun run platform:grant`.
   */
  async grant(mail: string, role: PlatformRole): Promise<TeamMember> {
    const cred = await this.prisma.credentials.findUnique({
      where: { mail: mail.trim().toLowerCase() },
      select: { uid: true, isEmailVerified: true },
    });
    if (!cred) throw new NotFoundException('No hay una cuenta con ese correo');
    if (!cred.isEmailVerified)
      throw new BadRequestException('La cuenta no verificó el correo');
    const user = await this.prisma.users.findUnique({
      where: { uid: cred.uid },
      select: { uid: true },
    });
    if (!user)
      throw new BadRequestException('La cuenta todavía no creó su perfil');

    const platform = await this.prisma.institution.findUniqueOrThrow({
      where: { slug: PLATFORM_SLUG },
      select: { uid: true },
    });
    const current = await this.prisma.userInstitution.findUnique({
      where: {
        userId_institutionId: { userId: user.uid, institutionId: platform.uid },
      },
      select: { contextRole: true, isActive: true },
    });
    if (
      current?.isActive &&
      current.contextRole === 'quyca_admin' &&
      role !== 'quyca_admin'
    ) {
      await this.assertNotLastAdmin(user.uid);
    }
    return this.prisma.userInstitution.upsert({
      where: {
        userId_institutionId: { userId: user.uid, institutionId: platform.uid },
      },
      update: { contextRole: role, isActive: true, leftAt: null },
      create: {
        userId: user.uid,
        institutionId: platform.uid,
        contextRole: role,
      },
      select: TEAM_SELECT,
    });
  }

  async revoke(userId: string): Promise<void> {
    const m = await this.prisma.userInstitution.findFirst({
      where: this.platformMembers({
        userId,
        contextRole: { in: [...PLATFORM_ROLES] },
      }),
      select: { uid: true, contextRole: true },
    });
    if (!m) throw new NotFoundException('Esa persona no está en el equipo');
    if (m.contextRole === 'quyca_admin') await this.assertNotLastAdmin(userId);
    await this.prisma.userInstitution.update({
      where: { uid: m.uid },
      data: { contextRole: ROLE_AFTER_REMOVAL },
    });
  }

  // Sin ningún Superadministrador nadie puede volver a asignar roles: solo
  // quedaría el comando de bootstrap con acceso al servidor.
  private async assertNotLastAdmin(userId: string) {
    const others = await this.prisma.userInstitution.count({
      where: this.platformMembers({
        contextRole: 'quyca_admin',
        userId: { not: userId },
      }),
    });
    if (others === 0)
      throw new ConflictException(
        'Es el último Superadministrador: nombrá a otro antes',
      );
  }
}
