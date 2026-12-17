import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  PLATFORM_PERMISSIONS,
  rolesWith,
  type Permission,
  type PlatformPermission,
} from 'src/permissions/permissions';
import { PLATFORM_SLUG } from 'src/modules/groups/Group.service';

/**
 * Estrategias de destinatarios. Un tipo nuevo del catálogo las compone; nunca
 * escribe su propio SQL de destinatarios.
 *
 * Corren dentro del contexto del request que emitió el evento:
 *   - Lo que toca modelos scoped (`Groups`, `Products`, `Events`, `Classes`)
 *     queda filtrado por la extensión de tenant.
 *   - `UserInstitution` es bootstrap: el `institutionId` va explícito.
 *   - Las tablas puente (`UsersGroups`, `UserProduct`, `GroupEvent`) se
 *     alcanzan siempre desde un padre scoped ya resuelto.
 * Nunca por `userType` (regla 3): por relación o por permiso.
 */
@Injectable()
export class NotificationRecipients {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** El docente a cargo (`Groups.profesorId`). */
  async groupTeacher(groupId: string): Promise<string[]> {
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { profesorId: true },
    });
    return group?.profesorId ? [group.profesorId] : [];
  }

  /** Miembros de los grupos (`UsersGroups`), no por tipo de usuario. */
  async groupStudents(groupIds: string[]): Promise<string[]> {
    if (!groupIds.length) return [];
    const groups = await this.prisma.groups.findMany({
      where: { uid: { in: groupIds } },
      select: { uid: true },
    });
    if (!groups.length) return [];
    const rows = await this.prisma.usersGroups.findMany({
      where: { groupId: { in: groups.map((g) => g.uid) } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** Quienes tienen el permiso en la institución, con membresía activa. */
  async usersWithPermission(
    institutionId: string,
    permission: Permission,
  ): Promise<string[]> {
    const rows = await this.prisma.userInstitution.findMany({
      where: {
        institutionId,
        isActive: true,
        contextRole: { in: rolesWith(permission) },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /**
   * De `userIds`, quienes tienen el permiso en alguna institución, con
   * membresía activa. Para avisos que no dependen de la institución activa.
   */
  async withPermissionAnywhere(userIds: string[], permission: Permission): Promise<string[]> {
    if (!userIds.length) return [];
    const rows = await this.prisma.userInstitution.findMany({
      where: {
        userId: { in: [...new Set(userIds)] },
        isActive: true,
        contextRole: { in: rolesWith(permission) },
      },
      select: { userId: true },
      distinct: ['userId'],
    });
    return rows.map((r) => r.userId);
  }

  /** El equipo de Quyca con el permiso: membresía activa en `quyca-platform`. */
  async usersWithPlatformPermission(permission: PlatformPermission): Promise<string[]> {
    const rows = await this.prisma.userInstitution.findMany({
      where: {
        isActive: true,
        institution: { slug: PLATFORM_SLUG },
        contextRole: { in: [...PLATFORM_PERMISSIONS[permission]] },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** La cuenta detrás de un correo, si existe (`Credentials` comparte el uid). */
  async accountByEmail(mail: string): Promise<string[]> {
    const cred = await this.prisma.credentials.findUnique({
      where: { mail },
      select: { uid: true },
    });
    return cred ? [cred.uid] : [];
  }

  /** Creador, docentes y estudiantes de los grupos del evento. */
  async eventParticipants(eventId: string): Promise<string[]> {
    const event = await this.prisma.events.findUnique({
      where: { uid: eventId },
      select: { createdById: true, groups: { select: { groupId: true } } },
    });
    if (!event) return [];
    const groupIds = event.groups.map((g) => g.groupId);
    const teachers = await this.prisma.groups.findMany({
      where: { uid: { in: groupIds } },
      select: { profesorId: true },
    });
    return [
      event.createdById,
      ...teachers.flatMap((t) => (t.profesorId ? [t.profesorId] : [])),
      ...(await this.groupStudents(groupIds)),
    ];
  }

  /**
   * De los candidatos, los que siguen activos: cuenta activa y membresía
   * activa en la institución. Sin institución (aviso de plataforma), solo la
   * cuenta.
   */
  async keepActive(
    userIds: string[],
    institutionId: string | null,
  ): Promise<Set<string>> {
    if (!userIds.length) return new Set();
    if (!institutionId) {
      const users = await this.prisma.users.findMany({
        where: { uid: { in: userIds }, isActive: true },
        select: { uid: true },
      });
      return new Set(users.map((u) => u.uid));
    }
    const rows = await this.prisma.userInstitution.findMany({
      where: {
        institutionId,
        isActive: true,
        userId: { in: userIds },
        user: { isActive: true },
      },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }
}
