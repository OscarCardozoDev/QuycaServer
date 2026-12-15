/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- mocks de jest */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { tenantStorage } from 'src/tenant/tenant-context';
import { addDays, todayIn } from 'src/utils/institutionTime';
import { VenueBookingService } from '../Venue-booking.service';
import { VenueBookingExpirer } from '../venue-booking-expirer';

const TZ = 'America/Bogota';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T_VENUE = 'tenant-venue';

const venue = {
  uid: 'v1',
  institutionId: T_VENUE,
  institution: { timezone: TZ },
  // Todos los días, 8:00 a 22:00.
  schedule: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, opensMin: 480, closesMin: 1320 })),
};

const day = addDays(todayIn(TZ), 10);
const dto = (extra = {}) => ({
  title: 'Muestra',
  activityType: 'EXHIBITION' as const,
  description: 'x',
  startsAt: `${day}T10:00`,
  endsAt: `${day}T12:00`,
  contactName: 'Ana',
  contactEmail: 'a@x.co',
  contactPhone: '3',
  ...extra,
});

/** Guarda el tenant con el que se llamó cada escritura. */
function setup(over: Record<string, any> = {}) {
  const seen: any[] = [];
  const spy = (fn: jest.Mock) =>
    fn.mockImplementation(() => {
      seen.push({ ...tenantStorage.getStore() });
      return Promise.resolve({ count: 1 });
    });
  const prisma: any = {
    venue: { findFirst: jest.fn().mockResolvedValue(venue) },
    venueBooking: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ uid: 'b1', status: 'PENDING', eventId: null, createdAt: new Date(), ...data })),
      updateMany: spy(jest.fn()),
    },
    venueBlock: { findFirst: jest.fn().mockResolvedValue(null) },
    ...over,
  };
  return { prisma, seen, svc: new VenueBookingService(prisma, {} as any) };
}

describe('VenueBookingService.create (RF-ESP-08-C3, RF-ESP-08-C4, RF-ESP-08-C5, RF-ESP-15-C1)', () => {
  it('espacio que no recibe solicitudes: 404', async () => {
    const { prisma, svc } = setup();
    prisma.venue.findFirst.mockResolvedValue(null);
    await expect(svc.create({ venueId: 'v1', requesterId: 'u1', data: dto() })).rejects.toBeInstanceOf(NotFoundException);
    // El filtro de visibilidad va explícito: si alguien lo quita, se pide un borrador.
    expect(prisma.venue.findFirst.mock.calls[0][0].where).toMatchObject({ isPublished: true, isBookable: true, isActive: true });
  });

  it('fecha pasada o franja fuera del horario: 400', async () => {
    const { svc } = setup();
    await expect(
      svc.create({ venueId: 'v1', requesterId: 'u1', data: dto({ startsAt: `${addDays(todayIn(TZ), -1)}T10:00`, endsAt: `${addDays(todayIn(TZ), -1)}T12:00` }) }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.create({ venueId: 'v1', requesterId: 'u1', data: dto({ startsAt: `${day}T06:00`, endsAt: `${day}T09:00` }) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cruce con una aceptada o con un bloqueo: 400', async () => {
    const a = setup();
    a.prisma.venueBooking.findFirst.mockResolvedValue({ uid: 'x' });
    await expect(a.svc.create({ venueId: 'v1', requesterId: 'u1', data: dto() })).rejects.toBeInstanceOf(BadRequestException);
    const b = setup();
    b.prisma.venueBlock.findFirst.mockResolvedValue({ uid: 'x' });
    await expect(b.svc.create({ venueId: 'v1', requesterId: 'u1', data: dto() })).rejects.toBeInstanceOf(BadRequestException);
    expect(b.prisma.venueBooking.create).not.toHaveBeenCalled();
  });

  it('la cuarta pendiente en el espacio: 409', async () => {
    const { prisma, svc } = setup();
    prisma.venueBooking.count.mockResolvedValue(3);
    await expect(svc.create({ venueId: 'v1', requesterId: 'u1', data: dto() })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.venueBooking.create).not.toHaveBeenCalled();
  });

  it('la fila queda en la institución del espacio y a nombre de la sesión, con ese tenant', async () => {
    const { prisma, svc } = setup();
    prisma.venueBooking.create.mockImplementation(({ data }: any) => {
      expect(tenantStorage.getStore()).toMatchObject({ institutionId: T_VENUE, bypass: false });
      return Promise.resolve({ uid: 'b1', status: 'PENDING', eventId: null, createdAt: new Date(), ...data });
    });
    await svc.create({ venueId: 'v1', requesterId: 'u1', data: dto() });
    const data = prisma.venueBooking.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ institutionId: T_VENUE, requesterId: 'u1', venueId: 'v1' });
  });
});

describe('VenueBookingService.respond: plazos de cancelación (RF-ESP-19-C3)', () => {
  const accepted = (startsAt: Date) => ({
    uid: 'b1', venueId: 'v1', requesterId: 'u9', eventId: null, status: 'ACCEPTED', startsAt, endsAt: new Date(+startsAt + HOUR), createdAt: new Date(),
  });
  const run = (startsAt: Date, decision: any, note: string | undefined = 'Motivo') => {
    const ctx = setup();
    ctx.prisma.venueBooking.findFirst.mockResolvedValue(accepted(startsAt));
    return { ...ctx, p: ctx.svc.respond({ bookingId: 'b1', actorId: 'm1', decision, note }) };
  };

  it('a menos de 5 días sin fuerza mayor: 409 y no escribe', async () => {
    const { prisma, p } = run(new Date(Date.now() + 4 * DAY), 'CANCEL');
    await expect(p).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.venueBooking.updateMany).not.toHaveBeenCalled();
  });

  it('a 5 días o más cancela; con fuerza mayor a 4 días cancela con isLate', async () => {
    const ok = run(new Date(Date.now() + 5 * DAY + HOUR), 'CANCEL');
    await ok.p;
    expect(ok.prisma.venueBooking.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'CANCELLED', isLate: false });
    const fm = run(new Date(Date.now() + 4 * DAY), 'CANCEL_FORCE_MAJEURE');
    await fm.p;
    expect(fm.prisma.venueBooking.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'CANCELLED', isLate: true, cancelledBy: 'm1' });
  });

  it('sin motivo: 400; la escritura va condicionada al estado leído', async () => {
    await expect(run(new Date(Date.now() + 9 * DAY), 'CANCEL', ' ').p).rejects.toBeInstanceOf(BadRequestException);
    const ok = run(new Date(Date.now() + 9 * DAY), 'CANCEL');
    await ok.p;
    expect(ok.prisma.venueBooking.updateMany.mock.calls[0][0].where).toEqual({ uid: 'b1', status: 'ACCEPTED' });
  });

  it('si otra petición cambió el estado (count 0): 409', async () => {
    const { prisma, p } = run(new Date(Date.now() + 9 * DAY), 'CANCEL');
    prisma.venueBooking.updateMany.mockResolvedValue({ count: 0 });
    await expect(p).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('VenueBookingService.respond con la solicitud de un evento (RF-ESP-10-C3, RF-ESP-10-C4, RF-ESP-10-C5)', () => {
  const row = (over: Record<string, any> = {}) => ({
    uid: 'b1', venueId: 'v1', institutionId: T_VENUE, requesterId: 'u9', eventId: 'e1', status: 'PENDING',
    startsAt: new Date(Date.now() + 20 * DAY), endsAt: new Date(Date.now() + 20 * DAY + HOUR), createdAt: new Date(), ...over,
  });
  function ctx(b: any, applied = true) {
    const order: string[] = [];
    const after = jest.fn();
    const events = {
      resolveVenueDecision: jest.fn().mockImplementation(() => {
        order.push('event');
        return Promise.resolve({ applied, after: [after] });
      }),
    };
    const prisma: any = {
      venueBooking: {
        // La lectura por uid es la de la solicitud; la del cruce (por franja) no encuentra nada.
        findFirst: jest.fn().mockImplementation(({ where }) => Promise.resolve(where.uid && !where.venueId ? b : null)),
        updateMany: jest.fn().mockImplementation(() => {
          order.push('booking');
          return Promise.resolve({ count: 1 });
        }),
      },
      venueBlock: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn(),
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(prisma)),
    };
    return { prisma, events, order, after, svc: new VenueBookingService(prisma, events as any) };
  }

  it('ACCEPT: mueve el evento primero y luego acepta la solicitud, todo en una transacción', async () => {
    const { svc, prisma, events, order, after } = ctx(row());
    await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'ACCEPT' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(events.resolveVenueDecision).toHaveBeenCalledWith(prisma, expect.objectContaining({ uid: 'b1', eventId: 'e1', institutionId: T_VENUE }), 'ACCEPT', 'm1');
    expect(order).toEqual(['event', 'booking']);
    expect(prisma.venueBooking.updateMany.mock.calls[0][0].data.status).toBe('ACCEPTED');
    expect(after).toHaveBeenCalled();
  });

  it('ACCEPT con el evento ya movido: la solicitud no se acepta (la deja CANCELLED resolveVenueDecision)', async () => {
    const { svc, prisma, after } = ctx(row(), false);
    await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'ACCEPT' });
    expect(prisma.venueBooking.updateMany).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalled();
  });

  it('REJECT: el evento vuelve a PENDING con el motivo y la solicitud queda REJECTED', async () => {
    const { svc, prisma, events, order } = ctx(row());
    await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'REJECT', note: 'Mantenimiento' });
    expect(events.resolveVenueDecision).toHaveBeenCalledWith(prisma, expect.anything(), 'REJECT', 'm1', 'Mantenimiento');
    expect(order).toEqual(['event', 'booking']);
    expect(prisma.venueBooking.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'REJECTED', responseNote: 'Mantenimiento' });
  });

  it('CANCEL de una aceptada: el evento vuelve a PENDING con el motivo', async () => {
    const { svc, prisma, events } = ctx(row({ status: 'ACCEPTED' }));
    await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'CANCEL', note: 'Se inundó' });
    expect(events.resolveVenueDecision).toHaveBeenCalledWith(prisma, expect.anything(), 'CANCEL', 'm1', 'Se inundó');
    expect(prisma.venueBooking.updateMany.mock.calls[0][0].data.status).toBe('CANCELLED');
  });

  it('una solicitud suelta nunca llama al servicio de eventos', async () => {
    const { svc, events } = ctx(row({ eventId: null }));
    await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'REJECT', note: 'x' });
    expect(events.resolveVenueDecision).not.toHaveBeenCalled();
  });

  it('la respuesta no expone el tenant del espacio', async () => {
    const { svc } = ctx(row());
    expect(await svc.respond({ bookingId: 'b1', actorId: 'm1', decision: 'ACCEPT' })).not.toHaveProperty('institutionId');
  });
});

describe('VenueBookingService.cancelMine (RF-ESP-19-C1, RF-ESP-13-C3)', () => {
  const row = (over: Record<string, any>) => ({ uid: 'b1', institutionId: T_VENUE, eventId: null, status: 'ACCEPTED', startsAt: new Date(Date.now() + 49 * HOUR), ...over });
  const cancel = (r: any) => {
    const ctx = setup();
    ctx.prisma.venueBooking.findFirst.mockResolvedValue(r);
    return { ...ctx, p: ctx.svc.cancelMine('u1', 'b1', 'Ya no') };
  };

  it('aceptada a 47 horas: 409; a 49 horas: cancela, con el tenant del espacio', async () => {
    const no = cancel(row({ startsAt: new Date(Date.now() + 47 * HOUR) }));
    await expect(no.p).rejects.toBeInstanceOf(ConflictException);
    expect(no.prisma.venueBooking.updateMany).not.toHaveBeenCalled();
    const ok = cancel(row({}));
    await ok.p;
    expect(ok.seen[0]).toMatchObject({ institutionId: T_VENUE, bypass: false });
  });

  it('pendiente cancela siempre; de evento: 409; ajena (no la encuentra): 404', async () => {
    await cancel(row({ status: 'PENDING', startsAt: new Date(Date.now() + HOUR) })).p;
    await expect(cancel(row({ eventId: 'e1' })).p).rejects.toThrow('Se cancela desde el evento');
    const none = cancel(null);
    await expect(none.p).rejects.toBeInstanceOf(NotFoundException);
    // La lectura filtra por solicitante: sin eso cualquiera cancelaría la de otro.
    expect(none.prisma.venueBooking.findFirst.mock.calls[0][0].where).toMatchObject({ requesterId: 'u1' });
  });
});

describe('VenueBookingExpirer.pass (RF-ESP-24-C1, RF-ESP-24-C3)', () => {
  const now = new Date('2027-03-10T12:00:00Z');
  const row = (uid: string, over: Record<string, any>) => ({ uid, institutionId: T_VENUE, eventId: null, createdAt: now, startsAt: new Date(+now + 30 * DAY), ...over });
  function expirer(rows: any[]) {
    const seen: any[] = [];
    const events = { resolveVenueDecision: jest.fn().mockResolvedValue({ applied: true, after: [] }) };
    const prisma: any = {
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(prisma)),
      venueBooking: {
        findMany: jest.fn().mockResolvedValue(rows),
        updateMany: jest.fn().mockImplementation(() => {
          seen.push({ ...tenantStorage.getStore() });
          return Promise.resolve({ count: 1 });
        }),
      },
    };
    return { prisma, seen, events, e: new VenueBookingExpirer(prisma, { get: () => 'development' } as any, events as any) };
  }

  it('vence a los 7 días, con el tenant del espacio y condicionado a PENDING (C1)', async () => {
    const { prisma, seen, e } = expirer([row('old', { createdAt: new Date(+now - 8 * DAY) })]);
    expect(await e.pass(now)).toBe(1);
    expect(prisma.venueBooking.updateMany.mock.calls[0][0]).toMatchObject({ where: { uid: 'old', status: 'PENDING' }, data: { status: 'EXPIRED' } });
    expect(seen[0]).toMatchObject({ institutionId: T_VENUE, bypass: false });
  });

  it('no toca las recientes ni las que la consulta no trae; solo lee PENDING (C3)', async () => {
    const { prisma, e } = expirer([
      row('recent', { createdAt: new Date(+now - 2 * DAY) }),
      row('soon-loose', { createdAt: now, startsAt: new Date(+now + 3 * DAY) }),
    ]);
    expect(await e.pass(now)).toBe(0);
    expect(prisma.venueBooking.updateMany).not.toHaveBeenCalled();
    expect(prisma.venueBooking.findMany.mock.calls[0][0].where.status).toBe('PENDING');
  });

  it('la de evento vence 5 días antes del inicio; la suelta, al inicio', async () => {
    const { prisma, e } = expirer([
      row('ev', { eventId: 'e1', startsAt: new Date(+now + 4 * DAY) }),
      row('loose', { startsAt: new Date(+now - HOUR) }),
    ]);
    expect(await e.pass(now)).toBe(2);
    expect(prisma.venueBooking.updateMany).toHaveBeenCalledTimes(2);
  });

  it('la de evento mueve el evento con EXPIRE y sin actor, dentro de una transacción, y la vence en el tenant del espacio', async () => {
    const { prisma, seen, events, e } = expirer([row('ev', { eventId: 'e1', startsAt: new Date(+now + 4 * DAY) })]);
    expect(await e.pass(now)).toBe(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(events.resolveVenueDecision).toHaveBeenCalledWith(prisma, expect.objectContaining({ uid: 'ev', eventId: 'e1', institutionId: T_VENUE }), 'EXPIRE', null);
    expect(prisma.venueBooking.updateMany.mock.calls[0][0]).toMatchObject({ where: { uid: 'ev', status: 'PENDING' }, data: { status: 'EXPIRED' } });
    expect(seen[0]).toMatchObject({ institutionId: T_VENUE, bypass: false });
  });

  it('la de evento con count 0: aborta la transacción (el evento no se mueve solo) y no cuenta', async () => {
    const { prisma, e } = expirer([row('ev', { eventId: 'e1', startsAt: new Date(+now + 4 * DAY) })]);
    prisma.venueBooking.updateMany.mockResolvedValue({ count: 0 });
    // Un $transaction real revierte cuando el callback lanza: aquí basta ver que lanza.
    let threw = false;
    prisma.$transaction.mockImplementation(async (cb: (t: unknown) => unknown) => {
      try {
        return await cb(prisma);
      } catch (err) {
        threw = true;
        throw err;
      }
    });
    expect(await e.pass(now)).toBe(0);
    expect(threw).toBe(true);
  });

  it('una suelta no abre transacción ni toca eventos', async () => {
    const { prisma, events, e } = expirer([row('loose', { createdAt: new Date(+now - 8 * DAY) })]);
    expect(await e.pass(now)).toBe(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(events.resolveVenueDecision).not.toHaveBeenCalled();
  });

  it('count 0 (otro la resolvió) no cuenta como vencida', async () => {
    const { prisma, e } = expirer([row('old', { createdAt: new Date(+now - 8 * DAY) })]);
    prisma.venueBooking.updateMany.mockResolvedValue({ count: 0 });
    expect(await e.pass(now)).toBe(0);
  });

  it('con NODE_ENV=test no arranca el temporizador', () => {
    const { prisma } = expirer([]);
    const e = new VenueBookingExpirer(prisma, { get: () => 'test' } as any, {} as any);
    e.onModuleInit();
    expect((e as any).timer).toBeNull();
  });
});
