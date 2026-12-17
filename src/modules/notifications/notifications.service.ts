import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { NotificationEmailStatus } from 'src/generated/prisma/client';
import { domainEvents, type DomainEvent } from 'src/events/domain-events';
import {
  CATALOG,
  emailPolicyFor,
  LOCKED_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from './notification-catalog';
import { NotificationRecipients } from './notification-recipients';
import { NotificationBus } from './notification-bus';
import { NotificationCounters } from './notification-counters';
import type { Delivery } from './notification-catalog';
import {
  NOTIFICATION_SELECT,
  type ListNotificationsQuery,
  type NotificationView,
} from './notifications.interface';
import type { PreferenceItemDto } from './notifications.dto';

const DAY_MS = 86_400_000;
/** Lo perdido que el stream reenvía; con más, manda `sync` y el cliente recarga. */
export const MAX_REPLAY = 50;

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly ttlUnreadDays: number;
  private readonly ttlReadDays: number;
  private readonly emailDelayMin: number;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly recipients: NotificationRecipients,
    private readonly bus: NotificationBus,
    config: ConfigService,
    @Optional() private readonly counters?: NotificationCounters,
  ) {
    this.ttlUnreadDays = Number(config.get('NOTIFICATIONS_TTL_UNREAD_DAYS') ?? 60);
    this.ttlReadDays = Number(config.get('NOTIFICATIONS_TTL_READ_DAYS') ?? 14);
    this.emailDelayMin = Number(config.get('NOTIFICATIONS_EMAIL_DELAY_MIN') ?? 10);
  }

  onModuleInit() {
    // El único listener de eventos de dominio. Corre en la cadena async del
    // request que emitió: hereda su tenant.
    domainEvents.listen((event) => void this.notify(event));
  }

  /**
   * Crea las notificaciones de un evento de dominio y toca el timbre.
   * Best-effort: atrapa y registra todo. Una notificación que falla nunca
   * revierte la aprobación o la cancelación que la originó.
   */
  async notify(event: DomainEvent): Promise<NotificationView[]> {
    try {
      const entry = CATALOG[event.name];
      const deliveries = await entry.build(event.payload as never, {
        prisma: this.prisma,
        r: this.recipients,
        institutionId: event.institutionId,
      });
      await this.signalCounters(event, deliveries);

      // Sin el actor y sin repetir persona: la primera entrega gana.
      const actorId = (event.payload as { actorId?: string }).actorId ?? null;
      const seen = new Set<string>(actorId ? [actorId] : []);
      const pending = deliveries.flatMap((d) =>
        d.userIds
          .filter((u) => !seen.has(u) && seen.add(u))
          .map((userId) => ({ userId, delivery: d })),
      );
      // `account`: el destinatario puede no ser miembro de esa institución.
      const active = await this.recipients.keepActive(
        pending.map((p) => p.userId),
        entry.audience === 'account' ? null : event.institutionId,
      );

      const now = Date.now();
      const rows = pending
        .filter((p) => active.has(p.userId))
        .map(({ userId, delivery }) => {
          const policy = emailPolicyFor(entry, delivery.data);
          return {
          userId,
          institutionId: event.institutionId,
          type: event.name,
          data: delivery.data,
          entityType: entry.entityType,
          entityId: delivery.entityId ?? null,
          actorId,
          expiresAt: new Date(now + this.ttlUnreadDays * DAY_MS),
          ...(policy === 'never'
            ? {}
            : {
                emailStatus: NotificationEmailStatus.PENDING,
                emailNotBefore: new Date(
                  policy === 'always' ? now : now + this.emailDelayMin * 60_000,
                ),
              }),
          };
        });
      if (!rows.length) return [];

      const created = await this.prisma.notification.createManyAndReturn({
        data: rows,
        select: NOTIFICATION_SELECT,
      });
      this.bus.publish(created);
      return created;
    } catch (error) {
      this.logger.error(`No se pudo notificar ${event.name}`, error as Error);
      return [];
    }
  }

  /**
   * Avisa `counts-stale` a quien cuenta lo que cambió. Va antes de insertar
   * las filas: una aprobación sin notificación para el revisor también mueve
   * su contador. Best-effort, como `notify()`.
   */
  private async signalCounters(event: DomainEvent, deliveries: Delivery[]) {
    if (!this.counters) return;
    try {
      for (const a of await this.counters.audience(event, deliveries)) {
        this.bus.signal(a.userIds, {
          type: 'counts-stale',
          data: { institutionId: a.institutionId, keys: a.keys },
        });
      }
    } catch (error) {
      this.logger.error(`No se pudo avisar contadores de ${event.name}`, error as Error);
    }
  }

  // ─── Bandeja ───────────────────────────────────────────────────────────────
  // `Notification` es propiedad del usuario, no scoped: TODO where lleva
  // `userId`. Filtrar por una institución no necesita verificar membresía.

  async list(q: ListNotificationsQuery) {
    const rows = await this.prisma.notification.findMany({
      where: {
        userId: q.userId,
        ...(q.institutionId ? { institutionId: q.institutionId } : {}),
        ...(q.unread ? { readAt: null } : {}),
        ...(q.read && !q.unread ? { readAt: { not: null } } : {}),
        ...(q.cursor ? { seq: { lt: BigInt(q.cursor) } } : {}),
      },
      orderBy: { seq: 'desc' },
      take: q.limit + 1,
      select: NOTIFICATION_SELECT,
    });
    const items = rows.slice(0, q.limit);
    return {
      items,
      nextCursor: rows.length > q.limit ? String(items[items.length - 1].seq) : null,
    };
  }

  /**
   * `total` va en el Inicio y en el selector de institución; `unseen` (las no
   * leídas posteriores a `sinceSeq`, la última que la persona vio al abrir la
   * campana) va en el badge. Vista no es leída: plan § 5.7.
   */
  async unreadCount(userId: string, sinceSeq?: string) {
    const groups = await this.prisma.notification.groupBy({
      by: ['institutionId'],
      where: { userId, readAt: null },
      _count: { _all: true },
    });
    const byInstitution: Record<string, number> = {};
    let total = 0;
    for (const g of groups) {
      total += g._count._all;
      if (g.institutionId) byInstitution[g.institutionId] = g._count._all;
    }
    const unseen = sinceSeq
      ? await this.prisma.notification.count({
          where: { userId, readAt: null, seq: { gt: BigInt(sinceSeq) } },
        })
      : total;
    return { total, unseen, byInstitution };
  }

  /** 404 si no es de la persona, nunca 403: no confirma que exista. */
  async markRead(userId: string, uid: string) {
    const readAt = new Date();
    const { count } = await this.prisma.notification.updateMany({
      where: { uid, userId, readAt: null },
      data: { readAt, expiresAt: new Date(readAt.getTime() + this.ttlReadDays * DAY_MS) },
    });
    if (count === 0) {
      const mine = await this.prisma.notification.findFirst({
        where: { uid, userId },
        select: { uid: true, readAt: true },
      });
      if (!mine) throw new NotFoundException('Notification not found');
      return mine;
    }
    // Las otras pestañas y dispositivos de la persona la muestran leída.
    this.bus.signal([userId], { type: 'read', data: { uids: [uid] } });
    return { uid, readAt };
  }

  async markAllRead(userId: string, institutionId?: string) {
    const readAt = new Date();
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(institutionId ? { institutionId } : {}) },
      data: { readAt, expiresAt: new Date(readAt.getTime() + this.ttlReadDays * DAY_MS) },
    });
    if (count > 0) {
      this.bus.signal([userId], {
        type: 'read',
        data: { all: true, institutionId: institutionId ?? null },
      });
    }
    return { count };
  }

  /** Lo creado después de `lastSeq`, para el replay del stream. */
  async since(userId: string, lastSeq: string | undefined) {
    if (!lastSeq) return [];
    return this.prisma.notification.findMany({
      where: { userId, seq: { gt: BigInt(lastSeq) } },
      orderBy: { seq: 'asc' },
      take: MAX_REPLAY + 1,
      select: NOTIFICATION_SELECT,
    });
  }

  // ─── Preferencias de correo ────────────────────────────────────────────────

  async getPreferences(userId: string) {
    const rows = await this.prisma.notificationPreference.findMany({
      where: { userId },
      select: { category: true, email: true },
    });
    const off = new Set(rows.filter((r) => !r.email).map((r) => r.category));
    return NOTIFICATION_CATEGORIES.map((category) => {
      const locked = LOCKED_CATEGORIES.includes(category);
      return { category, email: locked || !off.has(category), locked };
    });
  }

  async setPreferences(userId: string, items: PreferenceItemDto[]) {
    const editable = items.filter((i) => !LOCKED_CATEGORIES.includes(i.category));
    await this.prisma.$transaction(
      editable.map((i) =>
        this.prisma.notificationPreference.upsert({
          where: { userId_category: { userId, category: i.category } },
          create: { userId, category: i.category, email: i.email },
          update: { email: i.email },
        }),
      ),
    );
    return this.getPreferences(userId);
  }

  /** ¿La persona apagó el correo de esta categoría? */
  async emailMuted(userId: string, category: NotificationCategory) {
    if (LOCKED_CATEGORIES.includes(category)) return false;
    const pref = await this.prisma.notificationPreference.findUnique({
      where: { userId_category: { userId, category } },
      select: { email: true },
    });
    return pref?.email === false;
  }

  /** Purga: la regla de vida ya está en `expiresAt`. */
  async purge() {
    const { count } = await this.prisma.notification.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    return count;
  }
}

