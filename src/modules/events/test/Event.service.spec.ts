/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- mocks de jest: mock.calls es any */
import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EventService } from '../Event.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { tenantStorage } from 'src/tenant/tenant-context';

const APPROVED_PAST_EVENT = {
  uid: 'event-1',
  status: 'APPROVED',
  startDate: new Date('2026-04-01T18:00:00'), // past
  name: 'Test event',
  description: 'desc',
  eventType: 'EXHIBITION',
  endDate: null,
  isActive: true,
  locationKind: 'EXTERNAL',
  placeName: 'Parque',
  address: 'Calle 20',
  locationUrl: null,
  streamingUrl: null,
  feedback: null,
  createdById: 'user-1',
  institutionId: 'inst-1',
  groups: [],
  products: [],
  photos: [],
  invitations: [],
  createdBy: { uid: 'user-1', name: 'Oscar', lastName: 'C' },
};

const APPROVED_FUTURE_EVENT = {
  ...APPROVED_PAST_EVENT,
  uid: 'event-2',
  startDate: new Date('2099-01-01T18:00:00'), // far future
};

const mockPrisma = {
  events: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  eventStatusChange: { create: jest.fn() },
  groupEvent: { createMany: jest.fn() },
  eventProduct: { createMany: jest.fn() },
  eventPhoto: { create: jest.fn() },
  products: { findMany: jest.fn() },
  eventInvitation: { findUnique: jest.fn(), findMany: jest.fn() },
  $transaction: jest.fn(),
};

const mockPhotosService = {
  createPhotoUseCase: jest.fn(),
  deletePhotoUseCase: jest.fn(),
};

describe('EventService - lazyComplete', () => {
  let service: EventService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        EventService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PhotosService, useValue: mockPhotosService },
      ],
    }).compile();

    service = module.get(EventService);
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(mockPrisma));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('marks APPROVED event as COMPLETED when startDate is in the past, in the event tenant, with one history row', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(APPROVED_PAST_EVENT);
    mockPrisma.events.updateMany.mockImplementation(() => {
      seen = tenantStorage.getStore();
      return Promise.resolve({ count: 1 });
    });
    let seen: { institutionId: string | null; bypass: boolean } | undefined;

    const result = await service.getById('event-1');

    expect(mockPrisma.events.updateMany).toHaveBeenCalledWith({
      where: { uid: 'event-1', status: 'APPROVED' },
      data: { status: 'COMPLETED' },
    });
    // El tenant del evento, con el filtro encendido: no un bypass.
    expect(seen).toEqual({ institutionId: 'inst-1', bypass: false });
    expect(mockPrisma.eventStatusChange.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventStatusChange.create).toHaveBeenCalledWith({
      data: {
        eventId: 'event-1',
        institutionId: 'inst-1',
        from: 'APPROVED',
        to: 'COMPLETED',
        byUserId: null,
        reason: 'date.passed',
      },
    });
    expect(result.status).toBe('COMPLETED');
  });

  it('does not write history when another request already completed the event (count 0)', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(APPROVED_PAST_EVENT);
    mockPrisma.events.updateMany.mockResolvedValue({ count: 0 });

    await service.getById('event-1');

    expect(mockPrisma.eventStatusChange.create).not.toHaveBeenCalled();
  });

  it('does not update APPROVED event when startDate is in the future', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(APPROVED_FUTURE_EVENT);

    const result = await service.getById('event-2');

    expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
    expect(result.status).toBe('APPROVED');
  });

  it('does not update PENDING event regardless of date', async () => {
    const pendingPastEvent = {
      ...APPROVED_PAST_EVENT,
      uid: 'event-3',
      status: 'PENDING',
    };
    mockPrisma.events.findFirst.mockResolvedValue(pendingPastEvent);

    const result = await service.getById('event-3', 'manage', 'user-1');

    expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
    expect(result.status).toBe('PENDING');
  });

  it('does not update CANCELLED event regardless of date', async () => {
    const cancelledPastEvent = {
      ...APPROVED_PAST_EVENT,
      uid: 'event-4',
      status: 'CANCELLED',
    };
    mockPrisma.events.findFirst.mockResolvedValue(cancelledPastEvent);

    const result = await service.getById('event-4', 'manage', 'user-1');

    expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
    expect(result.status).toBe('CANCELLED');
  });

  it('public scope only reads active APPROVED or COMPLETED events', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(null);

    await expect(service.getById('event-5')).rejects.toThrow(NotFoundException);
    expect(mockPrisma.events.findFirst.mock.calls[0][0].where).toEqual({
      uid: 'event-5',
      isActive: true,
      status: { in: ['APPROVED', 'COMPLETED'] },
    });
  });

  it('manage scope reads any status, scoped by the tenant extension, but a draft only for its creator', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(null);

    await expect(service.getById('event-6', 'manage', 'user-7')).rejects.toThrow(NotFoundException);
    const where = mockPrisma.events.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({
      uid: 'event-6',
      OR: [{ status: { not: 'DRAFT' } }, { createdById: 'user-7' }],
    });
    expect(where).not.toHaveProperty('institutionId');
  });

  it('manage scope without the viewer is a programming error, never an open read', async () => {
    await expect(service.getById('event-6', 'manage')).rejects.toThrow(/viewer/);
    expect(mockPrisma.events.findFirst).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when event does not exist', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(null);

    await expect(service.getById('nonexistent')).rejects.toThrow(NotFoundException);
  });
});

describe('EventService - getCalendar', () => {
  let service: EventService;
  const range = {
    from: '2026-10-05T05:00:00.000Z',
    to: '2026-10-12T04:59:59.999Z',
    institutionId: 'inst-A',
  };
  const ev = (uid: string, institutionId: string) => ({
    uid,
    name: uid,
    eventType: 'EXHIBITION',
    startDate: new Date('2026-10-08T18:00:00Z'),
    endDate: null,
    locationKind: 'EXTERNAL',
    placeName: null,
    address: null,
    locationUrl: null,
    institutionId,
    institution: { name: `Galeria ${institutionId}` },
  });

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        EventService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PhotosService, useValue: mockPhotosService },
      ],
    }).compile();
    service = module.get(EventService);
    jest.resetAllMocks();
    mockPrisma.eventInvitation.findMany.mockResolvedValue([]);
  });

  it('own query is scoped (no bypass, no institutionId in where) and filters status/isActive/range', async () => {
    const bypassSeen: (boolean | undefined)[] = [];
    mockPrisma.events.findMany.mockImplementation(() => {
      bypassSeen.push(tenantStorage.getStore()?.bypass);
      return Promise.resolve([]);
    });

    await service.getCalendar(range);

    const [own, pub] = mockPrisma.events.findMany.mock.calls.map((c) => c[0]);
    expect(own.where.status).toEqual({ in: ['APPROVED', 'COMPLETED'] });
    expect(own.where.isActive).toBe(true);
    expect(own.where.startDate).toEqual({
      gte: new Date('2026-10-05T05:00:00.000Z'),
      lte: new Date('2026-10-12T04:59:59.999Z'),
    });
    expect(pub.where.startDate).toEqual(own.where.startDate);
    expect(own.where).not.toHaveProperty('institutionId');
    // public query: APPROVED (COMPLETED solo de los aceptados), bypass on, sin institutionId
    expect(pub.where.OR[0]).toEqual({ status: 'APPROVED' });
    expect(pub.where).not.toHaveProperty('institutionId');
    expect(bypassSeen).toEqual([undefined, true]);
  });

  it('drops the active institution from public events and strips institutionId from the output', async () => {
    mockPrisma.events.findMany
      .mockResolvedValueOnce([ev('mine', 'inst-A')])
      .mockResolvedValueOnce([ev('mine', 'inst-A'), ev('theirs', 'inst-B')]);

    const result = await service.getCalendar(range);

    expect(result.own.map((e) => e.uid)).toEqual(['mine']);
    expect(result.public.map((e) => e.uid)).toEqual(['theirs']);
    expect(result.public[0].institution).toEqual({ name: 'Galeria inst-B' });
    expect(result.public[0]).not.toHaveProperty('institutionId');
  });

  it('passes the client instants to the where untouched, whatever the time zone', async () => {
    mockPrisma.events.findMany.mockResolvedValue([]);

    await service.getCalendar({
      from: '2026-10-05T05:00:00.000Z',
      to: '2026-10-06T14:30:00.000Z',
      institutionId: 'inst-A',
    });

    expect(mockPrisma.events.findMany.mock.calls[0][0].where.startDate).toEqual({
      gte: new Date('2026-10-05T05:00:00.000Z'),
      lte: new Date('2026-10-06T14:30:00.000Z'),
    });
  });

  it('never asks for PENDING events in the public query', async () => {
    mockPrisma.events.findMany.mockResolvedValue([]);
    await service.getCalendar(range);
    const wheres = mockPrisma.events.findMany.mock.calls.map((c) => c[0].where);
    expect(JSON.stringify(wheres)).not.toContain('PENDING');
    expect(JSON.stringify(wheres)).not.toContain('AWAITING_VENUE');
  });

  it.each([
    ['inverted range', { from: '2026-10-12T04:59:59.999Z', to: '2026-10-05T05:00:00.000Z' }],
    ['63 days', { from: '2026-10-01T00:00:00.000Z', to: '2026-12-03T00:00:00.000Z' }],
  ])('rejects %s before any query', async (_n, r) => {
    await expect(
      service.getCalendar({ ...r, institutionId: 'inst-A' }),
    ).rejects.toThrow(BadRequestException);
    expect(mockPrisma.events.findMany).not.toHaveBeenCalled();
  });
});

describe('EventService - estados y edición', () => {
  let service: EventService;
  const REVIEW = { uid: 'event-9', status: 'PENDING', institutionId: 'inst-1' };
  const CREATOR = { uid: 'user-1', contextRole: 'institutional' };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        EventService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PhotosService, useValue: mockPhotosService },
      ],
    }).compile();
    service = module.get(EventService);
    jest.resetAllMocks();
    mockPrisma.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(mockPrisma));
    mockPrisma.events.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.events.findUniqueOrThrow.mockResolvedValue({ uid: 'event-9' });
  });

  describe('updateStatus', () => {
    it('AWAITING_VENUE -> APPROVED con review es 409 y no escribe', async () => {
      mockPrisma.events.findFirst.mockResolvedValue({ ...REVIEW, status: 'AWAITING_VENUE' });

      await expect(
        service.updateStatus({ uid: 'event-9', status: 'APPROVED' as any, actorId: 'dir' }),
      ).rejects.toThrow(ConflictException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.eventStatusChange.create).not.toHaveBeenCalled();
    });

    it('PENDING -> APPROVED escribe el historial con quien aprobó', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(REVIEW);

      await service.updateStatus({ uid: 'event-9', status: 'APPROVED' as any, actorId: 'dir' });

      expect(mockPrisma.events.updateMany).toHaveBeenCalledWith({
        where: { uid: 'event-9', status: 'PENDING' },
        data: { status: 'APPROVED', feedback: null },
      });
      expect(mockPrisma.eventStatusChange.create).toHaveBeenCalledWith({
        data: {
          eventId: 'event-9',
          institutionId: 'inst-1',
          from: 'PENDING',
          to: 'APPROVED',
          byUserId: 'dir',
          reason: 'review.approved',
          note: null,
        },
      });
    });

    it('si otro cambió el estado antes (count 0) es 409 y no escribe historial', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(REVIEW);
      mockPrisma.events.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateStatus({ uid: 'event-9', status: 'APPROVED' as any, actorId: 'dir' }),
      ).rejects.toThrow(ConflictException);
      expect(mockPrisma.eventStatusChange.create).not.toHaveBeenCalled();
    });

    it('un evento que no existe es 404', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(null);
      await expect(
        service.updateStatus({ uid: 'nope', status: 'APPROVED' as any, actorId: 'dir' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateEventUseCase', () => {
    const approved = {
      ...APPROVED_FUTURE_EVENT,
      uid: 'event-9',
      createdById: 'user-1',
      startDate: new Date('2099-01-01T18:00:00Z'),
    };

    it('renombrar un APPROVED no cambia el estado ni escribe historial', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(approved);

      await service.updateEventUseCase({ eventId: 'event-9', data: { name: 'Otro nombre' } }, CREATOR);

      expect(mockPrisma.events.update).toHaveBeenCalledWith({
        where: { uid: 'event-9' },
        data: { name: 'Otro nombre' },
      });
      expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.eventStatusChange.create).not.toHaveBeenCalled();
    });

    it('cambiar startDate de un APPROVED lo pasa a PENDING con edit.location', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(approved);
      const startDate = new Date('2099-02-01T18:00:00Z');

      await service.updateEventUseCase({ eventId: 'event-9', data: { startDate } }, CREATOR);

      expect(mockPrisma.events.updateMany).toHaveBeenCalledWith({
        where: { uid: 'event-9', status: 'APPROVED' },
        data: { startDate, status: 'PENDING', feedback: null },
      });
      expect(mockPrisma.eventStatusChange.create).toHaveBeenCalledWith({
        data: {
          eventId: 'event-9',
          institutionId: 'inst-1',
          from: 'APPROVED',
          to: 'PENDING',
          byUserId: 'user-1',
          reason: 'edit.location',
        },
      });
    });

    it('un evento enviado no puede quedar con el lugar a medias', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(approved);

      await expect(
        service.updateEventUseCase(
          { eventId: 'event-9', data: { locationKind: 'EXTERNAL', placeName: 'Sala', address: null } as any },
          CREATOR,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.events.update).not.toHaveBeenCalled();
    });

    it('un borrador sí guarda el lugar a medias', async () => {
      mockPrisma.events.findFirst.mockResolvedValue({ ...approved, status: 'DRAFT' });

      await service.updateEventUseCase(
        { eventId: 'event-9', data: { locationKind: 'VENUE', venueId: undefined, placeName: null } as any },
        CREATOR,
      );

      expect(mockPrisma.events.update).toHaveBeenCalled();
    });

    it('mandar la misma fecha no cuenta como cambio', async () => {
      mockPrisma.events.findFirst.mockResolvedValue(approved);

      await service.updateEventUseCase(
        { eventId: 'event-9', data: { name: approved.name, startDate: new Date(approved.startDate) } },
        CREATOR,
      );

      expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.eventStatusChange.create).not.toHaveBeenCalled();
    });

    it('cualquier guardado de un REJECTED lo devuelve a PENDING con edit.resubmit', async () => {
      mockPrisma.events.findFirst.mockResolvedValue({ ...approved, status: 'REJECTED' });

      await service.updateEventUseCase({ eventId: 'event-9', data: { name: 'Corregido' } }, CREATOR);

      expect(mockPrisma.events.updateMany).toHaveBeenCalledWith({
        where: { uid: 'event-9', status: 'REJECTED' },
        data: { name: 'Corregido', status: 'PENDING', feedback: null },
      });
      expect(mockPrisma.eventStatusChange.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ from: 'REJECTED', to: 'PENDING', reason: 'edit.resubmit' }),
      });
    });

    it('cambiar la fecha de un COMPLETED es 409', async () => {
      mockPrisma.events.findFirst.mockResolvedValue({ ...approved, status: 'COMPLETED' });

      await expect(
        service.updateEventUseCase(
          { eventId: 'event-9', data: { startDate: new Date('2099-03-01T18:00:00Z') } },
          CREATOR,
        ),
      ).rejects.toThrow(ConflictException);
      expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('obras y grupos son de forma', () => {
    it('quitar un grupo no devuelve el evento a PENDING', async () => {
      mockPrisma.events.findFirst.mockResolvedValue({ ...APPROVED_FUTURE_EVENT, createdById: 'user-1' });
      (mockPrisma as any).groupEvent.findFirst = jest.fn().mockResolvedValue({ uid: 'ge' });
      (mockPrisma as any).eventInvitation.findFirst = jest.fn().mockResolvedValue(null);
      (mockPrisma as any).groupEvent.deleteMany = jest.fn();
      (mockPrisma as any).eventProduct.deleteMany = jest.fn();

      await service.removeGroupFromEvent('event-2', 'g1', CREATOR);

      expect(mockPrisma.events.update).not.toHaveBeenCalled();
      expect(mockPrisma.events.updateMany).not.toHaveBeenCalled();
    });
  });
});
