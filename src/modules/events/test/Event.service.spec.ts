/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- mocks de jest: mock.calls es any */
import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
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
  isVirtual: false,
  locationUrl: null,
  streamingUrl: null,
  feedback: null,
  createdById: 'user-1',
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
  },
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
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('marks APPROVED event as COMPLETED when startDate is in the past', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(APPROVED_PAST_EVENT);
    mockPrisma.events.update.mockResolvedValue({
      ...APPROVED_PAST_EVENT,
      status: 'COMPLETED',
    });

    const result = await service.getById('event-1');

    expect(mockPrisma.events.update).toHaveBeenCalledWith({
      where: { uid: 'event-1' },
      data: { status: 'COMPLETED' },
    });
    expect(result.status).toBe('COMPLETED');
  });

  it('does not update APPROVED event when startDate is in the future', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(APPROVED_FUTURE_EVENT);

    const result = await service.getById('event-2');

    expect(mockPrisma.events.update).not.toHaveBeenCalled();
    expect(result.status).toBe('APPROVED');
  });

  it('does not update PENDING event regardless of date', async () => {
    const pendingPastEvent = {
      ...APPROVED_PAST_EVENT,
      uid: 'event-3',
      status: 'PENDING',
    };
    mockPrisma.events.findFirst.mockResolvedValue(pendingPastEvent);

    const result = await service.getById('event-3', 'manage');

    expect(mockPrisma.events.update).not.toHaveBeenCalled();
    expect(result.status).toBe('PENDING');
  });

  it('does not update CANCELLED event regardless of date', async () => {
    const cancelledPastEvent = {
      ...APPROVED_PAST_EVENT,
      uid: 'event-4',
      status: 'CANCELLED',
    };
    mockPrisma.events.findFirst.mockResolvedValue(cancelledPastEvent);

    const result = await service.getById('event-4', 'manage');

    expect(mockPrisma.events.update).not.toHaveBeenCalled();
    expect(result.status).toBe('CANCELLED');
  });

  it('public scope only reads active APPROVED or COMPLETED events (AB#272)', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(null);

    await expect(service.getById('event-5')).rejects.toThrow(NotFoundException);
    expect(mockPrisma.events.findFirst.mock.calls[0][0].where).toEqual({
      uid: 'event-5',
      isActive: true,
      status: { in: ['APPROVED', 'COMPLETED'] },
    });
  });

  it('manage scope reads any status, scoped by the tenant extension', async () => {
    mockPrisma.events.findFirst.mockResolvedValue(null);

    await expect(service.getById('event-6', 'manage')).rejects.toThrow(NotFoundException);
    expect(mockPrisma.events.findFirst.mock.calls[0][0].where).toEqual({ uid: 'event-6' });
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
    isVirtual: false,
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
    // public query: APPROVED only, bypass on, and still no institutionId filter
    expect(pub.where.status).toBe('APPROVED');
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
    const statuses = mockPrisma.events.findMany.mock.calls.map((c) => c[0].where.status);
    expect(JSON.stringify(statuses)).not.toContain('PENDING');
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
