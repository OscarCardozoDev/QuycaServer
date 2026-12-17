/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- mocks de jest */
import { EventEmitter } from 'node:events';
import { firstValueFrom, isObservable, toArray, take } from 'rxjs';
import { NotificationsController } from '../notifications.controller';
import { NotificationBus } from '../notification-bus';
import { NotificationCounters } from '../notification-counters';
import { NotificationRecipients } from '../notification-recipients';
import type { DomainEvent } from 'src/events/domain-events';

const user = { uid: 'ana', exp: Math.floor(Date.now() / 1000) + 900 } as any;
const count = { total: 3, unseen: 1, byInstitution: { i1: 3 } };

function setup(sinceImpl: () => Promise<unknown[]>) {
  const bus = new NotificationBus();
  const service: any = {
    since: jest.fn(sinceImpl),
    unreadCount: jest.fn(async () => count),
  };
  const controller = new NotificationsController(service, bus);
  return { bus, service, controller };
}

describe('stream SSE', () => {
  it('el navegador cierra mientras se lee la base: no queda suscripción viva', async () => {
    const req = new EventEmitter();
    let release!: () => void;
    const { bus, controller } = setup(
      () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    );

    const pending = controller.stream(user, req as any, {}, '7');
    expect(bus.openStreams()).toBe(1);
    req.emit('close');
    release();
    const out = await pending;

    expect(bus.openStreams()).toBe(0);
    const events = await firstValueFrom(out.pipe(toArray()));
    expect(events).toEqual([]);
  });

  it('el sync trae totales, sin ver y por institución, con el seen pedido', async () => {
    const req = new EventEmitter();
    const { service, controller } = setup(async () => []);

    const out = await controller.stream(
      user,
      req as any,
      { seen: '12' },
      undefined,
    );
    expect(service.unreadCount).toHaveBeenCalledWith('ana', '12');
    const [sync] = await firstValueFrom(out.pipe(take(1), toArray()));
    expect(sync).toEqual({
      type: 'sync',
      data: { unread: 3, unseen: 1, byInstitution: { i1: 3 }, reload: false },
    });
    req.emit('close');
  });

  it('los avisos salen con su tipo y sin id', async () => {
    const req = new EventEmitter();
    const { bus, controller } = setup(async () => []);
    const out = await controller.stream(user, req as any, {}, undefined);
    expect(isObservable(out)).toBe(true);
    const got: any[] = [];
    const sub = out.subscribe((m) => got.push(m));
    bus.signal(['ana'], { type: 'read', data: { uids: ['n1'] } });
    bus.signal(['luis'], { type: 'read', data: { uids: ['n2'] } });
    sub.unsubscribe();
    expect(got.filter((m) => m.type !== 'sync')).toEqual([
      { type: 'read', data: { uids: ['n1'] } },
    ]);
  });
});

describe('avisos de contadores', () => {
  const INST = 'inst-a';
  function counters() {
    const prisma: any = {
      products: { findMany: jest.fn() },
      userInstitution: { findMany: jest.fn() },
      venueBooking: { findUnique: jest.fn() },
    };
    const r = new NotificationRecipients(prisma);
    return { prisma, c: new NotificationCounters(prisma, r) };
  }
  const ev = (
    name: DomainEvent['name'],
    payload: object,
    institutionId: string | null = INST,
  ) => ({ name, payload, institutionId }) as DomainEvent;

  it('una obra del grupo de A no le llega como aviso a B', async () => {
    const { prisma, c } = counters();
    prisma.products.findMany.mockResolvedValue([
      { group: { profesorId: 'docente-a' } },
    ]);
    // Quien tiene products.review.all: el Curador.
    prisma.userInstitution.findMany.mockResolvedValue([{ userId: 'curador' }]);

    const out = await c.audience(
      ev('product.submitted', { productId: 'p1', actorId: 'est' }),
      [],
    );

    const users = out.flatMap((a) => a.userIds);
    expect(users).toEqual(expect.arrayContaining(['docente-a', 'curador']));
    expect(users).not.toContain('docente-b');
    expect(out[0]).toMatchObject({ institutionId: INST, keys: ['review-art'] });
    const where = prisma.userInstitution.findMany.mock.calls[0][0].where;
    expect(where.contextRole.in).toEqual(['quyca_curator']);
  });

  it('un tipo que no mueve contadores no avisa', async () => {
    const { prisma, c } = counters();
    const out = await c.audience(
      ev('class.cancelled', { classId: 'c1', actorId: 'd', reason: 'x' }),
      [],
    );
    expect(out).toEqual([]);
    expect(prisma.userInstitution.findMany).not.toHaveBeenCalled();
  });

  it('la solicitud de espacio avisa en la institución del espacio', async () => {
    const { prisma, c } = counters();
    prisma.venueBooking.findUnique.mockResolvedValue({
      venue: { institutionId: 'inst-cafe' },
    });
    prisma.userInstitution.findMany.mockResolvedValue([{ userId: 'gerente' }]);
    const out = await c.audience(
      ev('venue.booking_requested', { bookingId: 'b1', actorId: 'x' }, null),
      [],
    );
    expect(out).toEqual([
      {
        institutionId: 'inst-cafe',
        keys: ['venue-requests'],
        userIds: ['gerente'],
      },
    ]);
  });

  it('las invitaciones avisan en cualquier institución, solo a quien responde invitaciones', async () => {
    const { prisma, c } = counters();
    prisma.userInstitution.findMany.mockResolvedValue([{ userId: 'docente' }]);
    const out = await c.audience(
      ev('event.group_invited', {
        eventId: 'e1',
        groupId: 'g1',
        actorId: 'dir',
      }),
      [{ userIds: ['docente'], data: {} }],
    );
    expect(out).toEqual([
      { institutionId: null, keys: ['invitations'], userIds: ['docente'] },
    ]);
    const where = prisma.userInstitution.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(['docente', 'dir']);
  });
});
