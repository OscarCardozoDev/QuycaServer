import { permissionsOf, type Permission } from './permissions';

/**
 * Qué feature habilita cada permiso. Sin entrada, el permiso no depende del
 * tipo de institución. Ver documentacion/Raw/Planes/2026-12-01-espacios-culturales.md § 5.2.
 */
export const PERMISSION_FEATURE: Partial<Record<Permission, string>> = {
  'groups.manage': 'groups_create',
  'groups.edit': 'groups_create',
  'groups.teach': 'groups_create',
  'classes.manage': 'classes_attend',
  'classes.attend': 'classes_attend',
  'attendance.summary': 'classes_attend',
  'products.author': 'products_submit',
  'products.review': 'products_submit',
  'products.publish': 'products_submit',
  'products.moderate': 'products_submit',
  'events.propose': 'events_create',
  'content.request': 'content_requests',
  'lessons.create': 'lessons',
  'lessons.review': 'lessons',
  'books.read': 'library',
  'books.fix': 'library',
  'venues.manage': 'venues',
  'venues.bookings.review': 'venues',
};

const ALL = [
  'profile',
  'public_gallery',
  'portfolio',
  'events_view',
  'groups_join',
  'groups_create',
  'products_submit',
  'events_create',
  'classes_attend',
  'schedule_view',
  'certificates_receive',
  'analytics',
  'content_requests',
  'lessons',
  'library',
  'venues',
] as const;

/**
 * Lo que cada tipo de institución puede ofrecer, sin importar el plan. Un café
 * (`VENUE`) nunca tiene grupos aunque su plan los traiga.
 */
export const TYPE_FEATURES: Record<string, readonly string[]> = {
  EDUCATIONAL: ALL,
  // El artista independiente no administra espacios (plan padre, fila 28).
  INDEPENDENT: ALL.filter((f) => f !== 'venues'),
  VENUE: [
    'profile',
    'public_gallery',
    'events_view',
    'events_create',
    'venues',
  ],
};

/** Falla cerrado: un tipo sin entrada no recibe ningún permiso que dependa de una feature. */
export function typeAllows(
  permission: Permission,
  type: string | null | undefined,
): boolean {
  const feature = PERMISSION_FEATURE[permission];
  if (!feature) return true;
  return TYPE_FEATURES[type ?? '']?.includes(feature) ?? false;
}

export function effectivePermissionsOf(
  contextRole: string | null | undefined,
  institutionType: string | null | undefined,
): Permission[] {
  return permissionsOf(contextRole).filter((p) =>
    typeAllows(p, institutionType),
  );
}
