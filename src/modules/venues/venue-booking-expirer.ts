import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { domainEvents } from 'src/events/domain-events';
import { runAsTenant, runWithoutTenant } from 'src/tenant/tenant-context';
import { bookingExpiresAt } from './venue-rules';

const PASS_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
const BATCH = 200;

/**
 * Vence las solicitudes `PENDING` que el espacio no respondió (§ 3.11 del plan E4).
 * Lee sin tenant con `where` explícito; cada escritura va con el tenant del espacio.
 *
 * ponytail: `setInterval` en un solo proceso. Con réplicas, el `updateMany`
 * condicionado a `PENDING` evita el doble cambio pero no el doble aviso.
 */
@Injectable()
export class VenueBookingExpirer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VenueBookingExpirer.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.pass(), PASS_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Una pasada; devuelve cuántas solicitudes venció. */
  async pass(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let expired = 0;
    try {
      // Superconjunto en SQL (7 días desde que se creó, o inicio a ≤ 5 días); la regla exacta, en JS.
      const candidates = await runWithoutTenant(() =>
        this.prisma.venueBooking.findMany({
          where: {
            status: 'PENDING',
            OR: [
              { createdAt: { lte: new Date(now.getTime() - 7 * DAY_MS) } },
              { startsAt: { lte: new Date(now.getTime() + 5 * DAY_MS) } },
            ],
          },
          orderBy: { createdAt: 'asc' },
          take: BATCH,
          select: { uid: true, institutionId: true, eventId: true, createdAt: true, startsAt: true },
        }),
      );
      for (const b of candidates) {
        if (bookingExpiresAt(b) > now) continue;
        const { count } = await runAsTenant(b.institutionId, () =>
          this.prisma.venueBooking.updateMany({
            where: { uid: b.uid, status: 'PENDING' },
            data: { status: 'EXPIRED' },
          }),
        );
        if (!count) continue;
        // E5: si `b.eventId` no es null, devolver el evento a PENDING.
        expired++;
        domainEvents.emit('venue.booking_expired', { bookingId: b.uid }, null);
      }
    } catch (error) {
      this.logger.error('Falló el vencimiento de solicitudes', error as Error);
    } finally {
      this.running = false;
    }
    return expired;
  }
}
