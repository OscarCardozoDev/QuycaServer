/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- mocks de jest */
import { NotFoundException } from '@nestjs/common';
import { NotificationsService } from '../notifications.service';
import { NotificationRecipients } from '../notification-recipients';
import { NotificationBus, MAX_STREAMS_PER_USER } from '../notification-bus';
import { CATALOG, NOTIFICATION_TYPES } from '../notification-catalog';
import type { DomainEvent } from 'src/events/domain-events';

const INST = 'inst-a';
const config = { get: () => undefined };

function setup() {
  const prisma: any = {
    products: { findMany: jest.fn(), findUnique: jest.fn() },
    groups: { findUnique: jest.fn(), findMany: jest.fn() },
    usersGroups: { findMany: jest.fn() },
    userInstitution: { findMany: jest.fn() },
    users: { findUnique: jest.fn(), findMany: jest.fn() },
    classes: { findUnique: jest.fn() },
    events: { findUnique: jest.fn() },
    institution: { findUnique: jest.fn() },
    notification: {
      createManyAndReturn: jest.fn(async ({ data }) =>
        data.map((d: any, i: number) => ({ ...d, uid: `n${i}`, seq: BigInt(i + 1) })),
      ),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const recipients = new NotificationRecipients(prisma);
  const bus = new NotificationBus();
  const service = new NotificationsService(prisma, recipients, bus, config as any);
  return { prisma, bus, service };
}

const event = <K extends DomainEvent['name']>(
  name: K,
  payload: DomainEvent<K>['payload'],
): DomainEvent => ({ name, payload, institutionId: INST }) as DomainEvent;

/** Todos los candidatos siguen con membresía activa. */
const allActive = (prisma: any) =>
  prisma.userInstitution.findMany.mockImplementation(async ({ where }: any) =>
    (where.userId?.in ?? []).map((userId: string) => ({ userId })),
  );

describe('NotificationsService.notify', () => {
  it('aprobar en lote: una notificación por autor con cuántas obras suyas', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.products.findMany.mockResolvedValue([
      { uid: 'p1', name: 'Bodegón', authors: [{ userId: 'ana' }] },
      { uid: 'p2', name: 'Grafito', authors: [{ userId: 'ana' }, { userId: 'luis' }] },
      { uid: 'p3', name: 'Óleo', authors: [{ userId: 'ana' }] },
    ]);

    const rows = await service.notify(
      event('product.approved', { productIds: ['p1', 'p2', 'p3'], actorId: 'doc' }),
    );

    expect(rows).toHaveLength(2);
    const ana = rows.find((r) => r.userId === 'ana')!;
    expect(ana.data).toMatchObject({ count: 3 });
    expect(ana.entityId).toBeNull();
    const luis = rows.find((r) => r.userId === 'luis')!;
    expect(luis.data).toMatchObject({ count: 1, productName: 'Grafito' });
    expect(luis.entityId).toBe('p2');
  });

  it('nunca notifica al actor ni repite persona', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.products.findMany.mockResolvedValue([
      { uid: 'p1', name: 'Obra', authors: [{ userId: 'doc' }, { userId: 'ana' }] },
    ]);

    const rows = await service.notify(
      event('product.rejected', { productIds: ['p1'], actorId: 'doc', feedback: 'Falta firma' }),
    );
    expect(rows.map((r) => r.userId)).toEqual(['ana']);
    expect(rows[0].data).toMatchObject({ feedback: 'Falta firma' });
  });

  it('descarta membresías inactivas y filtra por la institución del evento', async () => {
    const { prisma, service } = setup();
    prisma.products.findMany.mockResolvedValue([
      { uid: 'p1', name: 'Obra', authors: [{ userId: 'ana' }, { userId: 'ida' }] },
    ]);
    prisma.userInstitution.findMany.mockResolvedValue([{ userId: 'ana' }]);

    const rows = await service.notify(event('product.approved', { productIds: ['p1'], actorId: 'doc' }));

    expect(rows.map((r) => r.userId)).toEqual(['ana']);
    expect(prisma.userInstitution.findMany.mock.calls[0][0].where).toMatchObject({
      institutionId: INST,
      isActive: true,
      user: { isActive: true },
    });
  });

  it('el rechazo queda PENDING de correo a los 10 min; la aprobación no manda correo', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.products.findMany.mockResolvedValue([{ uid: 'p1', name: 'Obra', authors: [{ userId: 'ana' }] }]);

    await service.notify(event('product.rejected', { productIds: ['p1'], actorId: 'doc' }));
    await service.notify(event('product.approved', { productIds: ['p1'], actorId: 'doc' }));

    const [rejected] = prisma.notification.createManyAndReturn.mock.calls[0][0].data;
    const [approved] = prisma.notification.createManyAndReturn.mock.calls[1][0].data;
    expect(rejected.emailStatus).toBe('PENDING');
    const delay = rejected.emailNotBefore.getTime() - Date.now();
    expect(delay).toBeGreaterThan(9 * 60_000);
    expect(approved.emailStatus).toBeUndefined();
  });

  it('una obra de otra institución no tiene destinatarios (Products es scoped)', async () => {
    const { prisma, service } = setup();
    // La extensión de tenant hace que la obra de B no exista desde A.
    prisma.products.findUnique.mockResolvedValue(null);

    const rows = await service.notify(event('product.submitted', { productId: 'pB', actorId: 'est' }));
    expect(rows).toEqual([]);
    expect(prisma.notification.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('obra enviada en un grupo sin docente: la recibe quien revisa toda la cola', async () => {
    const { prisma, service } = setup();
    prisma.products.findUnique.mockResolvedValue({ uid: 'p1', name: 'Obra', groupId: 'g1', group: { name: 'G' } });
    prisma.groups.findUnique.mockResolvedValue({ profesorId: null });
    prisma.users.findUnique.mockResolvedValue({ name: 'Ana', lastName: 'Ruiz' });
    prisma.userInstitution.findMany
      .mockResolvedValueOnce([{ userId: 'curador' }])
      .mockResolvedValueOnce([{ userId: 'curador' }]);

    const rows = await service.notify(event('product.submitted', { productId: 'p1', actorId: 'ana' }));

    expect(rows.map((r) => r.userId)).toEqual(['curador']);
    expect(prisma.userInstitution.findMany.mock.calls[0][0].where).toMatchObject({
      institutionId: INST,
      contextRole: { in: ['quyca_curator'] },
    });
  });

  it('cancelar un rango sin clases canceladas no notifica', async () => {
    const { service, prisma } = setup();
    const rows = await service.notify(
      event('class.cancelled_range', { groupId: 'g1', from: '2026-12-01', to: '2026-12-05', count: 0, reason: 'x', actorId: 'doc' }),
    );
    expect(rows).toEqual([]);
    expect(prisma.notification.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('una falla nunca se propaga a la acción de dominio', async () => {
    const { prisma, service } = setup();
    prisma.products.findMany.mockRejectedValue(new Error('db caída'));
    jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

    await expect(
      service.notify(event('product.approved', { productIds: ['p1'], actorId: 'doc' })),
    ).resolves.toEqual([]);
  });

  it('publica en el bus lo que creó', async () => {
    const { prisma, service, bus } = setup();
    allActive(prisma);
    prisma.products.findMany.mockResolvedValue([{ uid: 'p1', name: 'Obra', authors: [{ userId: 'ana' }] }]);
    const seen: string[] = [];
    bus.stream('ana').subscribe((n) => seen.push(n.type));

    await service.notify(event('product.approved', { productIds: ['p1'], actorId: 'doc' }));
    expect(seen).toEqual(['product.approved']);
  });
});

describe('NotificationsService.notify — P2', () => {
  it('la membresía desactivada le llega aunque ya no sea miembro activo, con correo', async () => {
    const { prisma, service } = setup();
    prisma.institution.findUnique.mockResolvedValue({ name: 'USTA' });
    prisma.users.findMany.mockResolvedValue([{ uid: 'ana' }]);

    const rows = await service.notify(event('membership.deactivated', { userId: 'ana' }));

    expect(rows.map((r) => r.userId)).toEqual(['ana']);
    expect(prisma.userInstitution.findMany).not.toHaveBeenCalled();
    const [row] = prisma.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(row.emailStatus).toBe('PENDING');
    expect(row.actorId).toBeNull();
    expect(row.emailNotBefore.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('cambio de docente: correo solo al nuevo', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.groups.findUnique.mockResolvedValue({ name: 'Guitarra II' });
    prisma.users.findUnique.mockResolvedValue({ name: 'Luis', lastName: 'Paz' });
    prisma.groups.findMany.mockResolvedValue([{ uid: 'g1' }]);
    prisma.usersGroups.findMany.mockResolvedValue([{ userId: 'nuevo' }, { userId: 'est' }]);

    await service.notify(
      event('group.teacher_changed', { groupId: 'g1', newProfesorId: 'nuevo', oldProfesorId: 'viejo', actorId: 'dir' }),
    );

    const data = prisma.notification.createManyAndReturn.mock.calls[0][0].data;
    const byUser = Object.fromEntries(data.map((d: any) => [d.userId, d.emailStatus]));
    expect(byUser).toEqual({ nuevo: 'PENDING', viejo: undefined, est: undefined });
  });

  it('quitar del grupo avisa a quienes salieron, aunque la fila puente ya no exista', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.groups.findUnique.mockResolvedValue({ name: 'Pintura' });

    const rows = await service.notify(
      event('group.member_removed', { userIds: ['ana', 'luis'], groupId: 'g1', actorId: 'doc' }),
    );
    expect(rows.map((r) => r.userId).sort()).toEqual(['ana', 'luis']);
    expect(prisma.usersGroups.findMany).not.toHaveBeenCalled();
  });

  it('evento editado sin cambio de fecha: aviso sin correo', async () => {
    const { prisma, service } = setup();
    allActive(prisma);
    prisma.events.findUnique
      .mockResolvedValueOnce({ uid: 'e1', name: 'Muestra', startDate: new Date() })
      .mockResolvedValueOnce({ createdById: 'creador', groups: [] });
    prisma.groups.findMany.mockResolvedValue([]);

    await service.notify(event('event.updated', { eventId: 'e1', actorId: 'dir', dateChanged: false }));
    const [row] = prisma.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(row.userId).toBe('creador');
    expect(row.emailStatus).toBeUndefined();
  });
});

describe('NotificationsService — bandeja', () => {
  it('marcar leída una notificación ajena responde 404, no 403', async () => {
    const { prisma, service } = setup();
    prisma.notification.updateMany.mockResolvedValue({ count: 0 });
    prisma.notification.findFirst.mockResolvedValue(null);

    await expect(service.markRead('yo', 'ajena')).rejects.toThrow(NotFoundException);
    expect(prisma.notification.updateMany.mock.calls[0][0].where).toMatchObject({ userId: 'yo' });
  });

  it('marcar leída deja 14 días de vida', async () => {
    const { prisma, service } = setup();
    prisma.notification.updateMany.mockResolvedValue({ count: 1 });

    await service.markRead('yo', 'n1');
    const { expiresAt, readAt } = prisma.notification.updateMany.mock.calls[0][0].data;
    expect(expiresAt.getTime() - readAt.getTime()).toBe(14 * 86_400_000);
  });

  it('la lista siempre filtra por el dueño, con o sin institución', async () => {
    const { prisma, service } = setup();
    prisma.notification.findMany.mockResolvedValue([]);

    await service.list({ userId: 'yo', limit: 20 });
    await service.list({ userId: 'yo', institutionId: INST, unread: true, cursor: '42', limit: 20 });

    expect(prisma.notification.findMany.mock.calls[0][0].where).toEqual({ userId: 'yo' });
    expect(prisma.notification.findMany.mock.calls[1][0].where).toEqual({
      userId: 'yo',
      institutionId: INST,
      readAt: null,
      seq: { lt: 42n },
    });
  });
});

describe('NotificationBus', () => {
  it(`el stream ${MAX_STREAMS_PER_USER + 1} de una persona cierra el más viejo`, () => {
    const bus = new NotificationBus();
    const closed: number[] = [];
    for (let i = 0; i <= MAX_STREAMS_PER_USER; i++) {
      bus.stream('ana').subscribe({ complete: () => closed.push(i) });
    }
    expect(closed).toEqual([0]);
    expect(bus.openStreams()).toBe(MAX_STREAMS_PER_USER);
  });

  it('no reparte a otra persona', () => {
    const bus = new NotificationBus();
    const got: string[] = [];
    bus.stream('luis').subscribe((n) => got.push(n.userId));
    bus.publish([{ userId: 'ana' } as any]);
    expect(got).toEqual([]);
  });
});

describe('catálogo', () => {
  it('todo tipo que manda correo tiene plantilla', () => {
    const sinPlantilla = NOTIFICATION_TYPES.filter(
      (t) => CATALOG[t].email !== 'never' && !CATALOG[t].mail,
    );
    expect(sinPlantilla).toEqual([]);
  });
});
