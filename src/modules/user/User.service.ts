// server/src/modules/user/User.service.ts
import { setAuditTarget } from 'src/decorators/audit-target';
import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import {
  validateRoleData,
  sanitizeRoleData,
} from 'src/utils/role-data.validator';
import {
  CreateStudentUseCase,
  UserRow,
  UserWithMembership,
  UserWithMembershipStatus,
  UserUidResult,
  AuthorInfo,
  USER_SELECT,
  USER_PUBLIC_SELECT,
  UserPublicRow,
  USER_WITH_MEMBERSHIP_SELECT,
} from './User.interface';
import { UpdateUserDto } from './User.dto';
import { DIRECTOR_ROLE, rolesWith } from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';

@Injectable()
export class UserService {
  constructor(
    @Inject(PrismaService) private readonly prismaService: PrismaService,
    private readonly photosService: PhotosService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Usuarios activos de una institución, con el rol que tienen EN ESA
   * institución.
   *
   * `Users` no tiene tenant a propósito: una misma persona puede ser profesor
   * en una institución y estudiante en otra. El rol vive entonces en
   * `UserInstitution.contextRole`, no en `Users`. Sin este dato en la
   * respuesta, un profesor que acepta una invitación es indistinguible de un
   * artista autodidacta — la membresía se crea con `contextRole:
   * 'institutional'`, pero nadie del lado del cliente puede verlo.
   *
   * El `where` anidado no es decorativo: acota la membresía a la institución
   * que se está consultando. Sin él se filtrarían las membresías del usuario
   * en OTRAS instituciones, que es justamente lo que el aislamiento evita.
   * `UserInstitution` no pasa por la extensión de Prisma (es un modelo de
   * bootstrap), así que acá el filtro es explícito y obligatorio.
   */
  async getActiveUsers(institutionId: string): Promise<UserWithMembership[]> {
    return this.prismaService.users.findMany({
      where: {
        isActive: true,
        userInstitutions: { some: { institutionId, isActive: true } },
      },
      select: {
        ...USER_WITH_MEMBERSHIP_SELECT,
        userInstitutions: {
          where: { institutionId, isActive: true },
          select: { contextRole: true, joinedAt: true },
        },
      },
    });
  }

  /**
   * Todos los miembros de la institución, activos e inactivos, con el estado de
   * su membresía: la pantalla del director necesita ver a quién desactivó para
   * poder reactivarlo. Quien salió por su cuenta (`leftAt`) no aparece:
   * vuelve con una invitación. Una cuenta desactivada por su dueño tampoco.
   */
  async getMembers(institutionId: string): Promise<UserWithMembershipStatus[]> {
    const membership = { institutionId, leftAt: null };
    return this.prismaService.users.findMany({
      where: { isActive: true, userInstitutions: { some: membership } },
      select: {
        ...USER_WITH_MEMBERSHIP_SELECT,
        userInstitutions: {
          where: membership,
          select: { contextRole: true, joinedAt: true, isActive: true },
        },
      },
      orderBy: [{ name: 'asc' }, { lastName: 'asc' }],
    });
  }

  /**
   * El perfil completo (teléfono, género, datos de rol, grupos) solo lo ven la
   * propia persona y el director de una institución donde los dos son miembros
   * activos. Los demás reciben lo mismo que el perfil público.
   */
  async getUser(uid: string, requesterUid: string): Promise<UserRow | UserPublicRow> {
    const full = uid === requesterUid || (await this.isDirectorOf(requesterUid, uid));
    const user = await this.prismaService.users.findUnique({
      where: { uid },
      select: full ? USER_SELECT : USER_PUBLIC_SELECT,
    });

    if (!user) throw new NotFoundException(`User not found`);
    return user;
  }

  /** ¿`directorUid` dirige alguna institución donde `memberUid` es miembro activo? */
  private async isDirectorOf(directorUid: string, memberUid: string): Promise<boolean> {
    // UserInstitution es bootstrap: no pasa por la extensión de tenant, así que
    // el cruce entre instituciones va explícito acá.
    const shared = await this.prismaService.userInstitution.findFirst({
      where: {
        userId: directorUid,
        isActive: true,
        contextRole: { in: rolesWith('members.list') },
        institution: { userInstitutions: { some: { userId: memberUid, isActive: true } } },
      },
      select: { uid: true },
    });
    return shared !== null;
  }

  async getMe(uid: string) {
    const user = await this.prismaService.users.findUnique({
      where: { uid },
      select: {
        ...USER_SELECT,
        userInstitutions: {
          // `isActive: true` no es opcional: de acá sale `user.institutions` de
          // la sesión, que alimenta el selector de institución y el header
          // `X-Institution-Slug`. Sin el filtro, quien sale de una institución
          // —o a quien dan de baja— la sigue viendo en el selector y al
          // elegirla el TenantGuard le devuelve 403 sin explicación.
          where: { isActive: true },
          select: {
            contextRole: true,
            joinedAt: true,
            institution: { select: { uid: true, slug: true, name: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException(`User not found`);
    return user;
  }

  /**
   * Perfil público del autor — GET /user/author/:uid, sin guards.
   *
   * `Groups` es un modelo scoped. `Users` no lo es, así que este `findUnique`
   * nunca pasaría por la extensión de tenant de por sí — pero la relación
   * anidada hacia `Groups` sí es del tipo de dato que la extensión filtra en
   * las consultas directas. La extensión NO intercepta relaciones anidadas
   * (ver documentacion/errors/multitenant/2026-08-07-la-extension-no-filtra-
   * relaciones-anidadas.md), así que esto funcionaría igual sin el bypass.
   * Envolvemos en runWithoutTenant() de todos modos: es la forma explícita de
   * decir "este dato es público a propósito", en vez de apoyarnos en un
   * agujero de la extensión que se cierra el día que entre RLS.
   */
  async getInfoAuthor(uid: string): Promise<AuthorInfo> {
    const user = await runWithoutTenant(() =>
      // Una cuenta desactivada por su dueño desaparece del sitio público.
      this.prismaService.users.findUnique({
        where: { uid, isActive: true },
        select: {
          uid: true,
          name: true,
          lastName: true,
          username: true,
          description: true,
          photoId: true,
          photo: { select: { uid: true, url: true } },
          // Puente hacia Groups. Solo lo público de un grupo cerrado: nombre,
          // portada, descripción, categoría e institución. NUNCA `users` ni
          // `_count.users` acá — quién está adentro de un grupo no se publica.
          groups: {
            where: { group: { isActive: true } },
            select: {
              group: {
                select: {
                  uid: true,
                  name: true,
                  description: true,
                  coverPhoto: { select: { url: true } },
                  groupCategory: { select: { name: true, slug: true } },
                  institution: { select: { name: true, slug: true } },
                },
              },
            },
          },
        },
      }),
    );

    if (!user) throw new NotFoundException(`User with uid ${uid} not found`);

    const { groups, ...rest } = user;
    return { ...rest, groups: groups.map((ug) => ug.group) };
  }

  async createStudentUseCase(
    data: CreateStudentUseCase,
  ): Promise<UserUidResult> {
    const { uid, user, photo } = data;

    const userTypeId = this.configService.get<string>('config.roles.user');
    if (!userTypeId) throw new BadRequestException('User type not configured');

    // The role is resolved server-side, never taken from the client. Self-
    // registration (this endpoint) can only ever produce a 'self-taught'
    // member of quyca-platform — institution-affiliated roles (director,
    // institutional, independent) only ever arrive through
    // POST /institutions or an invitation, both of which set contextRole
    // themselves. Letting a caller pick any Roles row by uid (the previous
    // behavior) let a plain registrant grant themselves 'director' — see
    // Task 11 report, fix round 5.
    const role = await this.prismaService.roles.findUnique({
      where: { slug: 'self-taught' },
      select: { uid: true, slug: true },
    });
    if (!role) {
      throw new BadRequestException(
        'Role "self-taught" not found — run prisma:seed:static',
      );
    }

    const validation = validateRoleData(role.slug, user.roleData);
    if (!validation.valid) {
      throw new BadRequestException(validation.errors.join('; '));
    }
    const sanitized = sanitizeRoleData(role.slug, user.roleData);

    const platform = await this.prismaService.institution.findUnique({
      where: { slug: 'quyca-platform' },
      select: { uid: true },
    });
    if (!platform) {
      throw new BadRequestException(
        'Institution "quyca-platform" not found — run prisma:seed:static',
      );
    }

    let photoResult: { uid: string } | null = null;
    if (photo) {
      const created = await this.photosService.createPhotoUseCase(photo);
      photoResult = { uid: created.uid };
    }

    try {
      return await this.prismaService.$transaction(async (tx) => {
        const created = await tx.users.create({
          data: {
            uid,
            name: user.name,
            lastName: user.lastName,
            username: user.username,
            description: user.description,
            gender: user.gender,
            telNumber: user.telNumber,
            userType: { connect: { uid: userTypeId } },
            role: { connect: { uid: role.uid } },
            roleData: sanitized,
            ...(photoResult && {
              photo: { connect: { uid: photoResult.uid } },
            }),
          },
          select: { uid: true },
        });

        await tx.userInstitution.create({
          data: {
            userId: created.uid,
            institutionId: platform.uid,
            contextRole: role.slug,
          },
        });

        return { uid: created.uid, ...(photoResult && { photo: photoResult }) };
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('username or uid already in use');
      }
      throw e;
    }
  }

  // Guards the five endpoints where a caller (a director acting
  // with institution-level authority) supplies an arbitrary target uid.
  // Throws NotFoundException, not ForbiddenException: a caller must not be
  // able to distinguish "doesn't exist" from "exists in another
  // institution" by probing uids. institutionId always comes from the
  // verified active membership set by TenantGuard (@Institution()), never
  // from the request body/params.
  private async assertMemberOfInstitution(
    userId: string,
    institutionId: string,
  ): Promise<void> {
    const membership = await this.prismaService.userInstitution.findFirst({
      where: { userId, institutionId, isActive: true },
      select: { user: { select: { name: true, lastName: true } } },
    });
    if (!membership) throw new NotFoundException('User not found');
    setAuditTarget({
      type: 'member',
      id: userId,
      label: `${membership.user.name} ${membership.user.lastName}`,
    });
  }

  // ─── updateUser: self-service vs. administrative ──────────────────────
  //
  // Split into two named methods rather than one method with an optional
  // institutionId. An optional parameter is opt-in: nothing stops a future
  // call site from omitting it and silently skipping the tenant check —
  // exactly the failure mode that already bit this project five times in
  // groups and six more in events (caller discipline, not the type system,
  // was the only thing enforcing scoping). Splitting makes the two shapes
  // impossible to confuse: updateOwnUser has no institutionId parameter to
  // forget (structurally can't touch another tenant's user — uid always
  // comes from the caller's own JWT), and updateUserAsAdmin's institutionId
  // is required, so a call site that omits it fails to compile.
  private async applyUserUpdate(
    uid: string,
    userData: UpdateUserDto,
  ): Promise<UserUidResult> {
    const existing = await this.prismaService.users.findUnique({
      where: { uid },
      select: { uid: true },
    });
    if (!existing)
      throw new NotFoundException(`User with uid ${uid} not found`);

    const data: any = Object.fromEntries(
      Object.entries(userData).filter(([, v]) => v !== undefined),
    );
    // userTypeId is intentionally not in UpdateUserDto anymore — changing a
    // user's platform-level type is a super_admin operation, not something
    // an institution administrator does (see Task 11 report, Finding A).
    // Deleted defensively too: `data` is untyped past this point, so a
    // caller bypassing the DTO (or a future field-set expansion) can't
    // smuggle it through to the raw update.
    delete data.userTypeId;

    const updated = await this.prismaService.users.update({
      where: { uid },
      data,
      select: { uid: true },
    });
    return { uid: updated.uid };
  }

  /** Self-service: uid is always the caller's own, from the JWT. */
  async updateOwnUser(
    uid: string,
    userData: UpdateUserDto,
  ): Promise<UserUidResult> {
    return this.applyUserUpdate(uid, userData);
  }

  // ─── updateUserPhoto: self-service vs. administrative ─────────────────
  private async applyUserPhotoUpdate(
    uid: string,
    photo: { base64: string; name: string; folder: string },
  ): Promise<UserUidResult> {
    const existing = await this.prismaService.users.findUnique({
      where: { uid },
      select: { uid: true, photoId: true },
    });
    if (!existing)
      throw new NotFoundException(`User with uid ${uid} not found`);

    const created = await this.photosService.createPhotoUseCase(photo);

    await this.prismaService.users.update({
      where: { uid },
      data: { photo: { connect: { uid: created.uid } } },
    });

    if (existing.photoId) {
      try {
        await this.photosService.deletePhotoUseCase(existing.photoId);
      } catch (err) {
        console.error(`Failed to delete old photo ${existing.photoId}:`, err);
        // Non-fatal: photo update succeeded; orphaned record will need manual cleanup
      }
    }

    return { uid: existing.uid, photo: { uid: created.uid } };
  }

  /** Self-service: uid is always the caller's own, from the JWT. */
  async updateOwnUserPhoto(
    uid: string,
    photo: { base64: string; name: string; folder: string },
  ): Promise<UserUidResult> {
    return this.applyUserPhotoUpdate(uid, photo);
  }

  // ─── deactivateUser: self-service vs. administrative ───────────────────
  private async applyDeactivation(uid: string): Promise<UserUidResult> {
    const user = await this.prismaService.users.findUnique({
      where: { uid },
      select: { uid: true },
    });
    if (!user) throw new NotFoundException(`User with uid ${uid} not found`);

    const updated = await this.prismaService.users.update({
      where: { uid },
      data: { isActive: false, finishAt: new Date() },
      select: { uid: true },
    });
    return { uid: updated.uid };
  }

  /** Self-service: uid is always the caller's own, from the JWT. */
  async deactivateOwnUser(uid: string): Promise<UserUidResult> {
    return this.applyDeactivation(uid);
  }

  /**
   * Administrative: el director desactiva la MEMBRESÍA en su institución, no la
   * cuenta. Antes cambiaba `Users.isActive`, que es global: la persona quedaba
   * fuera también de sus otras instituciones. `TenantGuard` ya rechaza
   * una membresía inactiva. `leftAt` queda nulo: distingue "lo desactivó el
   * director" de "salió por su cuenta" (`leaveInstitution`).
   */
  async deactivateUserAsAdmin(
    uid: string,
    institutionId: string,
  ): Promise<UserUidResult> {
    await this.assertMemberOfInstitution(uid, institutionId);
    await this.assertNotDirector(uid, institutionId);
    await this.prismaService.userInstitution.update({
      where: { userId_institutionId: { userId: uid, institutionId } },
      data: { isActive: false },
    });
    domainEvents.emit('membership.deactivated', { userId: uid }, institutionId);
    return { uid };
  }

  /**
   * Hay un solo director y sin él nadie nombra subdirectores ni traspasa la
   * dirección: primero la traspasa. Misma regla que salir de la institución.
   */
  private async assertNotDirector(uid: string, institutionId: string) {
    const target = await this.prismaService.userInstitution.findUnique({
      where: { userId_institutionId: { userId: uid, institutionId } },
      select: { contextRole: true },
    });
    if (target?.contextRole === DIRECTOR_ROLE) {
      throw new ConflictException('Es el director: traspasá la dirección antes de desactivarlo');
    }
  }

  // ─── reactivateUser: administrative only — no self-service route exists ──
  /** Administrative: uid is an arbitrary target. institutionId is required. */
  async reactivateUserAsAdmin(
    uid: string,
    institutionId: string,
  ): Promise<UserUidResult> {
    // Solo una membresía que desactivó el director: quien salió por su cuenta
    // (`leftAt`) vuelve con una invitación, no por decisión del director.
    const membership = await this.prismaService.userInstitution.findFirst({
      where: { userId: uid, institutionId, isActive: false, leftAt: null },
      select: { uid: true, user: { select: { name: true, lastName: true } } },
    });
    if (!membership) throw new NotFoundException('User not found');
    setAuditTarget({
      type: 'member',
      id: uid,
      label: `${membership.user.name} ${membership.user.lastName}`,
    });

    await this.prismaService.userInstitution.update({
      where: { uid: membership.uid },
      data: { isActive: true },
    });
    domainEvents.emit('membership.reactivated', { userId: uid }, institutionId);
    return { uid };
  }
}
