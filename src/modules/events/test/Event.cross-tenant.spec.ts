/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- mocks de jest */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { EventService } from '../Event.service';
import { tenantStorage } from 'src/tenant/tenant-context';
import { domainEvents } from 'src/events/domain-events';

/**
 * E3 P3: ciclo del evento e invitaciones entre instituciones. La extensión de tenant
 * no existe en estos mocks: lo que se prueba es QUÉ tenant presta cada escritura
 * (`tenantStorage` en el momento de la llamada) y qué lectura va sin filtro.
 */

type Store = { institutionId: string | null; bypass: boolean } | undefined;

const DOC = { uid: 'doc', contextRole: 'institutional' };
const OTRO = { uid: 'otro', contextRole: 'institutional' };

const event = (over: object = {}) => ({
  uid: 'e1',
  name: 'Expo',
  description: 'Obras del semestre',
  eventType: 'EXHIBITION',
  status: 'PENDING',
  startDate: new Date('2027-03-01T23:00:00Z'),
  locationKind: 'EXTERNAL',
  venueId: null,
  placeName: 'Parque',
  address: 'Calle 20',
  streamingUrl: null,
  isActive: true,
  createdById: 'doc',
  institutionId: 'inst-a',
  ...over,
});

const invitation = (over: object = {}) => ({
  uid: 'inv1',
  eventId: 'e1',
  groupId: 'g-b',
  status: 'PENDING',
  institutionId: 'inst-b',
  remindedAt: null,
  group: { profesorId: 'doc-b' },
  ...over,
});

function setup() {
  const stores: Record<string, Store[]> = {};
  /** Un mock que anota el tenant con el que se lo llamó. */
  const spy = (name: string, value: unknown = undefined) =>
    jest.fn().mockImplementation(() => {
      (stores[name] ??= []).push(tenantStorage.getStore());
      return Promise.resolve(value);
    });

  const prisma: any = {
    events: {
      findFirst: spy('events.findFirst', event()),
      findMany: spy('events.findMany', []),
      create: spy('events.create', { uid: 'new-event' }),
      update: spy('events.update', {}),
      updateMany: spy('events.updateMany', { count: 1 }),
      findUniqueOrThrow: spy('events.findUniqueOrThrow', { uid: 'e1' }),
    },
    eventStatusChange: { create: spy('eventStatusChange.create') },
    groups: {
      findMany: spy('groups.findMany', []),
      findFirst: spy('groups.findFirst', null),
      count: spy('groups.count', 0),
    },
    groupEvent: {
      findFirst: spy('groupEvent.findFirst', null),
      findMany: spy('groupEvent.findMany', []),
      createMany: spy('groupEvent.createMany'),
      deleteMany: spy('groupEvent.deleteMany'),
    },
    eventProduct: {
      findMany: spy('eventProduct.findMany', []),
      createMany: spy('eventProduct.createMany'),
      deleteMany: spy('eventProduct.deleteMany'),
    },
    eventPhoto: { create: spy('eventPhoto.create') },
    products: { findMany: spy('products.findMany', []) },
    institution: {
      findUniqueOrThrow: spy('institution.findUniqueOrThrow', { timezone: 'America/Bogota' }),
    },
    eventInvitation: {
      create: spy('eventInvitation.create', { uid: 'inv-new' }),
      findFirst: spy('eventInvitation.findFirst', null),
      findMany: spy('eventInvitation.findMany', []),
      findUnique: spy('eventInvitation.findUnique', invitation()),
      findUniqueOrThrow: spy('eventInvitation.findUniqueOrThrow', { uid: 'inv1' }),
      updateMany: spy('eventInvitation.updateMany', { count: 1 }),
      deleteMany: spy('eventInvitation.deleteMany', { count: 1 }),
    },
    $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(prisma)),
  };
  const photos = {
    createPhotoUseCase: jest.fn().mockResolvedValue({ uid: 'photo-1' }),
    deletePhotoUseCase: jest.fn().mockResolvedValue(undefined),
  };
  const emitted: { name: string; payload: any; institutionId: unknown; store: Store }[] = [];
  jest.spyOn(domainEvents, 'emit').mockImplementation(((name: string, payload: any, inst?: unknown) => {
    emitted.push({ name, payload, institutionId: inst, store: tenantStorage.getStore() });
  }) as any);
  const service = new EventService(prisma, photos as any);
  return { service, prisma, photos, stores, emitted };
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const NEW_EVENT = {
  name: 'Expo',
  description: 'Obras del semestre',
  eventType: 'EXHIBITION' as const,
  startDate: new Date('2027-03-01T23:00:00Z'),
  locationKind: 'EXTERNAL' as const,
  placeName: 'Parque',
  address: 'Calle 20',
  createdById: 'doc',
  institutionId: 'inst-a',
};

describe('createEventUseCase', () => {
  it('un grupo propio entra directo y uno de otra institución, por invitación en SU tenant', async () => {
    const { service, prisma, stores, emitted } = setup();
    prisma.groups.findMany
      .mockImplementationOnce(() => {
        (stores['own'] ??= []).push(tenantStorage.getStore());
        return Promise.resolve([{ uid: 'g-own' }]);
      })
      .mockImplementationOnce(() => {
        (stores['others'] ??= []).push(tenantStorage.getStore());
        return Promise.resolve([{ uid: 'g-b', institutionId: 'inst-b' }]);
      });

    await expect(
      service.createEventUseCase({ event: NEW_EVENT, groupIds: ['g-own', 'g-b'] }),
    ).resolves.toEqual({ uid: 'new-event' });

    // Propio: con la extensión y por profesorId. Ajeno: sin filtro de tenant, con la marca.
    const [own, others] = prisma.groups.findMany.mock.calls.map((c: any) => c[0].where);
    expect(own).toEqual({ uid: { in: ['g-own', 'g-b'] }, isActive: true, profesorId: 'doc' });
    expect(others).toEqual({
      uid: { in: ['g-b'] },
      isActive: true,
      OR: [{ institutionId: 'inst-a' }, { acceptsExternalInvites: true }],
    });
    expect(stores['own'][0]?.bypass).toBeFalsy();
    expect(stores['others'][0]?.bypass).toBe(true);

    expect(prisma.groupEvent.createMany.mock.calls[0][0].data).toEqual([
      { groupId: 'g-own', eventId: 'new-event' },
    ]);
    // La invitación: la del grupo, escrita con el tenant del grupo, dentro de la misma transacción.
    expect(prisma.eventInvitation.create.mock.calls).toEqual([
      [{ data: { eventId: 'new-event', groupId: 'g-b', institutionId: 'inst-b' } }],
    ]);
    expect(stores['eventInvitation.create'][0]).toEqual({ institutionId: 'inst-b', bypass: false });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(prisma.events.create.mock.calls[0][0].data.status).toBe('PENDING');
    expect(prisma.eventStatusChange.create.mock.calls[0][0].data).toMatchObject({
      from: null,
      to: 'PENDING',
      reason: 'created',
    });
    // Avisos: propuesto, grupo directo unido, y la invitación emitida en el tenant del grupo.
    expect(emitted.map((e) => e.name)).toEqual([
      'event.proposed',
      'event.group_joined',
      'event.group_invited',
    ]);
    expect(emitted[1].payload.groupIds).toEqual(['g-own']);
    expect(emitted[2].store).toEqual({ institutionId: 'inst-b', bypass: false });
  });

  it('un borrador con un grupo invitado crea la invitación pero no emite group_invited', async () => {
    const { service, prisma, emitted } = setup();
    prisma.groups.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ uid: 'g-b', institutionId: 'inst-b' }]);

    await service.createEventUseCase({
      event: { name: 'Borrador', eventType: 'WORKSHOP' as const, createdById: 'doc', institutionId: 'inst-a' },
      draft: true,
      groupIds: ['g-b'],
    });

    expect(prisma.eventInvitation.create).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([]);
  });

  it('RF-EVE-13-C1: un grupo inexistente es 400 y no se crea evento, grupo, invitación ni portada', async () => {
    const { service, prisma, photos } = setup();
    prisma.groups.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]); // el ajeno no aparece (no existe o no acepta)

    await expect(
      service.createEventUseCase({
        event: NEW_EVENT,
        groupIds: ['g-nope'],
        coverPhoto: { base64: 'x', name: 'p.jpg', folder: 'events' },
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.events.create).not.toHaveBeenCalled();
    expect(prisma.eventInvitation.create).not.toHaveBeenCalled();
    expect(photos.createPhotoUseCase).not.toHaveBeenCalled();
  });

  it('más de 20 grupos es 400 antes de leer nada', async () => {
    const { service, prisma } = setup();
    const ids = Array.from({ length: 21 }, (_, i) => `g${i}`);

    await expect(service.createEventUseCase({ event: NEW_EVENT, groupIds: ids })).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.groups.findMany).not.toHaveBeenCalled();
  });

  it('las obras solo pueden ser de los grupos directos', async () => {
    const { service, prisma } = setup();
    prisma.groups.findMany
      .mockResolvedValueOnce([{ uid: 'g-own' }])
      .mockResolvedValueOnce([{ uid: 'g-b', institutionId: 'inst-b' }]);
    prisma.products.findMany.mockResolvedValue([]); // p-b es de g-b: no está en los directos

    await expect(
      service.createEventUseCase({ event: NEW_EVENT, groupIds: ['g-own', 'g-b'], productIds: ['p-b'] }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.products.findMany.mock.calls[0][0].where.groupId).toEqual({ in: ['g-own'] });
    expect(prisma.events.create).not.toHaveBeenCalled();
  });

  it('un borrador sin fecha ni descripción nace DRAFT, sin aviso de revisión', async () => {
    const { service, prisma, emitted } = setup();

    await service.createEventUseCase({
      event: { name: 'Borrador', eventType: 'WORKSHOP' as const, createdById: 'doc', institutionId: 'inst-a' },
      draft: true,
      groupIds: [],
    });

    expect(prisma.events.create.mock.calls[0][0].data).toMatchObject({ status: 'DRAFT' });
    expect(prisma.events.create.mock.calls[0][0].data.startDate).toBeUndefined();
    expect(prisma.eventStatusChange.create.mock.calls[0][0].data).toMatchObject({
      from: null,
      to: 'DRAFT',
      reason: 'created',
    });
    expect(emitted).toEqual([]);
  });

  it('si la transacción falla, la portada subida antes se borra y el error sigue', async () => {
    const { service, prisma, photos } = setup();
    prisma.$transaction.mockRejectedValue(new Error('db down'));

    await expect(
      service.createEventUseCase({
        event: NEW_EVENT,
        groupIds: [],
        coverPhoto: { base64: 'x', name: 'p.jpg', folder: 'events' },
      }),
    ).rejects.toThrow('db down');
    expect(photos.deletePhotoUseCase).toHaveBeenCalledWith('photo-1');
  });
});

describe('submitDraft', () => {
  it('un borrador incompleto es 400 con la lista de lo que falta y no cambia el estado', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(
      event({ status: 'DRAFT', startDate: null, description: null, placeName: null, address: null }),
    );

    const error = await service.submitDraft('e1', DOC).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      missing: ['startDate', 'description', 'placeName', 'address'],
    });
    expect(prisma.events.updateMany).not.toHaveBeenCalled();
  });

  it('completo: DRAFT -> PENDING condicionado al estado, con historial "submitted" y aviso', async () => {
    const { service, prisma, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));

    await expect(service.submitDraft('e1', DOC)).resolves.toEqual({ uid: 'e1', status: 'PENDING' });

    expect(prisma.events.updateMany).toHaveBeenCalledWith({
      where: { uid: 'e1', status: 'DRAFT' },
      data: { status: 'PENDING', feedback: null },
    });
    expect(prisma.eventStatusChange.create).toHaveBeenCalledWith({
      data: {
        eventId: 'e1',
        institutionId: 'inst-a',
        from: 'DRAFT',
        to: 'PENDING',
        byUserId: 'doc',
        reason: 'submitted',
      },
    });
    expect(emitted.map((e) => e.name)).toContain('event.proposed');
  });

  it('quien puede revisar: su envío se aprueba por el mismo camino de la revisión, sin event.proposed', async () => {
    const { service, prisma, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    const approve = jest
      .spyOn(service, 'updateStatus')
      .mockResolvedValue({ status: 'AWAITING_VENUE' } as never);

    await expect(
      service.submitDraft('e1', { uid: 'doc', contextRole: 'director' }),
    ).resolves.toEqual({ uid: 'e1', status: 'AWAITING_VENUE' });

    expect(approve).toHaveBeenCalledWith({ uid: 'e1', status: 'APPROVED', actorId: 'doc' });
    expect(emitted.map((e) => e.name)).not.toContain('event.proposed');
  });

  it('enviar un borrador emite group_invited por cada invitación PENDING, en el tenant de cada una', async () => {
    const { service, prisma, stores, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    prisma.eventInvitation.findMany.mockImplementation(() => {
      (stores['pend'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve([{ groupId: 'g-b', institutionId: 'inst-b' }]);
    });

    await service.submitDraft('e1', DOC);

    // La primera lectura es la de directGroupIds; la segunda, la de los avisos.
    expect(stores['pend'][1]?.bypass).toBe(true);
    expect(prisma.eventInvitation.findMany.mock.calls[1][0].where).toEqual({
      eventId: 'e1',
      status: 'PENDING',
    });
    const invited = emitted.filter((e) => e.name === 'event.group_invited');
    expect(invited.map((e) => e.payload)).toEqual([{ eventId: 'e1', groupId: 'g-b', actorId: 'doc' }]);
    expect(invited[0].store).toEqual({ institutionId: 'inst-b', bypass: false });
  });

  it('otro estado es 409, otro usuario 403, y si cambió mientras tanto (count 0) 409 sin historial', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'PENDING' }));
    await expect(service.submitDraft('e1', DOC)).rejects.toThrow(ConflictException);

    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    await expect(service.submitDraft('e1', OTRO)).rejects.toThrow(ForbiddenException);

    prisma.events.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.submitDraft('e1', DOC)).rejects.toThrow(ConflictException);
    expect(prisma.eventStatusChange.create).not.toHaveBeenCalled();
  });

  it('un borrador incompleto que se edita sigue DRAFT: el editor no lo manda a revisión', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT', startDate: null }));

    await service.updateEventUseCase(
      { eventId: 'e1', data: { startDate: new Date('2027-05-01T18:00:00Z') } },
      DOC,
    );

    expect(prisma.events.update).toHaveBeenCalledTimes(1);
    expect(prisma.events.updateMany).not.toHaveBeenCalled();
    expect(prisma.eventStatusChange.create).not.toHaveBeenCalled();
  });
});

describe('cancelByOrganizer', () => {
  it('el creador cancela un APPROVED: CANCELLED con historial organizer.cancelled y el motivo', async () => {
    const { service, prisma, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'APPROVED' }));

    await expect(service.cancelByOrganizer('e1', 'Se cruzó', DOC)).resolves.toEqual({
      uid: 'e1',
      status: 'CANCELLED',
    });

    expect(prisma.events.updateMany).toHaveBeenCalledWith({
      where: { uid: 'e1', status: 'APPROVED' },
      data: { status: 'CANCELLED' },
    });
    expect(prisma.eventStatusChange.create.mock.calls[0][0].data).toMatchObject({
      from: 'APPROVED',
      to: 'CANCELLED',
      byUserId: 'doc',
      reason: 'organizer.cancelled',
      note: 'Se cruzó',
    });
    expect(emitted[0]).toMatchObject({ name: 'event.cancelled', payload: { feedback: 'Se cruzó' } });
  });

  it('otro usuario es 403; desde CANCELLED, COMPLETED, REJECTED o DRAFT es 409; y nada se escribe', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'APPROVED' }));
    await expect(service.cancelByOrganizer('e1', 'x', OTRO)).rejects.toThrow(ForbiddenException);

    for (const status of ['CANCELLED', 'COMPLETED', 'REJECTED', 'DRAFT']) {
      prisma.events.findFirst.mockResolvedValue(event({ status }));
      await expect(service.cancelByOrganizer('e1', 'x', DOC)).rejects.toThrow(ConflictException);
    }
    expect(prisma.events.updateMany).not.toHaveBeenCalled();
    expect(prisma.eventStatusChange.create).not.toHaveBeenCalled();
  });

  it('si el estado cambió mientras tanto (count 0) es 409 sin historial', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'PENDING' }));
    prisma.events.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancelByOrganizer('e1', 'x', DOC)).rejects.toThrow(ConflictException);
    expect(prisma.eventStatusChange.create).not.toHaveBeenCalled();
  });
});

describe('duplicate y remove', () => {
  it('duplicar copia nombre, tipo, descripción y SOLO los grupos directos, a un borrador', async () => {
    const { service, prisma } = setup();
    prisma.groupEvent.findMany.mockResolvedValue([{ groupId: 'g-own' }, { groupId: 'g-b' }]);
    prisma.eventInvitation.findMany.mockResolvedValue([{ groupId: 'g-b' }]); // g-b aceptó una invitación

    await expect(service.duplicate('e1', DOC)).resolves.toEqual({ uid: 'new-event' });

    expect(prisma.events.create.mock.calls[0][0].data).toEqual({
      name: 'Expo (copia)',
      description: 'Obras del semestre',
      eventType: 'EXHIBITION',
      status: 'DRAFT',
      createdById: 'doc',
      institutionId: 'inst-a',
    });
    expect(prisma.groupEvent.createMany.mock.calls[0][0].data).toEqual([
      { groupId: 'g-own', eventId: 'new-event' },
    ]);
    expect(prisma.eventStatusChange.create.mock.calls[0][0].data).toMatchObject({
      from: null,
      to: 'DRAFT',
      reason: 'duplicated',
    });
    // La lectura de las invitaciones del original es la operación 5: sin filtro, por eventId.
    expect(prisma.eventInvitation.findMany.mock.calls[0][0].where).toEqual({ eventId: 'e1' });
  });

  it('un nombre que ya llena los 100 caracteres no recibe el sufijo; otro usuario no duplica', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ name: 'x'.repeat(95) }));
    await service.duplicate('e1', DOC);
    expect(prisma.events.create.mock.calls[0][0].data.name).toBe('x'.repeat(95));

    await expect(service.duplicate('e1', OTRO)).rejects.toThrow(ForbiddenException);
  });

  it('eliminar: un PENDING es 409; un DRAFT o REJECTED se desactiva; otro usuario 403', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'PENDING' }));
    await expect(service.remove('e1', DOC)).rejects.toThrow(ConflictException);
    expect(prisma.events.updateMany).not.toHaveBeenCalled();

    for (const status of ['DRAFT', 'REJECTED']) {
      prisma.events.findFirst.mockResolvedValue(event({ status }));
      await expect(service.remove('e1', DOC)).resolves.toEqual({ deleted: true });
      expect(prisma.events.updateMany).toHaveBeenLastCalledWith({
        where: { uid: 'e1', status },
        data: { isActive: false },
      });
    }
    await expect(service.remove('e1', OTRO)).rejects.toThrow(ForbiddenException);
  });
});

describe('getAll sin borradores', () => {
  it('excluye DRAFT, y pedir status=DRAFT tampoco lo devuelve', async () => {
    const { service, prisma } = setup();

    await service.getAll({});
    expect(prisma.events.findMany.mock.calls[0][0].where.AND).toEqual([{ status: { not: 'DRAFT' } }]);

    await service.getAll({ status: 'DRAFT' as any });
    // `NOT DRAFT AND = DRAFT` no devuelve nada: el borrador no se filtra por el parámetro.
    expect(prisma.events.findMany.mock.calls[1][0].where.AND).toEqual([
      { status: { not: 'DRAFT' } },
      { status: 'DRAFT' },
    ]);
  });
});

describe('searchGroups', () => {
  const row = {
    uid: 'g-b',
    name: 'Dibujo',
    groupCategory: { uid: 'c', name: 'Artes visuales', slug: 'visual' },
    institution: { name: 'Galería B', slug: 'b', city: 'Tunja' },
    _count: { products: 3 },
  };

  it('others: sin filtro de tenant, solo con la marca, sin la institución activa y por ciudad sin distinguir mayúsculas', async () => {
    const { service, prisma, stores } = setup();
    prisma.groups.findMany.mockImplementation(() => {
      (stores['search'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve([row]);
    });
    prisma.groups.count.mockResolvedValue(1);

    const result = await service.searchGroups({
      scope: 'others',
      q: 'dib',
      city: ' tunja ',
      activeInstitutionId: 'inst-a',
    });

    const where = prisma.groups.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      isActive: true,
      name: { contains: 'dib', mode: 'insensitive' },
      acceptsExternalInvites: true,
      institutionId: { not: 'inst-a' },
      institution: { city: { equals: 'tunja', mode: 'insensitive' } },
    });
    expect(stores['search'][0]?.bypass).toBe(true);
    expect(result).toEqual({
      items: [
        {
          uid: 'g-b',
          name: 'Dibujo',
          category: row.groupCategory,
          institution: row.institution,
          approvedProducts: 3,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    // Nada del docente.
    expect(JSON.stringify(prisma.groups.findMany.mock.calls[0][0].select)).not.toMatch(/profesor/);
  });

  it('others con institutionId pedido lo combina con "no la activa"', async () => {
    const { service, prisma } = setup();

    await service.searchGroups({ scope: 'others', institutionId: 'inst-b', activeInstitutionId: 'inst-a' });

    expect(prisma.groups.findMany.mock.calls[0][0].where.institutionId).toEqual({
      not: 'inst-a',
      equals: 'inst-b',
    });
  });

  it('own: con la extensión (sin bypass), sin marca ni ciudad', async () => {
    const { service, prisma, stores } = setup();
    prisma.groups.findMany.mockImplementation(() => {
      (stores['own'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve([]);
    });

    await service.searchGroups({ scope: 'own', city: 'Tunja', activeInstitutionId: 'inst-a' });

    expect(prisma.groups.findMany.mock.calls[0][0].where).toEqual({ isActive: true });
    expect(stores['own'][0]?.bypass).toBeFalsy();
  });
});

describe('invitaciones del docente', () => {
  it('pendientes: marca las de otra institución y no filtra el institutionId del evento', async () => {
    const { service, prisma } = setup();
    prisma.groups.findMany.mockResolvedValue([{ uid: 'g-b' }]);
    prisma.eventInvitation.findMany.mockResolvedValue([
      {
        uid: 'inv1',
        institutionId: 'inst-b',
        event: { uid: 'e1', name: 'Expo', institutionId: 'inst-a', institution: { name: 'Galería A' } },
      },
      {
        uid: 'inv2',
        institutionId: 'inst-b',
        event: { uid: 'e2', name: 'Taller', institutionId: 'inst-b', institution: { name: 'Galería B' } },
      },
    ]);

    const rows = await service.getPendingInvitations('doc-b');

    expect(rows.map((r) => r.fromOtherInstitution)).toEqual([true, false]);
    expect(rows[0].event).not.toHaveProperty('institutionId');
    const where = prisma.eventInvitation.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('PENDING');
    expect(where.event).toEqual({
      isActive: true,
      status: { notIn: ['CANCELLED', 'COMPLETED', 'DRAFT'] },
    });
  });

  it('sendInvitation sobre un DRAFT crea la invitación y no avisa; sobre un PENDING sí', async () => {
    const { service, prisma, emitted } = setup();
    prisma.eventInvitation.upsert = jest.fn().mockResolvedValue({ uid: 'inv-new' });
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    prisma.groups.findUnique = jest
      .fn()
      .mockResolvedValue({ uid: 'g-b', isActive: true, acceptsExternalInvites: true, institutionId: 'inst-b' });

    await service.sendInvitation('e1', 'g-b', DOC);
    expect(prisma.eventInvitation.upsert).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([]);

    prisma.events.findFirst.mockResolvedValue(event({ status: 'PENDING' }));
    await service.sendInvitation('e1', 'g-b', DOC);
    expect(emitted.map((e) => e.name)).toEqual(['event.group_invited']);
  });

  it('un docente sin grupos en la institución activa no recibe nada', async () => {
    const { service, prisma } = setup();
    prisma.groups.findMany.mockResolvedValue([]);

    await expect(service.getPendingInvitations('x')).resolves.toEqual([]);
    expect(prisma.eventInvitation.findMany).not.toHaveBeenCalled();
  });
});

describe('respondInvitation', () => {
  it('un docente que no es el del grupo es 403 y no escribe', async () => {
    const { service, prisma } = setup();

    await expect(
      service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'intruso' }),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('una invitación que no es del tenant activo no existe (404)', async () => {
    const { service, prisma } = setup();
    prisma.eventInvitation.findUnique.mockResolvedValue(null);

    await expect(
      service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'doc-b' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('aceptar con obras: GroupEvent y solo esas EventProduct, el evento se lee sin filtro y el aviso va al organizador', async () => {
    const { service, prisma, stores, emitted } = setup();
    prisma.events.findFirst.mockImplementation(() => {
      (stores['event'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve({ uid: 'e1', institutionId: 'inst-a' });
    });
    prisma.products.findMany.mockResolvedValue([{ uid: 'p1' }, { uid: 'p2' }]);

    await service.respondInvitation({
      invitationId: 'inv1',
      status: 'ACCEPTED',
      productIds: ['p1', 'p2', 'p1'],
      actorId: 'doc-b',
    });

    expect(stores['event'][0]?.bypass).toBe(true);
    expect(prisma.events.findFirst.mock.calls[0][0].where).toMatchObject({
      isActive: true,
      status: { notIn: ['CANCELLED', 'COMPLETED', 'DRAFT'] },
    });
    // Las obras se validan contra el grupo de la invitación, con la extensión.
    expect(prisma.products.findMany.mock.calls[0][0].where).toMatchObject({
      uid: { in: ['p1', 'p2'] },
      groupId: 'g-b',
      status: 'APPROVED',
    });
    expect(prisma.eventInvitation.updateMany).toHaveBeenCalledWith({
      where: { uid: 'inv1', status: 'PENDING' },
      data: { status: 'ACCEPTED', respondedAt: expect.any(Date) },
    });
    expect(prisma.groupEvent.createMany.mock.calls[0][0].data).toEqual([{ groupId: 'g-b', eventId: 'e1' }]);
    expect(prisma.eventProduct.createMany.mock.calls[0][0].data).toEqual([
      { productId: 'p1', eventId: 'e1' },
      { productId: 'p2', eventId: 'e1' },
    ]);
    // La invitación se contesta desde el tenant del grupo; el aviso se archiva en el del organizador.
    expect(emitted.find((e) => e.name === 'event.invitation_answered')?.institutionId).toBe('inst-a');
    // Aceptar desde otra institución avisa en el tenant del grupo (inst-b), no en el del evento.
    const external = emitted.find((e) => e.name === 'event.group_joined_external');
    expect(external?.payload).toEqual({ eventId: 'e1', groupId: 'g-b', actorId: 'doc-b' });
    expect(external?.store).toEqual({ institutionId: 'inst-b', bypass: false });
  });

  it('aceptar una invitación de la misma institución no emite group_joined_external', async () => {
    const { service, prisma, emitted } = setup();
    prisma.eventInvitation.findUnique.mockResolvedValue(invitation({ institutionId: 'inst-a' }));
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', institutionId: 'inst-a' });

    await service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'doc-b' });

    expect(emitted.map((e) => e.name)).not.toContain('event.group_joined_external');
  });

  it('un evento en borrador no se puede responder (409): el filtro lo excluye', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(null); // el where excluye DRAFT, como CANCELLED
    await expect(
      service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'doc-b' }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.events.findFirst.mock.calls[0][0].where.status.notIn).toContain('DRAFT');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('una obra que no es del grupo, o no está aprobada, es 400', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', institutionId: 'inst-a' });
    prisma.products.findMany.mockResolvedValue([{ uid: 'p1' }]);

    await expect(
      service.respondInvitation({
        invitationId: 'inv1',
        status: 'ACCEPTED',
        productIds: ['p1', 'ajena'],
        actorId: 'doc-b',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('un evento cancelado, completado o eliminado ya no se puede responder (409)', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue(null);

    await expect(
      service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'doc-b' }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rechazar no toca el evento ni crea GroupEvent, aunque lleguen obras', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', institutionId: 'inst-a' });

    await service.respondInvitation({
      invitationId: 'inv1',
      status: 'REJECTED',
      productIds: ['p1'],
      actorId: 'doc-b',
    });

    expect(prisma.groupEvent.createMany).not.toHaveBeenCalled();
    expect(prisma.eventProduct.createMany).not.toHaveBeenCalled();
    expect(prisma.products.findMany).not.toHaveBeenCalled();
  });

  it('dos respuestas a la vez: la segunda (count 0) es 400 y no crea el puente', async () => {
    const { service, prisma } = setup();
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', institutionId: 'inst-a' });
    prisma.eventInvitation.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.respondInvitation({ invitationId: 'inv1', status: 'ACCEPTED', actorId: 'doc-b' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.groupEvent.createMany).not.toHaveBeenCalled();
  });
});

describe('updateGroupProducts', () => {
  const GROUP_B = { uid: 'g-b', profesorId: 'doc-b' };
  const B_TEACHER = { uid: 'doc-b', contextRole: 'institutional' };

  // Los mocks anotan el tenant con el que se los llamó: no se reemplazan por mockResolvedValue.
  const reply = (mock: jest.Mock, stores: Record<string, Store[]>, name: string, value: unknown) =>
    mock.mockImplementation(() => {
      (stores[name] ??= []).push(tenantStorage.getStore());
      return Promise.resolve(value);
    });

  const ready = (
    prisma: any,
    stores: Record<string, Store[]> = {},
    group: object = GROUP_B,
  ) => {
    reply(prisma.events.findFirst, stores, 'events.findFirst', {
      uid: 'e1',
      status: 'APPROVED',
      createdById: 'doc',
    });
    reply(prisma.groups.findFirst, stores, 'groups.findFirst', group);
    prisma.groupEvent.findFirst.mockResolvedValue({ uid: 'ge' });
    prisma.products.findMany.mockResolvedValue([{ uid: 'p3' }]);
  };

  it('RF-EVE-25-C2: el docente del grupo reemplaza SOLO las obras de ese grupo', async () => {
    const { service, prisma, stores } = setup();
    ready(prisma, stores);

    await expect(service.updateGroupProducts('e1', 'g-b', ['p3'], B_TEACHER)).resolves.toEqual({ uid: 'e1' });

    // El evento (de otra institución) se lee sin filtro; el grupo, con la extensión.
    expect(stores['events.findFirst'][0]?.bypass).toBe(true);
    expect(stores['groups.findFirst'][0]?.bypass).toBeFalsy();
    expect(prisma.eventProduct.deleteMany).toHaveBeenCalledWith({
      where: { eventId: 'e1', product: { groupId: 'g-b' } },
    });
    expect(prisma.eventProduct.createMany.mock.calls[0][0].data).toEqual([{ productId: 'p3', eventId: 'e1' }]);
  });

  it('un grupo que no aceptó (sin GroupEvent) es 404', async () => {
    const { service, prisma } = setup();
    ready(prisma);
    prisma.groupEvent.findFirst.mockResolvedValue(null);

    await expect(service.updateGroupProducts('e1', 'g-b', [], B_TEACHER)).rejects.toThrow(NotFoundException);
    expect(prisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('el creador del evento no elige las obras de un grupo que entró por invitación (403)', async () => {
    const { service, prisma } = setup();
    ready(prisma, {}, { uid: 'g-a', profesorId: 'otro-docente' });
    prisma.eventInvitation.findFirst.mockResolvedValue({ uid: 'inv-a' });

    await expect(service.updateGroupProducts('e1', 'g-a', [], DOC)).rejects.toThrow(ForbiddenException);
    expect(prisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('el creador sí elige las de un grupo que entró directo', async () => {
    const { service, prisma } = setup();
    ready(prisma, {}, { uid: 'g-a', profesorId: 'otro-docente' });
    prisma.eventInvitation.findFirst.mockResolvedValue(null);

    await expect(service.updateGroupProducts('e1', 'g-a', ['p3'], DOC)).resolves.toEqual({ uid: 'e1' });
  });

  it('cualquier otro usuario es 403; un grupo de otra institución (no existe para la extensión) es 404', async () => {
    const { service, prisma } = setup();
    ready(prisma);
    await expect(service.updateGroupProducts('e1', 'g-b', [], OTRO)).rejects.toThrow(ForbiddenException);

    prisma.groups.findFirst.mockResolvedValue(null);
    await expect(service.updateGroupProducts('e1', 'g-b', [], OTRO)).rejects.toThrow(NotFoundException);
  });

  it('un evento cancelado no cambia obras, y una obra ajena al grupo es 400', async () => {
    const { service, prisma } = setup();
    ready(prisma);
    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', status: 'CANCELLED', createdById: 'doc' });
    await expect(service.updateGroupProducts('e1', 'g-b', [], B_TEACHER)).rejects.toThrow(BadRequestException);

    prisma.events.findFirst.mockResolvedValue({ uid: 'e1', status: 'APPROVED', createdById: 'doc' });
    prisma.products.findMany.mockResolvedValue([]);
    await expect(service.updateGroupProducts('e1', 'g-b', ['ajena'], B_TEACHER)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('PUT /events/:uid/products delega en la misma función', async () => {
    const { service, prisma } = setup();
    ready(prisma);

    await service.updateEventProducts({ eventId: 'e1', productIds: ['p3'], requestingGroupId: 'g-b' }, B_TEACHER);

    expect(prisma.eventProduct.deleteMany).toHaveBeenCalledWith({
      where: { eventId: 'e1', product: { groupId: 'g-b' } },
    });
  });
});

describe('invitaciones de un evento y recordatorio', () => {
  it('el creador las lee sin filtro de tenant, por eventId, con las obras de cada grupo', async () => {
    const { service, prisma, stores } = setup();
    prisma.eventInvitation.findMany.mockImplementation(() => {
      (stores['invs'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve([
        {
          uid: 'inv1',
          status: 'ACCEPTED',
          sentAt: new Date(),
          respondedAt: new Date(),
          remindedAt: null,
          group: { uid: 'g-b', name: 'Dibujo', institution: { name: 'B', slug: 'b', city: 'Tunja' } },
        },
        {
          uid: 'inv2',
          status: 'PENDING',
          sentAt: new Date(),
          respondedAt: null,
          remindedAt: null,
          group: { uid: 'g-c', name: 'Grabado', institution: { name: 'C', slug: 'c', city: 'Duitama' } },
        },
      ]);
    });
    prisma.eventProduct.findMany.mockResolvedValue([
      { product: { groupId: 'g-b' } },
      { product: { groupId: 'g-b' } },
    ]);

    const rows = await service.getEventInvitations('e1', DOC);

    expect(stores['invs'][0]?.bypass).toBe(true);
    expect(prisma.eventInvitation.findMany.mock.calls[0][0].where).toEqual({ eventId: 'e1' });
    expect(rows.map((r) => [r.group.uid, r.productsCount, r.institution.city])).toEqual([
      ['g-b', 2, 'Tunja'],
      ['g-c', 0, 'Duitama'],
    ]);
  });

  it('otro usuario no las ve (403) y no se lee ninguna invitación', async () => {
    const { service, prisma } = setup();

    await expect(service.getEventInvitations('e1', OTRO)).rejects.toThrow(ForbiddenException);
    expect(prisma.eventInvitation.findMany).not.toHaveBeenCalled();
  });

  it('RF-EVE-30-C1: recordar escribe en el tenant del grupo, condicionado; el mismo día es 429', async () => {
    const { service, prisma, stores } = setup();
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation());

    const { remindedAt } = await service.remindInvitation('e1', 'g-b', DOC);

    expect(stores['eventInvitation.updateMany'][0]).toEqual({ institutionId: 'inst-b', bypass: false });
    expect(prisma.eventInvitation.updateMany).toHaveBeenCalledWith({
      where: { uid: 'inv1', status: 'PENDING', remindedAt: null },
      data: { remindedAt },
    });

    prisma.eventInvitation.findFirst.mockResolvedValue(invitation({ remindedAt }));
    prisma.eventInvitation.updateMany.mockClear();
    const error = await service.remindInvitation('e1', 'g-b', DOC).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect(prisma.eventInvitation.updateMany).not.toHaveBeenCalled();
  });

  it('recordar emite invitation_reminded en el tenant de la invitación', async () => {
    const { service, prisma, emitted } = setup();
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation());

    await service.remindInvitation('e1', 'g-b', DOC);

    const e = emitted.find((x) => x.name === 'event.invitation_reminded');
    expect(e?.payload).toEqual({ eventId: 'e1', groupId: 'g-b', actorId: 'doc' });
    expect(e?.store).toEqual({ institutionId: 'inst-b', bypass: false });
  });

  it('"el mismo día" es el de la zona de la institución, no el de UTC', async () => {
    // 22:00 y 15:00 del 9 de marzo en Bogotá; en UTC son dos días distintos.
    jest.useFakeTimers({
      now: new Date('2027-03-10T03:00:00Z'),
      doNotFake: [
        'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval',
        'clearImmediate', 'nextTick', 'queueMicrotask', 'performance', 'hrtime',
      ],
    });
    const { service, prisma } = setup();
    prisma.eventInvitation.findFirst.mockResolvedValue(
      invitation({ remindedAt: new Date('2027-03-09T20:00:00Z') }),
    );

    await expect(service.remindInvitation('e1', 'g-b', DOC)).rejects.toThrow(HttpException);

    // Al día siguiente en Bogotá (06:00 del 10) ya se puede.
    jest.setSystemTime(new Date('2027-03-10T11:00:00Z'));
    await expect(service.remindInvitation('e1', 'g-b', DOC)).resolves.toBeDefined();
  });

  it('solo una invitación PENDING se recuerda; otro usuario 403; sin invitación 404', async () => {
    const { service, prisma } = setup();
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation({ status: 'ACCEPTED' }));
    await expect(service.remindInvitation('e1', 'g-b', DOC)).rejects.toThrow(ConflictException);

    prisma.eventInvitation.findFirst.mockResolvedValue(null);
    await expect(service.remindInvitation('e1', 'g-b', DOC)).rejects.toThrow(NotFoundException);

    await expect(service.remindInvitation('e1', 'g-b', OTRO)).rejects.toThrow(ForbiddenException);
    expect(prisma.eventInvitation.updateMany).not.toHaveBeenCalled();
  });

  it('dos recordatorios a la vez: el que pierde la condición (count 0) es 409', async () => {
    const { service, prisma } = setup();
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation());
    prisma.eventInvitation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.remindInvitation('e1', 'g-b', DOC)).rejects.toThrow(ConflictException);
  });

  it('recordar en un DRAFT es 409: no escribe ni emite', async () => {
    const { service, prisma, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation());

    await expect(service.remindInvitation('e1', 'g-b', DOC)).rejects.toThrow(ConflictException);
    expect(prisma.eventInvitation.updateMany).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });
});

describe('quitar un grupo', () => {
  it('RF-EVE-30-C1: sale el GroupEvent, sus obras y la invitación, que se borra en el tenant del grupo', async () => {
    const { service, prisma, stores, emitted } = setup();
    prisma.groupEvent.findFirst.mockResolvedValue({ uid: 'ge' });
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation({ status: 'ACCEPTED' }));

    await expect(service.removeGroupFromEvent('e1', 'g-b', DOC)).resolves.toEqual({ removed: true });

    expect(prisma.groupEvent.deleteMany).toHaveBeenCalledWith({ where: { eventId: 'e1', groupId: 'g-b' } });
    expect(prisma.eventProduct.deleteMany).toHaveBeenCalledWith({
      where: { eventId: 'e1', product: { groupId: 'g-b' } },
    });
    expect(prisma.eventInvitation.deleteMany).toHaveBeenCalledWith({ where: { uid: 'inv1' } });
    expect(stores['eventInvitation.deleteMany'][0]).toEqual({ institutionId: 'inst-b', bypass: false });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // El aviso lo reciben el docente y los estudiantes del grupo: en su tenant.
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ name: 'event.group_removed' });
    expect(emitted[0].store).toEqual({ institutionId: 'inst-b', bypass: false });
  });

  it('un grupo invitado que aún no respondió también se quita: sale la invitación y no hay aviso', async () => {
    const { service, prisma, emitted } = setup();
    prisma.groupEvent.findFirst.mockResolvedValue(null);
    prisma.eventInvitation.findFirst.mockResolvedValue(invitation());

    await expect(service.revokeInvitation('e1', 'g-b', DOC)).resolves.toEqual({ revoked: true });

    expect(prisma.eventInvitation.deleteMany).toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });

  it('quitar un grupo de un DRAFT sale el GroupEvent y no avisa', async () => {
    const { service, prisma, emitted } = setup();
    prisma.events.findFirst.mockResolvedValue(event({ status: 'DRAFT' }));
    prisma.groupEvent.findFirst.mockResolvedValue({ uid: 'ge' });
    prisma.eventInvitation.findFirst.mockResolvedValue(null);

    await expect(service.removeGroupFromEvent('e1', 'g-b', DOC)).resolves.toEqual({ removed: true });
    expect(prisma.groupEvent.deleteMany).toHaveBeenCalledWith({ where: { eventId: 'e1', groupId: 'g-b' } });
    expect(emitted).toEqual([]);
  });

  it('un grupo sin vínculo ni invitación es 404, y otro usuario 403', async () => {
    const { service, prisma } = setup();

    await expect(service.removeGroupFromEvent('e1', 'g-x', DOC)).rejects.toThrow(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await expect(service.removeGroupFromEvent('e1', 'g-x', OTRO)).rejects.toThrow(ForbiddenException);
  });
});

describe('assertCanEditEvent: evento de otra institución (RF-EVE-17-C2)', () => {
  it('el docente de un grupo participante recibe 403; el de una tercera, 404', async () => {
    const { service, prisma, stores } = setup();
    prisma.events.findFirst.mockResolvedValue(null);
    prisma.groups.findMany.mockResolvedValue([{ uid: 'g-b' }]);
    prisma.groupEvent.findFirst.mockImplementation(() => {
      (stores['ge'] ??= []).push(tenantStorage.getStore());
      return Promise.resolve({ eventId: 'e1' });
    });

    await expect(service.assertCanEditEvent('e1', { uid: 'doc-b', contextRole: 'institutional' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(stores['ge'][0]?.bypass).toBe(true);
    expect(prisma.groupEvent.findFirst.mock.calls[0][0].where).toEqual({
      eventId: 'e1',
      groupId: { in: ['g-b'] },
    });

    // Una tercera institución: sus grupos no participan.
    prisma.groupEvent.findFirst.mockResolvedValue(null);
    await expect(service.assertCanEditEvent('e1', { uid: 'doc-c', contextRole: 'institutional' })).rejects.toThrow(
      NotFoundException,
    );
    // Sin grupos propios ni se consulta el puente.
    prisma.groups.findMany.mockResolvedValue([]);
    prisma.groupEvent.findFirst.mockClear();
    await expect(service.assertCanEditEvent('e1', OTRO)).rejects.toThrow(NotFoundException);
    expect(prisma.groupEvent.findFirst).not.toHaveBeenCalled();
  });
});
