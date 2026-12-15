import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import type { DomainEvent, DomainEventName } from 'src/events/domain-events';
import type { CounterKey } from 'src/modules/pending/pending-counters';
import { NotificationRecipients } from './notification-recipients';
import type { Delivery } from './notification-catalog';

/**
 * Qué contadores mueve cada evento de dominio. Un tipo nuevo del catálogo que
 * cambia una cola por revisar se agrega acá y en
 * `QuycaClient/src/lib/notifications/counters.ts`; un spec compara las dos.
 */
export const COUNTERS_BY_TYPE: Partial<
  Record<DomainEventName, readonly CounterKey[]>
> = {
  'product.submitted': ['review-art'],
  'product.approved': ['review-art'],
  'product.rejected': ['review-art'],
  'product.hidden': ['review-art'],
  'product.removed': ['review-art'],
  'event.proposed': ['review-events'],
  'event.approved': ['review-events'],
  'event.rejected': ['review-events'],
  'event.cancelled': ['review-events', 'invitations'],
  'event.group_invited': ['invitations'],
  'event.invitation_answered': ['invitations'],
  'event.group_removed': ['invitations'],
  'venue.booking_requested': ['venue-requests'],
  'venue.booking_accepted': ['venue-requests'],
  'venue.booking_rejected': ['venue-requests'],
  'venue.booking_expired': ['venue-requests'],
  'venue.booking_cancelled': ['venue-requests'],
  'lesson.submitted': ['lessons'],
  'lesson.reviewed': ['lessons'],
};

/** A quién avisar, en qué institución y de qué claves. */
export interface CounterAudience {
  institutionId: string | null;
  keys: CounterKey[];
  userIds: string[];
}

/**
 * Destinatarios de `counts-stale`. Siguen el alcance de la consulta que
 * cuenta cada cola: un docente nunca recibe el aviso de una obra de un grupo
 * que no es suyo (mismo alcance que `ProductService.reviewScope`).
 *
 * Corre en la cadena async del request que emitió: lo scoped queda filtrado
 * por el tenant del evento.
 */
@Injectable()
export class NotificationCounters {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly r: NotificationRecipients,
  ) {}

  async audience(
    event: DomainEvent,
    deliveries: Delivery[],
  ): Promise<CounterAudience[]> {
    const keys = COUNTERS_BY_TYPE[event.name];
    if (!keys?.length) return [];
    const payload = event.payload as Record<string, unknown>;
    const inst = event.institutionId;
    const out: CounterAudience[] = [];

    for (const key of keys) {
      switch (key) {
        case 'review-art': {
          if (!inst) break;
          const ids = productIds(payload);
          if (!ids.length) break;
          const products = await this.prisma.products.findMany({
            where: { uid: { in: ids } },
            select: { group: { select: { profesorId: true } } },
          });
          const teachers = products
            .map((p) => p.group?.profesorId)
            .filter((u): u is string => !!u);
          const all = await this.r.usersWithPermission(
            inst,
            'products.review.all',
          );
          out.push({
            institutionId: inst,
            keys: [key],
            userIds: [...teachers, ...all],
          });
          break;
        }
        case 'review-events':
          if (inst) {
            out.push({
              institutionId: inst,
              keys: [key],
              userIds: await this.r.usersWithPermission(inst, 'events.review'),
            });
          }
          break;
        case 'lessons':
          if (inst) {
            out.push({
              institutionId: inst,
              keys: [key],
              userIds: await this.r.usersWithPermission(inst, 'lessons.review'),
            });
          }
          break;
        case 'venue-requests': {
          const bookingId = payload.bookingId as string | undefined;
          const venueInst = bookingId
            ? await this.venueInstitution(bookingId)
            : null;
          if (!venueInst) break;
          out.push({
            institutionId: venueInst,
            keys: [key],
            userIds: await this.r.usersWithPermission(
              venueInst,
              'venues.bookings.review',
            ),
          });
          break;
        }
        case 'invitations': {
          // La invitación vive en el tenant del grupo invitado, que puede no ser
          // el del evento: el aviso sirve en cualquier institución. Van los
          // docentes que ya recibieron la notificación y el actor, si responde
          // invitaciones en alguna institución.
          const actorId = payload.actorId as string | undefined;
          const candidates = [
            ...deliveries.flatMap((d) => d.userIds),
            ...(actorId ? [actorId] : []),
          ];
          out.push({
            institutionId: null,
            keys: [key],
            userIds: await this.r.withPermissionAnywhere(
              candidates,
              'events.respond',
            ),
          });
          break;
        }
      }
    }
    return merge(out);
  }

  /** La solicitud es del tenant del espacio; el evento se emite sin tenant. */
  private async venueInstitution(bookingId: string): Promise<string | null> {
    const b = await runWithoutTenant(() =>
      this.prisma.venueBooking.findUnique({
        where: { uid: bookingId },
        select: { venue: { select: { institutionId: true } } },
      }),
    );
    return b?.venue.institutionId ?? null;
  }
}

function productIds(payload: Record<string, unknown>): string[] {
  if (Array.isArray(payload.productIds)) return payload.productIds as string[];
  return typeof payload.productId === 'string' ? [payload.productId] : [];
}

/** Un aviso por persona e institución, con todas sus claves. */
function merge(list: CounterAudience[]): CounterAudience[] {
  const byInst = new Map<string, Map<string, Set<CounterKey>>>();
  for (const a of list) {
    const inst = a.institutionId ?? '';
    const users = byInst.get(inst) ?? new Map<string, Set<CounterKey>>();
    for (const u of a.userIds) {
      const set = users.get(u) ?? new Set<CounterKey>();
      a.keys.forEach((k) => set.add(k));
      users.set(u, set);
    }
    byInst.set(inst, users);
  }
  const out: CounterAudience[] = [];
  for (const [inst, users] of byInst) {
    const byKeys = new Map<string, CounterAudience>();
    for (const [u, keys] of users) {
      const sorted = [...keys].sort();
      const id = sorted.join(',');
      const entry = byKeys.get(id) ?? {
        institutionId: inst || null,
        keys: sorted,
        userIds: [],
      };
      entry.userIds.push(u);
      byKeys.set(id, entry);
    }
    out.push(...byKeys.values());
  }
  return out;
}
