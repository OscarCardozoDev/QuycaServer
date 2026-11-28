import type { Prisma } from 'src/generated/prisma/client';

export const NOTIFICATION_SELECT = {
  uid: true,
  seq: true,
  userId: true,
  type: true,
  data: true,
  entityType: true,
  entityId: true,
  institutionId: true,
  readAt: true,
  createdAt: true,
  institution: { select: { uid: true, slug: true, name: true } },
} as const;

/** Lo que devuelven la bandeja y el stream. `seq` sale como número (main.ts). */
export type NotificationView = Prisma.NotificationGetPayload<{
  select: typeof NOTIFICATION_SELECT;
}>;

export interface ListNotificationsQuery {
  userId: string;
  institutionId?: string;
  unread?: boolean;
  read?: boolean;
  /** `seq` del último ítem de la página anterior. */
  cursor?: string;
  limit: number;
}
