import { applyDecorators, SetMetadata } from '@nestjs/common';
import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';

/**
 * El único mapa de permisos de Quyca: qué `contextRole` puede qué.
 * Catálogo y porqués: obsidian/Decisiones/Permisos.md.
 *
 * Los roles son los de HOY. `director` (AB#60) y el equipo de Quyca (AB#62)
 * cambian este archivo, no los controladores. La matriz congelada
 * (test/permission-matrix.spec.ts) muestra cada cambio como diff.
 *
 * El frontend nunca lee este mapa: recibe la lista ya calculada para su rol
 * activo en `GET /auth/permissions`.
 */
export const PERMISSIONS = {
  'institution.edit': ['rector', 'coordinator'],
  'institution.plan': ['rector'],
  'members.invite': ['rector', 'coordinator', 'institutional'],
  'members.invitations.view': ['rector', 'coordinator'],
  'members.list': ['rector', 'coordinator'],
  'members.deactivate': ['rector', 'coordinator'],
  'content.request': ['rector', 'coordinator'],
  'groups.manage': ['rector', 'coordinator'],
  'groups.edit': ['rector', 'coordinator', 'institutional'],
  // Unirse uno mismo a un grupo: solo en quyca-platform (el independiente vive
  // ahí hasta tener su tenant). En una institución, al estudiante lo agregan.
  'groups.join': ['self-taught', 'independent'],
  'classes.manage': ['rector', 'coordinator', 'institutional'],
  'classes.attend': ['student', 'self-taught', 'independent'],
  'attendance.summary': ['rector', 'coordinator', 'institutional', 'independent'],
  'products.author': ['student', 'institutional', 'self-taught', 'independent'],
  'products.review': ['institutional', 'rector', 'coordinator'],
  'events.propose': ['institutional', 'rector', 'coordinator'],
  'events.review': ['rector', 'coordinator'],
  'events.respond': ['institutional'],
  'lessons.create': ['rector', 'coordinator', 'institutional'],
  'lessons.review': ['rector', 'coordinator'],
  'reviews.write': ['student', 'self-taught'],
  'books.read': ['student', 'self-taught', 'rector', 'coordinator', 'institutional', 'independent'],
  'books.fix': ['rector', 'coordinator', 'institutional', 'independent'],
} as const satisfies Record<string, readonly string[]>;

export type Permission = keyof typeof PERMISSIONS;

/** ¿El rol de la institución activa tiene el permiso? */
export function can(contextRole: string | null | undefined, permission: Permission): boolean {
  return !!contextRole && (PERMISSIONS[permission] as readonly string[]).includes(contextRole);
}

/** Los roles que tienen el permiso, para filtros de base de datos. */
export function rolesWith(permission: Permission): string[] {
  return [...PERMISSIONS[permission]];
}

/** Los permisos de un rol. Es lo que devuelve `GET /auth/permissions`. */
export function permissionsOf(contextRole: string | null | undefined): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(contextRole, p));
}

export const PERMISSION_KEY = 'permission';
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
export const Public = () => SetMetadata(ACCESS_KEY, 'public');
export const AnySession = () => SetMetadata(ACCESS_KEY, 'session');
export const AnyMember = () => SetMetadata(ACCESS_KEY, 'member');
