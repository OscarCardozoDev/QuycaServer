/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- mocks de jest */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { EventService } from '../Event.service';
import { tenantStorage } from 'src/tenant/tenant-context';
import { domainEvents } from 'src/events/domain-events';

/**
 * E5 P1: eventos con espacio. Las filas de § 3.3 (`resolveVenueDecision`) y § 3.4 (salidas
 * del lado del evento) del plan. La extensión de tenant no existe en estos mocks: lo que se
 * prueba es QUÉ tenant presta cada escritura, en qué orden y qué avisos salen tras el commit.
 */

const T_EVENT = 'inst-event';
const T_VENUE = 'inst-venue';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Hoy + `days` a las 10:00 de Bogotá: la franja nunca cruza la medianoche, sin importar la hora de la corrida. */
const at = (days: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, 15, 0, 0));
};

const event = (over: object = {}) => ({
  uid: 'e1',
  name: 'Expo',
  description: 'Obras del semestre',
  eventType: 'EXHIBITION',
  status: 'PENDING',
  startDate: at(20),
  endDate: new Date(+at(20) + 2 * HOUR),
  locationKind: 'VENUE',
  venueId: 'v1',
  placeName: null,
  address: null,
  streamingUrl: null,
  isActive: true,
  createdById: 'org',
  institutionId: T_EVENT,
  ...over,
});

const ORG = { uid: 'org', contextRole: 'institutional' };

function setup(over: { venueInstitution?: string; live?: object | null; ev?: object } = {}) {
  const log: { name: string; tenant: any; args?: any }[] = [];
  const order: string[] = [];
  const spy = (name: string, value: unknown = undefined) =>
    jest.fn().mockImplementation((args?: unknown) => {
      log.push({ name, tenant: { ...tenantStorage.getStore() }, args });
      return Promise.resolve(value);
    });
  const venue = {
    uid: 'v1',
    institutionId: over.venueInstitution ?? T_VENUE,
    institution: { timezone: 'America/Bogota' },
    schedule: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, opensMin: 0, closesMin: 1440 })),
  };
  const live = over.live === undefined ? { uid: 'b1', institutionId: T_VENUE, status: 'PENDING', startsAt: new Date(Date.now() + 20 * DAY) } : over.live;
  const prisma: any = {
    events: {
      findFirst: spy('events.findFirst', event(over.ev)),
      updateMany: spy('events.updateMany', { count: 1 }),
      update: spy('events.update', {}),
      findUniqueOrThrow: spy('events.findUniqueOrThrow', { uid: 'e1' }),
    },
    eventStatusChange: { create: spy('history.create') },
    venue: { findFirst: spy('venue.findFirst', venue) },
    venueBooking: {
      findFirst: spy('booking.findFirst', live),
      updateMany: spy('booking.updateMany', { count: 1 }),
      create: spy('booking.create', { uid: 'nb1' }),
    },
    venueBlock: { findFirst: spy('block.findFirst', null) },
    users: { findUnique: spy('users.findUnique', { name: 'Ana', lastName: 'Ruiz', telNumber: null }) },
    credentials: { findUnique: spy('credentials.findUnique', { mail: 'ana@x.co' }) },
    $queryRaw: spy('lock'),
    $transaction: jest.fn(async (cb: (t: unknown) => unknown) => {
      const r = await cb(prisma);
      order.push('commit');
      return r;
    }),
  };
  const emitted: { name: string; payload: any; inst: unknown; tenant: any; afterCommit: boolean }[] = [];
  jest.spyOn(domainEvents, 'emit').mockImplementation(((name: string, payload: any, inst?: unknown) => {
    emitted.push({ name, payload, inst, tenant: { ...tenantStorage.getStore() }, afterCommit: order.includes('commit') });
  }) as any);
  const service = new EventService(prisma, {} as any);
  const writes = (name: string) => log.filter((l) => l.name === name);
  return { service, prisma, log, writes, emitted, order };
}

afterEach(() => jest.restoreAllMocks());

const booking = (over: object = {}) => ({ uid: 'b1', institutionId: T_VENUE, eventId: 'e1', ...over });

describe('resolveVenueDecision (plan E5 § 3.3)', () => {
  it('ACCEPT: AWAITING_VENUE → APPROVED en el tenant del evento, con historial y aviso en ese tenant', async () => {
    const { service, prisma, writes, emitted } = setup();
    const r = await service.resolveVenueDecision(prisma, booking(), 'ACCEPT', 'mgr');
    expect(r.applied).toBe(true);
    const upd = writes('events.updateMany')[0];
    expect(upd.tenant).toMatchObject({ institutionId: T_EVENT, bypass: false });
    expect(upd.args).toMatchObject({ where: { uid: 'e1', status: 'AWAITING_VENUE' }, data: { status: 'APPROVED' } });
    const h = writes('history.create')[0];
    expect(h.tenant.institutionId).toBe(T_EVENT);
    expect(h.args.data).toMatchObject({ institutionId: T_EVENT, from: 'AWAITING_VENUE', to: 'APPROVED', reason: 'venue.accepted', byUserId: 'mgr' });
    expect(writes('booking.updateMany')).toHaveLength(0);
    r.after.forEach((f) => f());
    expect(emitted[0]).toMatchObject({ name: 'event.approved', payload: { eventId: 'e1' } });
    expect(emitted[0].tenant.institutionId).toBe(T_EVENT);
  });

  it('ACCEPT con count 0: la solicitud queda CANCELLED (tenant del espacio), sin historial, y avisa al gestor', async () => {
    const { service, prisma, writes } = setup();
    prisma.events.updateMany.mockResolvedValue({ count: 0 });
    const emitted: any[] = [];
    jest.spyOn(domainEvents, 'emit').mockImplementation(((n: string, p: any, i: any) => emitted.push({ n, p, i })) as any);
    const r = await service.resolveVenueDecision(prisma, booking(), 'ACCEPT', 'mgr');
    expect(r.applied).toBe(false);
    const b = writes('booking.updateMany')[0];
    expect(b.tenant).toMatchObject({ institutionId: T_VENUE, bypass: false });
    expect(b.args).toMatchObject({ where: { uid: 'b1', status: 'PENDING' }, data: { status: 'CANCELLED', cancelledBy: 'mgr' } });
    expect(writes('history.create')).toHaveLength(0);
    r.after.forEach((f) => f());
    expect(emitted).toEqual([{ n: 'venue.booking_cancelled', p: { bookingId: 'b1', actorId: 'mgr', by: 'requester' }, i: T_VENUE }]);
  });

  it('REJECT: vuelve a PENDING con el motivo en feedback; con count 0 no escribe historial ni solicitud', async () => {
    const a = setup();
    await a.service.resolveVenueDecision(a.prisma, booking(), 'REJECT', 'mgr', 'Mantenimiento');
    expect(a.writes('events.updateMany')[0].args).toMatchObject({
      where: { uid: 'e1', status: 'AWAITING_VENUE' },
      data: { status: 'PENDING', feedback: 'Mantenimiento' },
    });
    expect(a.writes('history.create')[0].args.data).toMatchObject({ reason: 'venue.rejected', note: 'Mantenimiento', byUserId: 'mgr' });
    const b = setup();
    b.prisma.events.updateMany.mockResolvedValue({ count: 0 });
    const r = await b.service.resolveVenueDecision(b.prisma, booking(), 'REJECT', 'mgr', 'x');
    expect(r).toEqual({ applied: false, after: [] });
    expect(b.writes('history.create')).toHaveLength(0);
    expect(b.writes('booking.updateMany')).toHaveLength(0);
  });

  it('EXPIRE: feedback fijo, historial venue.expired y byUserId nulo aunque llegue un actor', async () => {
    const { service, prisma, writes } = setup();
    await service.resolveVenueDecision(prisma, booking(), 'EXPIRE', 'ignorado');
    expect(writes('events.updateMany')[0].args).toMatchObject({
      where: { status: 'AWAITING_VENUE' },
      data: { status: 'PENDING', feedback: 'El espacio no respondió a tiempo' },
    });
    expect(writes('history.create')[0].args.data).toMatchObject({ reason: 'venue.expired', byUserId: null });
  });

  it('CANCEL del gestor: APPROVED → PENDING con el motivo y venue.cancelled', async () => {
    const { service, prisma, writes } = setup();
    await service.resolveVenueDecision(prisma, booking(), 'CANCEL', 'mgr', 'Se inundó');
    expect(writes('events.updateMany')[0].args).toMatchObject({
      where: { uid: 'e1', status: 'APPROVED' },
      data: { status: 'PENDING', feedback: 'Se inundó' },
    });
    expect(writes('history.create')[0].args.data).toMatchObject({ from: 'APPROVED', to: 'PENDING', reason: 'venue.cancelled' });
  });

  it('una solicitud suelta (sin eventId) no toca ningún evento', async () => {
    const { service, prisma, log } = setup();
    expect(await service.resolveVenueDecision(prisma, booking({ eventId: null }), 'ACCEPT', 'mgr')).toEqual({ applied: false, after: [] });
    expect(log).toHaveLength(0);
  });
});

describe('salidas del lado del evento (plan E5 § 3.4)', () => {
  it('cancelar desde AWAITING_VENUE: solicitud PENDING → CANCELLED en el tenant del espacio, antes del commit el evento y el aviso después', async () => {
    const { service, writes, emitted, order } = setup({ ev: { status: 'AWAITING_VENUE' } });
    await service.cancelByOrganizer('e1', 'Ya no', ORG);
    const b = writes('booking.updateMany')[0];
    expect(b.tenant).toMatchObject({ institutionId: T_VENUE, bypass: false });
    expect(b.args).toMatchObject({
      where: { uid: 'b1', status: 'PENDING' },
      data: { status: 'CANCELLED', cancelledBy: 'org', cancelReason: 'Ya no', isLate: false },
    });
    expect(order).toEqual(['commit']);
    const n = emitted.find((e) => e.name === 'venue.booking_cancelled')!;
    expect(n).toMatchObject({ payload: { bookingId: 'b1', actorId: 'org', by: 'requester' }, inst: T_VENUE, afterCommit: true });
    // La lectura de la solicitud viva va sin filtro de tenant (solo lectura).
    expect(writes('booking.findFirst')[0].tenant.bypass).toBe(true);
  });

  it('cancelar desde APPROVED: ACCEPTED → CANCELLED, isLate solo con menos de 48 horas', async () => {
    const soon = setup({ ev: { status: 'APPROVED' }, live: { uid: 'b1', institutionId: T_VENUE, status: 'ACCEPTED', startsAt: new Date(Date.now() + 47 * HOUR) } });
    await soon.service.cancelByOrganizer('e1', 'x', ORG);
    expect(soon.writes('booking.updateMany')[0].args).toMatchObject({ where: { status: 'ACCEPTED' }, data: { isLate: true } });
    const far = setup({ ev: { status: 'APPROVED' }, live: { uid: 'b1', institutionId: T_VENUE, status: 'ACCEPTED', startsAt: new Date(Date.now() + 49 * HOUR) } });
    await far.service.cancelByOrganizer('e1', 'x', ORG);
    expect(far.writes('booking.updateMany')[0].args.data.isLate).toBe(false);
  });

  it('un evento sin espacio no busca ni toca solicitudes', async () => {
    const { service, writes } = setup({ ev: { status: 'PENDING', locationKind: 'EXTERNAL', venueId: null } });
    await service.cancelByOrganizer('e1', 'x', ORG);
    expect(writes('booking.findFirst')).toHaveLength(0);
    expect(writes('booking.updateMany')).toHaveLength(0);
  });

  it('el director cancela desde AWAITING_VENUE: la solicitud se cancela con él como actor', async () => {
    const { service, writes } = setup({ ev: { status: 'AWAITING_VENUE' } });
    await service.updateStatus({ uid: 'e1', status: 'CANCELLED' as any, feedback: 'No', actorId: 'dir' });
    expect(writes('booking.updateMany')[0].args.data).toMatchObject({ status: 'CANCELLED', cancelledBy: 'dir', cancelReason: 'No' });
  });

  it('count 0 al cancelar la solicitud revierte todo (409)', async () => {
    const { service, prisma } = setup({ ev: { status: 'AWAITING_VENUE' } });
    prisma.venueBooking.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.cancelByOrganizer('e1', 'x', ORG)).rejects.toBeInstanceOf(ConflictException);
  });

  it('editar la fecha de un evento APPROVED con espacio: la solicitud viva se cancela y el evento vuelve a PENDING', async () => {
    const { service, writes, emitted } = setup({
      ev: { status: 'APPROVED' },
      live: { uid: 'b1', institutionId: T_VENUE, status: 'ACCEPTED', startsAt: new Date(Date.now() + 20 * DAY) },
    });
    const startDate = at(25);
    await service.updateEventUseCase({ eventId: 'e1', data: { startDate, endDate: new Date(+startDate + 2 * HOUR) } }, ORG);
    expect(writes('events.updateMany')[0].args.data).toMatchObject({ status: 'PENDING' });
    expect(writes('booking.updateMany')[0].args).toMatchObject({ where: { uid: 'b1', status: 'ACCEPTED' }, data: { status: 'CANCELLED' } });
    expect(emitted.map((e) => e.name)).toContain('venue.booking_cancelled');
  });

  it('una edición de forma (el nombre) no toca la solicitud (RF-EVE-15-C1)', async () => {
    const { service, writes } = setup({ ev: { status: 'AWAITING_VENUE' } });
    await service.updateEventUseCase({ eventId: 'e1', data: { name: 'Otro nombre' } }, ORG);
    expect(writes('booking.findFirst')).toHaveLength(0);
    expect(writes('booking.updateMany')).toHaveLength(0);
    expect(writes('events.updateMany')).toHaveLength(0);
  });

  it('retirar la solicitud: solo el creador, solo desde AWAITING_VENUE; evento a PENDING con venue.withdrawn', async () => {
    const ok = setup({ ev: { status: 'AWAITING_VENUE' } });
    await ok.service.withdrawVenueRequest('e1', ORG);
    expect(ok.writes('events.updateMany')[0].args).toMatchObject({ where: { uid: 'e1', status: 'AWAITING_VENUE' }, data: { status: 'PENDING' } });
    expect(ok.writes('history.create')[0].args.data).toMatchObject({ reason: 'venue.withdrawn', byUserId: 'org' });
    expect(ok.writes('booking.updateMany')[0].args.data).toMatchObject({ status: 'CANCELLED', cancelledBy: 'org' });

    const other = setup({ ev: { status: 'AWAITING_VENUE' } });
    await expect(other.service.withdrawVenueRequest('e1', { uid: 'otro', contextRole: 'institutional' })).rejects.toBeInstanceOf(ForbiddenException);

    const wrong = setup({ ev: { status: 'APPROVED' } });
    await expect(wrong.service.withdrawVenueRequest('e1', ORG)).rejects.toBeInstanceOf(ConflictException);
    expect(wrong.writes('booking.updateMany')).toHaveLength(0);
  });
});

describe('aprobar un evento con espacio (RF-ESP-09-C1, RF-ESP-09-C2, RF-EVE-03-C4)', () => {
  it('espacio de otra institución: evento AWAITING_VENUE y solicitud PENDING en el tenant del espacio; sin event.approved', async () => {
    const { service, writes, emitted } = setup();
    await service.updateStatus({ uid: 'e1', status: 'APPROVED' as any, actorId: 'dir' });
    expect(writes('events.updateMany')[0].args).toMatchObject({ where: { uid: 'e1', status: 'PENDING' }, data: { status: 'AWAITING_VENUE' } });
    expect(writes('history.create')[0].args.data).toMatchObject({ to: 'AWAITING_VENUE', reason: 'review.awaiting_venue', byUserId: 'dir' });
    const c = writes('booking.create')[0];
    expect(c.tenant).toMatchObject({ institutionId: T_VENUE, bypass: false });
    expect(c.args.data).toMatchObject({
      institutionId: T_VENUE,
      venueId: 'v1',
      requesterId: 'org',
      eventId: 'e1',
      title: 'Expo',
      activityType: 'EXHIBITION',
      status: 'PENDING',
      contactName: 'Ana Ruiz',
      contactEmail: 'ana@x.co',
      contactPhone: '',
    });
    expect(writes('lock')).toHaveLength(0);
    expect(emitted.map((e) => e.name)).toEqual(['venue.booking_requested']);
    expect(emitted[0]).toMatchObject({ payload: { bookingId: 'nb1', actorId: 'org' }, inst: T_VENUE, afterCommit: true });
  });

  it('espacio propio: bloquea el espacio, y evento APPROVED + solicitud ACCEPTED sin pasar por AWAITING_VENUE', async () => {
    const { service, writes, emitted } = setup({ venueInstitution: T_EVENT, live: null });
    await service.updateStatus({ uid: 'e1', status: 'APPROVED' as any, actorId: 'dir' });
    expect(writes('lock')).toHaveLength(1);
    expect(writes('events.updateMany')[0].args.data.status).toBe('APPROVED');
    expect(writes('booking.create')[0].args.data).toMatchObject({ status: 'ACCEPTED', institutionId: T_EVENT });
    expect(writes('booking.create')[0].args.data.respondedAt).toBeInstanceOf(Date);
    expect(emitted.map((e) => e.name)).toEqual(['event.approved']);
  });

  it('espacio propio con la franja ocupada: 409 y el evento no se mueve', async () => {
    const { service, prisma, writes } = setup({ venueInstitution: T_EVENT, live: null });
    prisma.venueBlock.findFirst.mockResolvedValue({ uid: 'blk' });
    await expect(service.updateStatus({ uid: 'e1', status: 'APPROVED' as any, actorId: 'dir' })).rejects.toBeInstanceOf(ConflictException);
    expect(writes('events.updateMany')).toHaveLength(0);
    expect(writes('booking.create')).toHaveLength(0);
  });

  it('pedir AWAITING_VENUE directo a la ruta del director es 409', async () => {
    const { service, writes } = setup();
    await expect(service.updateStatus({ uid: 'e1', status: 'AWAITING_VENUE' as any, actorId: 'dir' })).rejects.toBeInstanceOf(ConflictException);
    expect(writes('events.updateMany')).toHaveLength(0);
  });

  it('el espacio ya no recibe solicitudes: 400 y nada se escribe', async () => {
    const { service, prisma, writes } = setup();
    let tenant: any;
    prisma.venue.findFirst.mockImplementation(() => {
      tenant = { ...tenantStorage.getStore() };
      return Promise.resolve(null);
    });
    await expect(service.updateStatus({ uid: 'e1', status: 'APPROVED' as any, actorId: 'dir' })).rejects.toBeInstanceOf(BadRequestException);
    expect(writes('events.updateMany')).toHaveLength(0);
    // El filtro de visibilidad va explícito: si alguien lo quita, se aprobaría contra un borrador.
    expect(prisma.venue.findFirst.mock.calls[0][0].where).toMatchObject({ isPublished: true, isBookable: true, isActive: true });
    expect(tenant.bypass).toBe(true);
  });
});

describe('espacio al guardar (plan E5 § 3.1)', () => {
  const NEW = {
    name: 'Expo',
    description: 'x',
    eventType: 'EXHIBITION' as const,
    locationKind: 'VENUE' as const,
    venueId: 'v1',
    createdById: 'org',
    institutionId: T_EVENT,
  };
  const when = () => {
    const startDate = at(20);
    return { startDate, endDate: new Date(+startDate + 2 * HOUR) };
  };

  it('un espacio que no recibe solicitudes es 400 y no se crea el evento', async () => {
    const { service, prisma } = setup();
    prisma.venue.findFirst.mockResolvedValue(null);
    await expect(service.createEventUseCase({ event: { ...NEW, ...when() }, groupIds: [] })).rejects.toThrow('El espacio no recibe solicitudes');
    expect(prisma.events.updateMany).not.toHaveBeenCalled();
  });

  it('una franja fuera del horario del espacio es 400', async () => {
    const { service, prisma } = setup();
    prisma.venue.findFirst.mockResolvedValue({
      uid: 'v1',
      institutionId: T_VENUE,
      institution: { timezone: 'America/Bogota' },
      schedule: [],
    });
    await expect(service.createEventUseCase({ event: { ...NEW, ...when() }, groupIds: [] })).rejects.toThrow('horario de atención');
  });

  it('sin hora de fin, un evento que no es borrador es 400', async () => {
    const { service } = setup();
    await expect(
      service.createEventUseCase({ event: { ...NEW, startDate: when().startDate }, groupIds: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
