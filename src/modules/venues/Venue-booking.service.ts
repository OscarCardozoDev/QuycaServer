import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { EventService } from 'src/modules/events/Event.service';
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
import {
  MAX_AVAILABILITY_DAYS,
  bookingExpiresAt,
  fitsSchedule,
  hasVenueConflict,
  isOverlapViolation,
} from './venue-rules';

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

/** La solicitud con su vencimiento calculado; solo las `PENDING` vencen. */
const withExpiry = <T extends BookingRow>(b: T) => ({
  ...b,
  expiresAt: b.status === 'PENDING' ? bookingExpiresAt(b) : null,
});

@Injectable()
export class VenueBookingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly events: EventService,
  ) {}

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
      if (await hasVenueConflict(this.prisma, venue.uid, startsAt, endsAt)) {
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

  /** Contador del sidebar: solicitudes por responder del tenant del espacio. */
  countPending(): Promise<number> {
    return this.prisma.venueBooking.count({ where: { status: 'PENDING' } });
  }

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
          isBookable: true,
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
        select: {
          uid: true,
          venueId: true,
          eventId: true,
          title: true,
          contactName: true,
          status: true,
          startsAt: true,
          endsAt: true,
        },
      }),
    ]);
    // Eventos aprobados de la institución en sus espacios, sin solicitud propia:
    // los que llegaron por solicitud ya salen como reserva.
    const booked = bookings.flatMap((b) => (b.eventId ? [b.eventId] : []));
    const events = await this.prisma.events.findMany({
      where: {
        venueId: { in: venues.map((v) => v.uid) },
        uid: { notIn: booked },
        isActive: true,
        status: 'APPROVED',
        startDate: { lt: to },
        endDate: { gt: from },
      },
      orderBy: { startDate: 'asc' },
      select: {
        uid: true,
        venueId: true,
        name: true,
        startDate: true,
        endDate: true,
      },
    });
    return { venues, blocks, bookings, events };
  }

  private async getManaged(bookingId: string) {
    // La extensión agrega la institución: una solicitud de otro tenant no existe (404).
    // `institutionId` (el del espacio) solo sirve para escribir el evento; no sale en la respuesta.
    const b = await this.prisma.venueBooking.findFirst({
      where: { uid: bookingId },
      select: { ...BOOKING_SELECT, institutionId: true },
    });
    if (!b) throw new NotFoundException('Solicitud no encontrada');
    return b;
  }

  async respond({ bookingId, actorId, decision, note }: RespondVenueBookingUseCase) {
    const b = await this.getManaged(bookingId);
    const text = note?.trim();
    const now = new Date();
    const stale = () => new ConflictException('La solicitud cambió; vuelve a cargarla');

    // Avisos del evento, para después del commit.
    let after: Array<() => void> = [];
    if (decision === 'ACCEPT' || decision === 'REJECT') {
      if (b.status !== 'PENDING') throw new ConflictException('La solicitud ya no está pendiente');
      if (decision === 'REJECT') {
        if (!text) throw new BadRequestException('Indica el motivo del rechazo');
        const reject = async (db: Pick<PrismaService, 'venueBooking'>) => {
          const { count } = await db.venueBooking.updateMany({
            where: { uid: b.uid, status: 'PENDING' },
            data: { status: 'REJECTED', responseNote: text, respondedAt: now },
          });
          if (!count) throw stale();
        };
        if (b.eventId) {
          // El evento vuelve a PENDING con el motivo, en la misma transacción.
          after = await this.prisma.$transaction(async (tx) => {
            const r = await this.events.resolveVenueDecision(tx, b, 'REJECT', actorId, text);
            await reject(tx);
            return r.after;
          });
        } else {
          await reject(this.prisma);
        }
        domainEvents.emit('venue.booking_rejected', { bookingId: b.uid, actorId }, null);
      } else {
        const r = await this.accept(b, now, stale, actorId);
        after = r.after;
        if (r.applied) domainEvents.emit('venue.booking_accepted', { bookingId: b.uid, actorId }, null);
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
      const cancel = async (db: Pick<PrismaService, 'venueBooking'>) => {
        const { count } = await db.venueBooking.updateMany({
          where: { uid: b.uid, status: 'ACCEPTED' },
          data: { status: 'CANCELLED', cancelledBy: actorId, cancelReason: text, cancelledAt: now, isLate: force },
        });
        if (!count) throw stale();
      };
      if (b.eventId) {
        // El evento aprobado pierde su lugar: vuelve a PENDING con el motivo.
        after = await this.prisma.$transaction(async (tx) => {
          const r = await this.events.resolveVenueDecision(tx, b, 'CANCEL', actorId, text);
          await cancel(tx);
          return r.after;
        });
      } else {
        await cancel(this.prisma);
      }
      domainEvents.emit('venue.booking_cancelled', { bookingId: b.uid, actorId, by: 'manager' }, null);
    }
    after.forEach((emit) => emit());
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { institutionId: _tenant, ...row } = await this.getManaged(b.uid);
    return withExpiry(row);
  }

  /** Candado del espacio + chequeo de cruce + cambio de estado, en una transacción. */
  private async accept(b: BookingRow & { institutionId: string }, now: Date, stale: () => Error, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "uid" FROM "Venue" WHERE "uid" = ${b.venueId}::uuid FOR UPDATE`;
        if (await hasVenueConflict(tx, b.venueId, b.startsAt, b.endsAt, b.uid)) {
          throw new ConflictException('La franja ya está ocupada por otra solicitud o un bloqueo');
        }
        // Primero el evento (mismo orden de bloqueo que el organizador). Si ya no espera
        // el espacio, `resolveVenueDecision` deja la solicitud CANCELLED y no se acepta.
        let after: Array<() => void> = [];
        if (b.eventId) {
          const r = await this.events.resolveVenueDecision(tx, b, 'ACCEPT', actorId);
          if (!r.applied) return { applied: false, after: r.after };
          after = r.after;
        }
        const { count } = await tx.venueBooking.updateMany({
          where: { uid: b.uid, status: 'PENDING' },
          data: { status: 'ACCEPTED', respondedAt: now },
        });
        if (!count) throw stale();
        return { applied: true, after };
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
              // La zona del espacio: las horas se muestran en hora de pared del lugar.
              institution: { select: { name: true, slug: true, timezone: true } },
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
