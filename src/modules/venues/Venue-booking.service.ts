import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { domainEvents } from 'src/events/domain-events';
import { runAsTenant, runWithoutTenant } from 'src/tenant/tenant-context';
import { wallTimeToUtc } from 'src/utils/institutionTime';
import type { Prisma } from 'src/generated/prisma/client';
import type { CreateVenueBookingUseCase, RespondVenueBookingUseCase } from './Venue.interface';
import type {
  ListVenueBookingsDto,
  MyVenueBookingsDto,
  VenueAvailabilityDto,
} from './Venue.dto';
import { MAX_AVAILABILITY_DAYS, bookingExpiresAt, fitsSchedule } from './venue-rules';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_PENDING_PER_VENUE = 3;

const BOOKING_SELECT = {
  uid: true,
  venueId: true,
  requesterId: true,
  eventId: true,
  title: true,
  activityType: true,
  description: true,
  startsAt: true,
  endsAt: true,
  contactName: true,
  contactEmail: true,
  contactPhone: true,
  status: true,
  responseNote: true,
  respondedAt: true,
  cancelledBy: true,
  cancelReason: true,
  cancelledAt: true,
  isLate: true,
  createdAt: true,
  venue: { select: { name: true, slug: true } },
} as const;

type BookingRow = Prisma.VenueBookingGetPayload<{ select: typeof BOOKING_SELECT }>;
type Db = Pick<PrismaService, 'venueBooking' | 'venueBlock'>;

/** `venue_booking_no_overlap` (código 23P01) llega con formas distintas según el adaptador. */
function isOverlapViolation(e: unknown): boolean {
  const meta = (e as { meta?: unknown })?.meta;
  return /23P01|venue_booking_no_overlap/.test(
    `${(e as Error)?.message ?? ''} ${meta ? JSON.stringify(meta) : ''}`,
  );
}

/** La solicitud con su vencimiento calculado; solo las `PENDING` vencen. */
const withExpiry = <T extends BookingRow>(b: T) => ({
  ...b,
  expiresAt: b.status === 'PENDING' ? bookingExpiresAt(b) : null,
});

@Injectable()
export class VenueBookingService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** ¿Hay una aceptada o un bloqueo que se cruce con la franja? */
  private async hasConflict(db: Db, venueId: string, startsAt: Date, endsAt: Date, exclude?: string) {
    const range = { startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
    const [booking, block] = await Promise.all([
      db.venueBooking.findFirst({
        where: { venueId, status: 'ACCEPTED', ...range, ...(exclude ? { uid: { not: exclude } } : {}) },
        select: { uid: true },
      }),
      db.venueBlock.findFirst({ where: { venueId, ...range }, select: { uid: true } }),
    ]);
    return !!(booking || block);
  }

  // ─── Solicitar (cualquier sesión; el espacio es de otro tenant) ────────────

  async create({ venueId, requesterId, data }: CreateVenueBookingUseCase) {
    // Lectura sin tenant con filtro explícito; la escritura va con el tenant del espacio.
    const venue = await runWithoutTenant(() =>
      this.prisma.venue.findFirst({
        where: { uid: venueId, isPublished: true, isBookable: true, isActive: true },
        select: {
          uid: true,
          institutionId: true,
          institution: { select: { timezone: true } },
          schedule: { select: { dayOfWeek: true, opensMin: true, closesMin: true } },
        },
      }),
    );
    if (!venue) throw new NotFoundException('Espacio no encontrado');

    const tz = venue.institution.timezone;
    const startsAt = wallTimeToUtc(data.startsAt, tz);
    const endsAt = wallTimeToUtc(data.endsAt, tz);
    if (!(startsAt < endsAt)) throw new BadRequestException('startsAt debe ser anterior a endsAt');
    if (startsAt <= new Date()) throw new BadRequestException('La fecha de inicio debe estar en el futuro');
    if (!fitsSchedule(venue.schedule, startsAt, endsAt, tz)) {
      throw new BadRequestException('La franja debe caber en un horario de atención del espacio');
    }

    const created = await runAsTenant(venue.institutionId, async () => {
      if (await this.hasConflict(this.prisma, venue.uid, startsAt, endsAt)) {
        throw new BadRequestException('La franja ya está ocupada');
      }
      // ponytail: sin bloqueo; dos solicitudes simultáneas pueden pasar de 3. Se acepta.
      const pending = await this.prisma.venueBooking.count({
        where: { venueId: venue.uid, requesterId, status: 'PENDING' },
      });
      if (pending >= MAX_PENDING_PER_VENUE) {
        throw new ConflictException('Ya tienes 3 solicitudes pendientes en este espacio');
      }
      return this.prisma.venueBooking.create({
        data: {
          institutionId: venue.institutionId,
          venueId: venue.uid,
          requesterId,
          title: data.title,
          activityType: data.activityType,
          description: data.description,
          startsAt,
          endsAt,
          contactName: data.contactName,
          contactEmail: data.contactEmail,
          contactPhone: data.contactPhone,
        },
        select: BOOKING_SELECT,
      });
    });
    domainEvents.emit(
      'venue.booking_requested',
      { bookingId: created.uid, actorId: requesterId },
      venue.institutionId,
    );
    return withExpiry(created);
  }

  // ─── Gestión (tenant de la sesión: la extensión filtra) ────────────────────

  async list(q: ListVenueBookingsDto) {
    const rows = await this.prisma.venueBooking.findMany({
      where: { ...(q.status ? { status: q.status } : {}), ...(q.venueId ? { venueId: q.venueId } : {}) },
      orderBy: { startsAt: 'asc' },
      take: 200,
      select: BOOKING_SELECT,
    });
    const people = await this.prisma.users.findMany({
      where: { uid: { in: [...new Set(rows.map((r) => r.requesterId))] } },
      select: { uid: true, name: true, lastName: true },
    });
    const names = new Map(people.map((u) => [u.uid, `${u.name} ${u.lastName}`.trim()]));
    return rows.map((r) => ({ ...withExpiry(r), requesterName: names.get(r.requesterId) ?? null }));
  }

  async calendar(q: VenueAvailabilityDto) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (!(from < to)) throw new BadRequestException('from debe ser anterior a to');
    if (to.getTime() - from.getTime() > MAX_AVAILABILITY_DAYS * DAY_MS) {
      throw new BadRequestException(`El rango máximo es de ${MAX_AVAILABILITY_DAYS} días`);
    }
    const range = { startsAt: { lt: to }, endsAt: { gt: from } };
    const [venues, blocks, bookings] = await Promise.all([
      this.prisma.venue.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        select: {
          uid: true,
          name: true,
          schedule: { select: { dayOfWeek: true, opensMin: true, closesMin: true } },
        },
      }),
      this.prisma.venueBlock.findMany({
        where: range,
        orderBy: { startsAt: 'asc' },
        select: { uid: true, venueId: true, startsAt: true, endsAt: true, reason: true },
      }),
      this.prisma.venueBooking.findMany({
        where: { status: { in: ['PENDING', 'ACCEPTED'] }, ...range },
        orderBy: { startsAt: 'asc' },
        select: { uid: true, venueId: true, title: true, status: true, startsAt: true, endsAt: true },
      }),
    ]);
    return { venues, blocks, bookings };
  }

  private async getManaged(bookingId: string): Promise<BookingRow> {
    // La extensión agrega la institución: una solicitud de otro tenant no existe (404).
    const b = await this.prisma.venueBooking.findFirst({
      where: { uid: bookingId },
      select: BOOKING_SELECT,
    });
    if (!b) throw new NotFoundException('Solicitud no encontrada');
    return b;
  }

  async respond({ bookingId, actorId, decision, note }: RespondVenueBookingUseCase) {
    const b = await this.getManaged(bookingId);
    const text = note?.trim();
    const now = new Date();
    const stale = () => new ConflictException('La solicitud cambió; vuelve a cargarla');

    if (decision === 'ACCEPT' || decision === 'REJECT') {
      if (b.status !== 'PENDING') throw new ConflictException('La solicitud ya no está pendiente');
      // E5: si `b.eventId` no es null, además mover el evento (APPROVED / de vuelta a PENDING).
      if (decision === 'REJECT') {
        if (!text) throw new BadRequestException('Indica el motivo del rechazo');
        const { count } = await this.prisma.venueBooking.updateMany({
          where: { uid: b.uid, status: 'PENDING' },
          data: { status: 'REJECTED', responseNote: text, respondedAt: now },
        });
        if (!count) throw stale();
        domainEvents.emit('venue.booking_rejected', { bookingId: b.uid, actorId }, null);
      } else {
        await this.accept(b, now, stale);
        domainEvents.emit('venue.booking_accepted', { bookingId: b.uid, actorId }, null);
      }
    } else {
      if (b.status !== 'ACCEPTED') throw new ConflictException('Solo se cancela una solicitud aceptada');
      if (!text) throw new BadRequestException('Indica el motivo de la cancelación');
      const force = decision === 'CANCEL_FORCE_MAJEURE';
      if (force ? b.startsAt <= now : b.startsAt.getTime() - now.getTime() < 5 * DAY_MS) {
        throw new ConflictException(
          force
            ? 'La franja ya empezó'
            : 'Faltan menos de 5 días: solo se cancela por fuerza mayor',
        );
      }
      // E5: si `b.eventId` no es null, el evento vuelve a AWAITING_VENUE.
      const { count } = await this.prisma.venueBooking.updateMany({
        where: { uid: b.uid, status: 'ACCEPTED' },
        data: { status: 'CANCELLED', cancelledBy: actorId, cancelReason: text, cancelledAt: now, isLate: force },
      });
      if (!count) throw stale();
      domainEvents.emit('venue.booking_cancelled', { bookingId: b.uid, actorId, by: 'manager' }, null);
    }
    return withExpiry(await this.getManaged(b.uid));
  }

  /** Candado del espacio + chequeo de cruce + cambio de estado, en una transacción. */
  private async accept(b: BookingRow, now: Date, stale: () => Error) {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "uid" FROM "Venue" WHERE "uid" = ${b.venueId}::uuid FOR UPDATE`;
        if (await this.hasConflict(tx, b.venueId, b.startsAt, b.endsAt, b.uid)) {
          throw new ConflictException('La franja ya está ocupada por otra solicitud o un bloqueo');
        }
        const { count } = await tx.venueBooking.updateMany({
          where: { uid: b.uid, status: 'PENDING' },
          data: { status: 'ACCEPTED', respondedAt: now },
        });
        if (!count) throw stale();
      });
    } catch (e) {
      if (isOverlapViolation(e)) throw new ConflictException('La franja ya está ocupada');
      throw e;
    }
  }

  // ─── Solicitante (sin tenant: `requesterId` explícito) ─────────────────────

  async mine(requesterId: string, { scope }: MyVenueBookingsDto) {
    const now = new Date();
    const open = { status: { in: ['PENDING', 'ACCEPTED'] as ('PENDING' | 'ACCEPTED')[] }, endsAt: { gt: now } };
    const where: Prisma.VenueBookingWhereInput =
      scope === 'closed'
        ? { requesterId, NOT: open }
        : scope === 'active'
          ? { requesterId, ...open }
          : { requesterId };
    const rows = await runWithoutTenant(() =>
      this.prisma.venueBooking.findMany({
        where,
        orderBy: { startsAt: scope === 'closed' ? 'desc' : 'asc' },
        take: 200,
        select: {
          ...BOOKING_SELECT,
          venue: {
            select: {
              name: true,
              slug: true,
              address: true,
              city: true,
              contactPhone: true,
              contactEmail: true,
              institution: { select: { name: true, slug: true } },
            },
          },
        },
      }),
    );
    return rows.map(({ venue, ...b }) => {
      const { contactPhone, contactEmail, ...rest } = venue;
      return {
        ...withExpiry({ ...b, venue: { name: venue.name, slug: venue.slug } }),
        venue: {
          ...rest,
          // El contacto del espacio solo se entrega con la solicitud aceptada.
          ...(b.status === 'ACCEPTED' ? { contactPhone, contactEmail } : {}),
        },
      };
    });
  }

  async cancelMine(requesterId: string, bookingId: string, reason: string) {
    const b = await runWithoutTenant(() =>
      this.prisma.venueBooking.findFirst({
        where: { uid: bookingId, requesterId },
        select: { uid: true, institutionId: true, eventId: true, status: true, startsAt: true },
      }),
    );
    if (!b) throw new NotFoundException('Solicitud no encontrada');
    // E5: una solicitud de evento se cancela desde el evento, que luego cablea esta rama.
    if (b.eventId) throw new ConflictException('Se cancela desde el evento');
    if (b.status !== 'PENDING' && b.status !== 'ACCEPTED') {
      throw new ConflictException('La solicitud ya no se puede cancelar');
    }
    const now = new Date();
    if (b.status === 'ACCEPTED' && b.startsAt.getTime() - now.getTime() < 48 * HOUR_MS) {
      throw new ConflictException('Faltan menos de 48 horas: contacta al espacio');
    }
    const { count } = await runAsTenant(b.institutionId, () =>
      this.prisma.venueBooking.updateMany({
        where: { uid: b.uid, status: b.status },
        data: { status: 'CANCELLED', cancelledBy: requesterId, cancelReason: reason.trim(), cancelledAt: now },
      }),
    );
    if (!count) throw new ConflictException('La solicitud cambió; vuelve a cargarla');
    domainEvents.emit(
      'venue.booking_cancelled',
      { bookingId: b.uid, actorId: requesterId, by: 'requester' },
      b.institutionId,
    );
    return { uid: b.uid, status: 'CANCELLED' as const };
  }
}
