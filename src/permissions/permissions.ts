import { applyDecorators, SetMetadata } from '@nestjs/common';
import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';
import type { InstitutionType } from 'src/generated/prisma/client';

/**
 * El único mapa de permisos de Quyca: qué `contextRole` puede qué.
 * Catálogo y porqués: documentacion/Decisiones/Permisos.md.
 *
 * `director` reemplazó a `rector` y `coordinator`. Hay uno solo por
 * institución; `subdirector` tiene todos sus permisos menos `members.roles` y
 * `audit.view`. El equipo de Quyca
 * cambia este archivo, no los controladores. La matriz congelada
 * (test/permission-matrix.spec.ts) muestra cada cambio como diff.
 *
 * El frontend nunca lee este mapa: recibe la lista ya calculada para su rol
 * activo en `GET /auth/permissions`.
 */
export const PERMISSIONS = {
  'institution.edit': ['director', 'subdirector'],
  'institution.plan': ['director', 'subdirector'],
  'members.invite': ['director', 'subdirector', 'institutional'],
  // Invitar Gerentes de espacio: dar acceso a los espacios es decisión del director.
  'members.invite.managers': ['director', 'subdirector'],
  'members.invitations.view': ['director', 'subdirector'],
  'members.list': ['director', 'subdirector'],
  'members.deactivate': ['director', 'subdirector'],
  // Nombrar subdirectores, devolverlos a su rol y traspasar la dirección.
  'members.roles': ['director'],
  // Ver quién cambió qué en la institución (módulo AUD).
  'audit.view': ['director'],
  'content.request': ['director', 'subdirector'],
  // En quyca-platform, el Gestor cultural crea los grupos de la plataforma.
  'groups.manage': ['director', 'subdirector', 'quyca_manager'],
  'groups.edit': ['director', 'subdirector', 'institutional'],
  // Quedar a cargo de un grupo (`Groups.profesorId`).
  'groups.teach': ['institutional'],
  // Unirse uno mismo a un grupo: solo en quyca-platform (el independiente vive
  // ahí hasta tener su tenant). En una institución, al estudiante lo agregan.
  'groups.join': ['self-taught', 'independent'],
  'classes.manage': ['director', 'subdirector', 'institutional'],
  'classes.attend': ['student', 'self-taught', 'independent'],
  'attendance.summary': ['director', 'subdirector', 'institutional', 'independent'],
  'products.author': ['student', 'institutional', 'self-taught', 'independent'],
  // El docente aprueba las obras de los grupos a su cargo; el
  // director no aprueba, modera lo publicado. En quyca-platform, el Curador
  // revisa las obras de los autodidactas.
  'products.review': ['institutional', 'quyca_curator'],
  // Revisar sin el alcance de "mis grupos": la cola entera de la institución.
  'products.review.all': ['quyca_curator'],
  // La obra se publica al enviarla, sin revisión.
  'products.publish': ['institutional'],
  // Ocultar o dar de baja una obra publicada.
  'products.moderate': ['director', 'subdirector', 'quyca_curator'],
  'events.propose': ['institutional', 'director', 'subdirector', 'venue_manager'],
  'events.review': ['director', 'subdirector', 'quyca_manager'],
  'events.respond': ['institutional'],
  // Espacios culturales: crear y editar espacios, horario y bloqueos (ESP-01 a 04).
  'venues.manage': ['director', 'subdirector', 'venue_manager'],
  // Aceptar, rechazar y cancelar solicitudes de los espacios propios (ESP-10).
  'venues.bookings.review': ['director', 'subdirector', 'venue_manager'],
  'lessons.create': ['director', 'subdirector', 'institutional'],
  'lessons.review': ['director', 'subdirector'],
  'reviews.write': ['student', 'self-taught'],
  'books.read': [
    'student',
    'self-taught',
    'director',
    'subdirector',
    'institutional',
    'independent',
  ],
  'books.fix': ['director', 'subdirector', 'institutional', 'independent'],
} as const satisfies Record<string, readonly string[]>;

export type Permission = keyof typeof PERMISSIONS;

/**
 * El rol administrativo de una institución. No es un permiso: es el rol que
 * se asigna al registrar la institución y el que no puede quedar vacante.
 */
export const DIRECTOR_ROLE = 'director';

/** Tiene los permisos del director menos `members.roles` y `audit.view`. Lo nombra el director. */
export const SUBDIRECTOR_ROLE = 'subdirector';

/** Gerente de espacio: maneja los espacios culturales de la institución. */
export const VENUE_MANAGER_ROLE = 'venue_manager';

/** Los roles que se invitan, según el tipo de institución. Un espacio no tiene docentes ni estudiantes. */
export const INVITABLE_ROLES = {
  EDUCATIONAL: ['institutional', 'student', VENUE_MANAGER_ROLE],
  INDEPENDENT: ['institutional', 'student'],
  VENUE: [VENUE_MANAGER_ROLE],
} as const satisfies Record<InstitutionType, readonly string[]>;

export type InvitableRole = (typeof INVITABLE_ROLES)[InstitutionType][number];
export const ALL_INVITABLE_ROLES: InvitableRole[] = ['institutional', 'student', VENUE_MANAGER_ROLE];

/** Qué roles puede invitar `contextRole` en una institución de tipo `type`. */
export function invitableRoles(type: InstitutionType, contextRole: string | null | undefined): InvitableRole[] {
  if (!can(contextRole, 'members.invite')) return [];
  return (INVITABLE_ROLES[type] as readonly InvitableRole[]).filter(
    (r) => r !== VENUE_MANAGER_ROLE || can(contextRole, 'members.invite.managers'),
  );
}

/** ¿El rol de la institución activa tiene el permiso? */
export function can(
  contextRole: string | null | undefined,
  permission: Permission,
): boolean {
  return (
    !!contextRole &&
    (PERMISSIONS[permission] as readonly string[]).includes(contextRole)
  );
}

/** Los roles que tienen el permiso, para filtros de base de datos. */
export function rolesWith(permission: Permission): string[] {
  return [...PERMISSIONS[permission]];
}

/** Los permisos de un rol. Es lo que devuelve `GET /auth/permissions`. */
export function permissionsOf(
  contextRole: string | null | undefined,
): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) =>
    can(contextRole, p),
  );
}

/**
 * Permisos del equipo de Quyca. Se resuelven contra la membresía en
 * `quyca-platform`, no contra la institución activa: las rutas que los piden
 * son de plataforma (catálogos, colas globales) y casi todas cross-tenant.
 */
export const PLATFORM_PERMISSIONS = {
  'platform.lessons.review': ['quyca_curator'],
  'platform.content.review': ['quyca_curator'],
  'platform.institutions.review': ['quyca_manager'],
  // Asignar un plan pago, cobrado por fuera mientras no haya pasarela.
  'platform.plans': ['quyca_admin'],
  'platform.catalog': ['quyca_admin'],
  'platform.accounts': ['quyca_admin'],
  'platform.team': ['quyca_admin'],
  // Auditoría de todas las instituciones, con IP, y de sesión y contraseña.
  'platform.audit': ['quyca_admin', 'quyca_manager'],
} as const satisfies Record<string, readonly string[]>;

export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;

/** Los roles que el Superadministrador asigna en la pantalla del equipo. */
export const PLATFORM_ROLES = [
  'quyca_curator',
  'quyca_manager',
  'quyca_admin',
] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export function platformPermissionsOf(
  platformRole: string | null | undefined,
): PlatformPermission[] {
  return (Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[]).filter(
    (p) =>
      !!platformRole &&
      (PLATFORM_PERMISSIONS[p] as readonly string[]).includes(platformRole),
  );
}

export const PERMISSION_KEY = 'permission';
export const PLATFORM_PERMISSION_KEY = 'platformPermission';
export const ACCESS_KEY = 'access';

/**
 * Exige un permiso en la institución activa. Escribe los roles del mapa en la
 * misma metadata que lee `ContextRoleGuard`, así el guard no cambia y la matriz
 * congelada prueba que cada ruta quedó con los roles de siempre.
 */
export const RequirePermission = (permission: Permission) =>
  applyDecorators(
    SetMetadata(PERMISSION_KEY, permission),
    SetMetadata(CONTEXT_ROLE_KEY, rolesWith(permission)),
  );

/**
 * Las tres formas de una ruta sin permiso de rol. No cambian el comportamiento:
 * declaran a propósito quién la usa, y el spec de denegar por defecto revisa
 * que coincidan con sus guards. Una ruta sin ninguna de las cuatro marcas
 * rompe el build.
 *   - `Public`: sin sesión (sin `AuthGuard`).
 *   - `AnySession`: cualquier persona con sesión, sin institución.
 *   - `AnyMember`: cualquier miembro de la institución activa; si hay dueño,
 *     lo revisa el servicio.
 */
/** Exige un permiso del equipo de Quyca. Va con `PlatformPermissionGuard`. */
export const RequirePlatformPermission = (
  ...permissions: [PlatformPermission, ...PlatformPermission[]]
) => SetMetadata(PLATFORM_PERMISSION_KEY, permissions);

export const Public = () => SetMetadata(ACCESS_KEY, 'public');
export const AnySession = () => SetMetadata(ACCESS_KEY, 'session');
export const AnyMember = () => SetMetadata(ACCESS_KEY, 'member');
