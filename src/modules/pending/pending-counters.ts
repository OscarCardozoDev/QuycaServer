import type { Permission } from 'src/permissions/permissions';

/**
 * Los contadores del sidebar: cuántas cosas esperan a la persona en cada
 * entrada del menú. La clave es el id de la entrada en el cliente
 * (`QuycaClient/src/hooks/usePendingCounts.ts`).
 */
export const COUNTER_PERMISSION = {
  'review-art': 'products.review',
  invitations: 'events.respond',
  'review-events': 'events.review',
  'venue-requests': 'venues.bookings.review',
  lessons: 'lessons.review',
} as const satisfies Record<string, Permission>;

export type CounterKey = keyof typeof COUNTER_PERMISSION;

export const COUNTER_KEYS = Object.keys(COUNTER_PERMISSION) as CounterKey[];
