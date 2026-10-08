/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method -- mocks de jest: mock.calls es any */
import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ClassesService } from '../Classes.service';
import { ClassesController } from '../Classes.controller';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { PrismaService } from 'src/prisma/prisma.service';

const mockPrisma = {
  classes: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  usersGroups: { findFirst: jest.fn(), count: jest.fn() },
  attendance: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  groups: { findUnique: jest.fn(), findMany: jest.fn() },
};

const mockConfig = { get: jest.fn().mockReturnValue('type-user') };

// Local-time constructor avoids UTC-offset shifting the date to the wrong day
const CLASS_TODAY = {
  uid: 'class-1',
  groupId: 'group-1',
  startTime: '10:00',
  endTime: '11:00',
  date: new Date(2026, 3, 24, 0, 0, 0), // April 24 local time
};

describe('ClassesService', () => {
  let service: ClassesService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ClassesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(ClassesService);
    jest.resetAllMocks();
    mockConfig.get.mockReturnValue('type-user');
  });

  // ─── getCalendar ────────────────────────────────────────────────────────────

  describe('getCalendar', () => {
    const range = { from: '2026-10-05', to: '2026-10-11' };
    const GROUP = { uid: 'g1', name: 'Pintura', profesor: null, schedules: [] };

    it.each(['rector', 'coordinator'])(
      '%s sees every active group (no membership filter)',
      async (contextRole) => {
        mockPrisma.groups.findMany.mockResolvedValue([GROUP]);
        mockPrisma.classes.findMany.mockResolvedValue([]);

        await service.getCalendar({ ...range, uid: 'u1', contextRole });

        const where = mockPrisma.groups.findMany.mock.calls[0][0].where;
        expect(where).toEqual({ isActive: true });
      },
    );

    it('a student only sees groups where they are professor or member', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([GROUP]);
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await service.getCalendar({ ...range, uid: 'u1', contextRole: 'student' });

      const where = mockPrisma.groups.findMany.mock.calls[0][0].where;
      expect(where).toEqual({
        isActive: true,
        OR: [{ profesorId: 'u1' }, { users: { some: { userId: 'u1' } } }],
      });
    });

    it('a professor gets the groups they teach even without membership (same OR)', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([GROUP]);
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await service.getCalendar({
        ...range,
        uid: 'prof-1',
        contextRole: 'institutional',
      });

      const where = mockPrisma.groups.findMany.mock.calls[0][0].where;
      expect(where.OR).toContainEqual({ profesorId: 'prof-1' });
    });

    it('queries classes of the visible groups in the range, midnight UTC, active only', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([GROUP]);
      mockPrisma.classes.findMany.mockResolvedValue([CLASS_TODAY]);

      const result = await service.getCalendar({
        ...range,
        uid: 'u1',
        contextRole: 'rector',
      });

      expect(result).toEqual({ groups: [GROUP], classes: [CLASS_TODAY] });
      const args = mockPrisma.classes.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        groupId: { in: ['g1'] },
        isActive: true,
        date: {
          gte: new Date('2026-10-05T00:00:00.000Z'),
          lte: new Date('2026-10-11T00:00:00.000Z'),
        },
      });
      expect(args.where).not.toHaveProperty('institutionId');
    });

    it('returns empty without querying classes when there are no groups', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([]);

      const result = await service.getCalendar({
        ...range,
        uid: 'u1',
        contextRole: 'student',
      });

      expect(result).toEqual({ groups: [], classes: [] });
      expect(mockPrisma.classes.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['inverted range', { from: '2026-10-11', to: '2026-10-05' }],
      ['63 days', { from: '2026-10-01', to: '2026-12-02' }],
    ])('rejects %s with BadRequestException before any query', async (_n, r) => {
      await expect(
        service.getCalendar({ ...r, uid: 'u1', contextRole: 'rector' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.groups.findMany).not.toHaveBeenCalled();
    });

    it('accepts exactly 62 days and a single day', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([]);
      await expect(
        service.getCalendar({
          from: '2026-10-01',
          to: '2026-12-01',
          uid: 'u1',
          contextRole: 'rector',
        }),
      ).resolves.toBeDefined();
      await expect(
        service.getCalendar({
          from: '2026-10-05',
          to: '2026-10-05',
          uid: 'u1',
          contextRole: 'rector',
        }),
      ).resolves.toBeDefined();
    });
  });

  // ─── getAttendanceSummary ───────────────────────────────────────────────────

  describe('getAttendanceSummary', () => {
    it('rate = attended / (held * students), rounded to percent', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([{ uid: 'g1', name: 'Pintura' }]);
      mockPrisma.classes.count.mockResolvedValue(4); // held
      mockPrisma.usersGroups.count.mockResolvedValue(5); // students
      mockPrisma.attendance.count.mockResolvedValue(15); // 15 / 20 = 75 %

      const result = await service.getAttendanceSummary({
        uid: 'u1',
        contextRole: 'rector',
      });

      expect(result).toEqual([
        { groupId: 'g1', name: 'Pintura', held: 4, rate: 75 },
      ]);
      // students are counted with the same criterion as getStudentsByGroup
      expect(mockPrisma.usersGroups.count).toHaveBeenCalledWith({
        where: { groupId: 'g1', user: { userTypeId: 'type-user' } },
      });
    });

    it('rate is null when no class has been held, or there are no students', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([{ uid: 'g1', name: 'A' }]);
      mockPrisma.attendance.count.mockResolvedValue(0);

      mockPrisma.classes.count.mockResolvedValue(0);
      mockPrisma.usersGroups.count.mockResolvedValue(5);
      const noClasses = await service.getAttendanceSummary({
        uid: 'u1',
        contextRole: 'rector',
      });
      expect(noClasses[0].rate).toBeNull();

      mockPrisma.classes.count.mockResolvedValue(3);
      mockPrisma.usersGroups.count.mockResolvedValue(0);
      const noStudents = await service.getAttendanceSummary({
        uid: 'u1',
        contextRole: 'rector',
      });
      expect(noStudents[0].rate).toBeNull();
    });

    it('a professor only gets groups they teach; rector gets all', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([]);

      await service.getAttendanceSummary({ uid: 'prof-1', contextRole: 'institutional' });
      expect(mockPrisma.groups.findMany.mock.calls[0][0].where).toEqual({
        isActive: true,
        profesorId: 'prof-1',
      });

      await service.getAttendanceSummary({ uid: 'r1', contextRole: 'rector' });
      expect(mockPrisma.groups.findMany.mock.calls[1][0].where).toEqual({
        isActive: true,
      });
    });

    it('only counts classes strictly before today (UTC midnight of the UTC day)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-08T03:00:00Z'));
      mockPrisma.groups.findMany.mockResolvedValue([{ uid: 'g1', name: 'A' }]);
      mockPrisma.classes.count.mockResolvedValue(0);
      mockPrisma.usersGroups.count.mockResolvedValue(0);
      mockPrisma.attendance.count.mockResolvedValue(0);

      await service.getAttendanceSummary({ uid: 'u1', contextRole: 'rector' });

      expect(mockPrisma.classes.count.mock.calls[0][0].where.date).toEqual({
        lt: new Date('2026-10-08T00:00:00.000Z'),
      });
    });

    it('the endpoint is closed to students and self-taught (ContextRoleGuard)', () => {
      const guard = new ContextRoleGuard(new Reflector());
      const ctx = (contextRole: string) =>
        ({
          getHandler: () => ClassesController.prototype.getAttendanceSummary,
          getClass: () => ClassesController,
          switchToHttp: () => ({ getRequest: () => ({ contextRole }) }),
        }) as unknown as ExecutionContext;

      expect(() => guard.canActivate(ctx('student'))).toThrow(ForbiddenException);
      expect(() => guard.canActivate(ctx('self-taught'))).toThrow(ForbiddenException);
      expect(guard.canActivate(ctx('institutional'))).toBe(true);
      expect(guard.canActivate(ctx('independent'))).toBe(true);
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ─── create (FK guard — groupId must belong to the active tenant) ───────────
  //
  // `groupId` is a direct FK on `Classes`, not filtered by the tenant
  // extension on nested reads. `groups.findUnique` IS scoped, so a foreign
  // groupId resolves to null and must block the write before any Classes
  // row (which would otherwise be correctly stamped with the caller's own
  // institutionId, but point at a foreign group) is created.

  describe('create', () => {
    const params = {
      groupId: 'group-1',
      date: new Date(2026, 3, 24, 0, 0, 0),
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
    };

    it('throws NotFoundException for a groupId outside the active tenant and writes nothing', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue(null); // extension scoped it out

      await expect(service.create(params)).rejects.toThrow(NotFoundException);
      expect(mockPrisma.classes.create).not.toHaveBeenCalled();
    });

    it('creates the class when the group belongs to the active tenant', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue({ uid: 'group-1' });
      mockPrisma.classes.create.mockResolvedValue({ uid: 'class-new' });

      const result = await service.create(params);

      expect(result).toEqual({ uid: 'class-new' });
      expect(mockPrisma.classes.create).toHaveBeenCalledWith({
        data: {
          groupId: 'group-1',
          date: params.date,
          startTime: '10:00',
          endTime: '11:00',
          topic: undefined,
          scheduleId: null,
          institutionId: 'inst-1',
        },
        select: { uid: true },
      });
    });
  });

  // ─── getByGroup (read-side guard) ────────────────────────────────────────────
  //
  // The tenant extension only rewrites the top-level `where` of the call it
  // intercepts — it does NOT scope the nested `group: {...}` relation that
  // `getByGroup` selects. Without the explicit `groups.findUnique` check, a
  // foreign groupId planted on a Classes row (see the `create` guard above)
  // would leak that foreign group's name/category/professor through the
  // nested select. A foreign groupId must return an empty list instead.

  describe('getByGroup', () => {
    it('returns nothing for a groupId outside the active tenant, without leaking the nested relation', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue(null); // extension scoped it out

      const result = await service.getByGroup('foreign-group');

      expect(result).toEqual([]);
      expect(mockPrisma.classes.findMany).not.toHaveBeenCalled();
    });

    it('returns the classes when the group belongs to the active tenant', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue({ uid: 'group-1' });
      mockPrisma.classes.findMany.mockResolvedValue([CLASS_TODAY]);

      const result = await service.getByGroup('group-1');

      expect(result).toEqual([CLASS_TODAY]);
      expect(mockPrisma.classes.findMany).toHaveBeenCalled();
    });
  });

  // ─── getCurrentClass ────────────────────────────────────────────────────────

  describe('getCurrentClass', () => {
    it('returns active class when current time is within window', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([CLASS_TODAY]);

      const result = await service.getCurrentClass('group-1');

      expect(result).toEqual({ active: true, classId: 'class-1' });
    });

    it('returns inactive when current time is before class window', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T14:59:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([CLASS_TODAY]);

      const result = await service.getCurrentClass('group-1');

      expect(result).toEqual({ active: false });
    });

    it('returns inactive when current time is after class window', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T16:01:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([CLASS_TODAY]);

      const result = await service.getCurrentClass('group-1');

      expect(result).toEqual({ active: false });
    });

    it('returns inactive when no classes exist today', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([]);

      const result = await service.getCurrentClass('group-1');

      expect(result).toEqual({ active: false });
    });

    it('returns first active class when multiple classes today', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T19:30:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([
        { ...CLASS_TODAY, uid: 'class-morning', startTime: '10:00', endTime: '11:00' },
        { ...CLASS_TODAY, uid: 'class-afternoon', startTime: '14:00', endTime: '16:00' },
      ]);

      const result = await service.getCurrentClass('group-1');

      expect(result).toEqual({ active: true, classId: 'class-afternoon' });
    });
  });

  // ─── attend ─────────────────────────────────────────────────────────────────

  describe('attend', () => {
    const params = { classId: 'class-1', userId: 'user-1', institutionId: 'inst-1' };

    it('throws NotFoundException when class does not exist', async () => {
      mockPrisma.classes.findUnique.mockResolvedValue(null);

      await expect(service.attend(params)).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when class is not today', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({
        ...CLASS_TODAY,
        date: new Date(2026, 3, 23, 0, 0, 0), // yesterday, local time
      });

      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when class is today but outside time window', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T17:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS_TODAY);

      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when user is not in the group', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS_TODAY);
      mockPrisma.usersGroups.findFirst.mockResolvedValue(null);

      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('throws ConflictException on duplicate attendance (P2002)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS_TODAY);
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });
      mockPrisma.attendance.create.mockRejectedValue({ code: 'P2002' });

      await expect(service.attend(params)).rejects.toThrow(ConflictException);
    });

    it('returns success when all conditions are met', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS_TODAY);
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });
      mockPrisma.attendance.create.mockResolvedValue({ uid: 'att-1' });

      const result = await service.attend(params);

      expect(result).toEqual({ success: true });
      expect(mockPrisma.attendance.create).toHaveBeenCalledWith({
        data: { classId: 'class-1', userId: 'user-1', institutionId: 'inst-1' },
      });
    });
  });
});
