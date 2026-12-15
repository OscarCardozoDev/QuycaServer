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
    updateMany: jest.fn(),
    count: jest.fn(),
  },
  usersGroups: { findFirst: jest.fn(), count: jest.fn() },
  attendance: {
    create: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  groups: { findUnique: jest.fn(), findMany: jest.fn() },
};

const mockConfig = { get: jest.fn().mockReturnValue('type-user') };
const TZ = 'America/Bogota';

// Medianoche UTC, como se guarda Classes.date
const CLASS_TODAY = {
  uid: 'class-1',
  groupId: 'group-1',
  startTime: '10:00',
  endTime: '11:00',
  date: new Date('2026-04-24T00:00:00.000Z'),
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

    it.each(['director'])(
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
        contextRole: 'director',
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
        service.getCalendar({ ...r, uid: 'u1', contextRole: 'director' }),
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
          contextRole: 'director',
        }),
      ).resolves.toBeDefined();
      await expect(
        service.getCalendar({
          from: '2026-10-05',
          to: '2026-10-05',
          uid: 'u1',
          contextRole: 'director',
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
        contextRole: 'director',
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
        contextRole: 'director',
      });
      expect(noClasses[0].rate).toBeNull();

      mockPrisma.classes.count.mockResolvedValue(3);
      mockPrisma.usersGroups.count.mockResolvedValue(0);
      const noStudents = await service.getAttendanceSummary({
        uid: 'u1',
        contextRole: 'director',
      });
      expect(noStudents[0].rate).toBeNull();
    });

    it('a professor only gets groups they teach; director gets all', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([]);

      await service.getAttendanceSummary({ uid: 'prof-1', contextRole: 'institutional' });
      expect(mockPrisma.groups.findMany.mock.calls[0][0].where).toEqual({
        isActive: true,
        profesorId: 'prof-1',
      });

      await service.getAttendanceSummary({ uid: 'r1', contextRole: 'director' });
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

      await service.getAttendanceSummary({ uid: 'u1', contextRole: 'director' });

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
          switchToHttp: () => ({
            getRequest: () => ({ contextRole, institution: { type: 'EDUCATIONAL' } }),
          }),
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

  // ─── calendar / summary: lo que suma la ventana de Clases ───────────────────

  describe('calendar y resumen con canceladas', () => {
    it('el calendario pide la asistencia PROPIA y los campos de cancelación, y no filtra canceladas', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([
        { uid: 'g1', name: 'A', profesor: null, schedules: [] },
      ]);
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await service.getCalendar({
        from: '2026-10-05',
        to: '2026-10-11',
        uid: 'u1',
        contextRole: 'student',
      });

      const args = mockPrisma.classes.findMany.mock.calls[0][0];
      expect(args.select.attendance).toEqual({
        where: { userId: 'u1' },
        select: { takenAt: true },
      });
      expect(args.select).toMatchObject({
        review: true,
        cancelledAt: true,
        cancelReason: true,
        rescheduledFrom: true,
      });
      expect(args.where).not.toHaveProperty('cancelledAt');
    });

    it('attendance-summary no cuenta las canceladas como dictadas ni en la tasa', async () => {
      mockPrisma.groups.findMany.mockResolvedValue([{ uid: 'g1', name: 'A' }]);
      mockPrisma.classes.count.mockResolvedValue(0);
      mockPrisma.usersGroups.count.mockResolvedValue(0);
      mockPrisma.attendance.count.mockResolvedValue(0);

      await service.getAttendanceSummary({ uid: 'u1', contextRole: 'director' });

      expect(mockPrisma.classes.count.mock.calls[0][0].where).toMatchObject({
        cancelledAt: null,
      });
      expect(
        mockPrisma.attendance.count.mock.calls[0][0].where.class,
      ).toMatchObject({ cancelledAt: null });
    });
  });

  // ─── guard de dueño ─────────────────────────────────────────────────────────

  describe('guard de dueño del grupo', () => {
    const OWNER = { uid: 'prof-1', contextRole: 'institutional', timezone: TZ };
    const STRANGER = { uid: 'prof-2', contextRole: 'institutional', timezone: TZ };
    const RECTOR = { uid: 'director-1', contextRole: 'director', timezone: TZ };

    beforeEach(() => {
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        name: 'Pintura',
        profesorId: 'prof-1',
        _count: { users: 4 },
      });
      mockPrisma.classes.findUnique.mockResolvedValue({
        ...CLASS_TODAY,
        cancelledAt: null,
        rescheduledFrom: null,
      });
    });

    it('un institutional que no dicta el grupo recibe 403 en create, lista, detalle, topic, cancelar, restaurar, reprogramar, quitar asistencia y cancelar rango', async () => {
      const f = 'class-1';
      const calls: Promise<unknown>[] = [
        service.create({
          groupId: 'group-1',
          date: new Date('2026-10-20T00:00:00Z'),
          startTime: '10:00',
          endTime: '11:00',
          institutionId: 'inst-1',
          ...STRANGER,
        }),
        service.getByGroup({ groupId: 'group-1', ...STRANGER }),
        service.getDetail({ classId: f, ...STRANGER }),
        service.updateTopic({ classId: f, topic: 'x', ...STRANGER }),
        service.cancel({ classId: f, reason: 'x', ...STRANGER }),
        service.restore({ classId: f, ...STRANGER }),
        service.reschedule({
          classId: f,
          date: '2026-10-30',
          startTime: '10:00',
          endTime: '11:00',
          ...STRANGER,
        }),
        service.removeAttendance({ classId: f, attendanceId: 'a1', ...STRANGER }),
        service.cancelRange({
          groupId: 'group-1',
          from: '2026-10-20',
          to: '2026-10-22',
          reason: 'x',
          ...STRANGER,
        }),
      ];
      for (const c of calls) {
        await expect(c).rejects.toThrow(ForbiddenException);
      }
      expect(mockPrisma.classes.create).not.toHaveBeenCalled();
      expect(mockPrisma.classes.update).not.toHaveBeenCalled();
      expect(mockPrisma.classes.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.attendance.delete).not.toHaveBeenCalled();
    });

    it('el director pasa en un grupo que no dicta', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([]);
      await expect(
        service.getByGroup({ groupId: 'group-1', ...RECTOR }),
      ).resolves.toBeDefined();
    });

    it('el dueño pasa', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([]);
      await expect(
        service.getByGroup({ groupId: 'group-1', ...OWNER }),
      ).resolves.toBeDefined();
    });

    it('el director pasa en cualquier grupo del tenant', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([]);
      await expect(
        service.getByGroup({
          groupId: 'group-1',
          uid: 'c-1',
          contextRole: 'director',
          timezone: TZ,
        }),
      ).resolves.toBeDefined();
    });

    it('un grupo de otro tenant (scoped → null) es 404 y no escribe nada', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue(null);
      await expect(
        service.create({
          groupId: 'foreign',
          date: new Date('2026-10-20T00:00:00Z'),
          startTime: '10:00',
          endTime: '11:00',
          institutionId: 'inst-1',
          ...RECTOR,
        }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.getByGroup({ groupId: 'foreign', ...RECTOR }),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrisma.classes.create).not.toHaveBeenCalled();
      expect(mockPrisma.classes.findMany).not.toHaveBeenCalled();
    });

    it('una clase inexistente es 404', async () => {
      mockPrisma.classes.findUnique.mockResolvedValue(null);
      await expect(
        service.getDetail({ classId: 'nope', ...RECTOR }),
      ).rejects.toThrow(NotFoundException);
    });

    it('el controller exige director/institutional en las rutas de gestión', () => {
      const guard = new ContextRoleGuard(new Reflector());
      const ctx = (handler: unknown, contextRole: string) =>
        ({
          getHandler: () => handler,
          getClass: () => ClassesController,
          switchToHttp: () => ({
            getRequest: () => ({ contextRole, institution: { type: 'EDUCATIONAL' } }),
          }),
        }) as unknown as ExecutionContext;
      const proto = ClassesController.prototype;
      for (const h of [
        proto.getDetail,
        proto.getByGroup,
        proto.cancel,
        proto.restore,
        proto.reschedule,
        proto.cancelRange,
        proto.removeAttendance,
        proto.updateTopic,
        proto.create,
      ]) {
        expect(() => guard.canActivate(ctx(h, 'student'))).toThrow(
          ForbiddenException,
        );
        expect(guard.canActivate(ctx(h, 'institutional'))).toBe(true);
      }
    });
  });

  // ─── create ─────────────────────────────────────────────────────────────────

  describe('create', () => {
    const params = {
      groupId: 'group-1',
      date: new Date('2026-04-24T00:00:00Z'),
      startTime: '10:00',
      endTime: '11:00',
      institutionId: 'inst-1',
      uid: 'director-1',
      contextRole: 'director',
      timezone: TZ,
    };

    it('crea la clase cuando el grupo es del tenant y el rol puede gestionarlo', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        profesorId: 'x',
        _count: { users: 0 },
      });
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

  // ─── getByGroup ─────────────────────────────────────────────────────────────

  describe('getByGroup', () => {
    it('devuelve { group, classes } con memberCount y attendanceCount aplanado', async () => {
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        name: 'Pintura',
        profesorId: 'r',
        _count: { users: 7 },
      });
      mockPrisma.classes.findMany.mockResolvedValue([
        { uid: 'c1', date: CLASS_TODAY.date, startTime: '10:00', endTime: '11:00', _count: { attendance: 3 } },
      ]);

      const res = await service.getByGroup({
        groupId: 'group-1',
        uid: 'r',
        contextRole: 'director',
        timezone: TZ,
      });

      expect(res.group).toEqual({ uid: 'group-1', name: 'Pintura', memberCount: 7 });
      expect(res.classes[0]).toMatchObject({ uid: 'c1', attendanceCount: 3 });
      expect(res.classes[0]).not.toHaveProperty('_count');
      const args = mockPrisma.classes.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ groupId: 'group-1', isActive: true });
      expect(args.orderBy).toEqual([{ date: 'asc' }, { startTime: 'asc' }]);
    });
  });

  // ─── detalle y cierre de asistencia (3 días) ────────────────────────────────

  describe('getDetail / attendanceLocked', () => {
    const RECTOR = { uid: 'r', contextRole: 'director', timezone: TZ };
    const detailRow = (date: string) => ({
      uid: 'c1',
      date: new Date(`${date}T00:00:00Z`),
      attendance: [],
      group: {
        uid: 'group-1',
        name: 'Pintura',
        profesor: null,
        _count: { users: 5 },
      },
    });

    beforeEach(() => {
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        profesorId: 'r',
        _count: { users: 5 },
      });
    });

    it.each([
      // clase 2026-10-09: último día editable 2026-10-12
      ['2026-10-12T20:00:00Z', false], // 15:00 Bogotá del día 12: aún editable
      ['2026-10-13T04:30:00Z', false], // 23:30 Bogotá del 12: en UTC ya es 13, pero aquí aún es 12
      ['2026-10-13T05:00:00Z', true], // 00:00 Bogotá del 13: cerrada
    ])('a las %s locked=%s', async (now, locked) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(now));
      mockPrisma.classes.findUnique
        .mockResolvedValueOnce({ uid: 'c1', groupId: 'group-1', date: new Date('2026-10-09T00:00:00Z'), cancelledAt: null, rescheduledFrom: null })
        .mockResolvedValueOnce(detailRow('2026-10-09'));

      const res = await service.getDetail({ classId: 'c1', ...RECTOR });

      expect(res.attendanceEditableUntil).toBe('2026-10-12');
      expect(res.attendanceLocked).toBe(locked);
      expect(res.memberCount).toBe(5);
    });

    it('DELETE de asistencia: 403 con la lista cerrada y no borra', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-13T05:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({ uid: 'c1', groupId: 'group-1', date: new Date('2026-10-09T00:00:00Z') });

      await expect(
        service.removeAttendance({ classId: 'c1', attendanceId: 'a1', ...RECTOR }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.attendance.delete).not.toHaveBeenCalled();
    });

    it('DELETE de asistencia dentro del plazo borra el registro', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-12T20:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({ uid: 'c1', groupId: 'group-1', date: new Date('2026-10-09T00:00:00Z') });
      mockPrisma.attendance.findFirst.mockResolvedValue({ uid: 'a1' });
      mockPrisma.attendance.delete.mockResolvedValue({});

      await expect(
        service.removeAttendance({ classId: 'c1', attendanceId: 'a1', ...RECTOR }),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.attendance.findFirst).toHaveBeenCalledWith({
        where: { uid: 'a1', classId: 'c1' },
        select: { uid: true },
      });
      expect(mockPrisma.attendance.delete).toHaveBeenCalledWith({ where: { uid: 'a1' } });
    });

    it('un registro que no pertenece a esa clase es 404 y no borra', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-12T20:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({ uid: 'c1', groupId: 'group-1', date: new Date('2026-10-09T00:00:00Z') });
      mockPrisma.attendance.findFirst.mockResolvedValue(null);

      await expect(
        service.removeAttendance({ classId: 'c1', attendanceId: 'foreign', ...RECTOR }),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrisma.attendance.delete).not.toHaveBeenCalled();
    });
  });

  // ─── cancelar / restaurar / reprogramar ─────────────────────────────────────

  describe('cancel / restore / reschedule', () => {
    const RECTOR = { uid: 'r', contextRole: 'director', timezone: TZ };
    const NOW = '2026-10-12T15:00:00Z'; // lunes 12, 10:00 Bogotá

    const stubClass = (over: object) =>
      mockPrisma.classes.findUnique.mockResolvedValue({
        uid: 'c1',
        groupId: 'group-1',
        date: new Date('2026-10-14T00:00:00Z'),
        cancelledAt: null,
        rescheduledFrom: null,
        ...over,
      });

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(NOW));
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        profesorId: 'r',
        _count: { users: 0 },
      });
      mockPrisma.classes.update.mockResolvedValue({ uid: 'c1' });
    });

    it('cancelar guarda cancelledAt, motivo y quién canceló', async () => {
      stubClass({});
      await service.cancel({ classId: 'c1', reason: 'Receso', ...RECTOR });
      const data = mockPrisma.classes.update.mock.calls[0][0].data;
      expect(data.cancelReason).toBe('Receso');
      expect(data.cancelledById).toBe('r');
      expect(data.cancelledAt).toEqual(new Date(NOW));
    });

    it('cancelar una ya cancelada es 409', async () => {
      stubClass({ cancelledAt: new Date() });
      await expect(
        service.cancel({ classId: 'c1', reason: 'x', ...RECTOR }),
      ).rejects.toThrow(ConflictException);
    });

    it('cancelar una pasada es 400; la de hoy sí se puede', async () => {
      stubClass({ date: new Date('2026-10-11T00:00:00Z') });
      await expect(
        service.cancel({ classId: 'c1', reason: 'x', ...RECTOR }),
      ).rejects.toThrow(BadRequestException);

      stubClass({ date: new Date('2026-10-12T00:00:00Z') });
      await expect(
        service.cancel({ classId: 'c1', reason: 'x', ...RECTOR }),
      ).resolves.toBeDefined();
    });

    it('"hoy" es el de la institución: a las 23:30 de Bogotá la clase del día aún no es pasada', async () => {
      jest.setSystemTime(new Date('2026-10-13T04:30:00Z')); // UTC ya es 13
      stubClass({ date: new Date('2026-10-12T00:00:00Z') });
      await expect(
        service.cancel({ classId: 'c1', reason: 'x', ...RECTOR }),
      ).resolves.toBeDefined();
    });

    it('restaurar limpia los tres campos; si no está cancelada es 409', async () => {
      stubClass({ cancelledAt: new Date() });
      await service.restore({ classId: 'c1', ...RECTOR });
      expect(mockPrisma.classes.update.mock.calls[0][0].data).toEqual({
        cancelledAt: null,
        cancelReason: null,
        cancelledById: null,
      });

      stubClass({});
      await expect(service.restore({ classId: 'c1', ...RECTOR })).rejects.toThrow(
        ConflictException,
      );
    });

    const move = (over: object = {}) =>
      service.reschedule({
        classId: 'c1',
        date: '2026-10-20',
        startTime: '14:00',
        endTime: '16:00',
        ...RECTOR,
        ...over,
      });

    it('reprogramar guarda la fecha original en rescheduledFrom', async () => {
      stubClass({});
      await move();
      const data = mockPrisma.classes.update.mock.calls[0][0].data;
      expect(data.date).toEqual(new Date('2026-10-20T00:00:00.000Z'));
      expect(data.rescheduledFrom).toEqual(new Date('2026-10-14T00:00:00.000Z'));
    });

    it('mover una clase ya movida conserva la fecha ORIGINAL', async () => {
      const original = new Date('2026-10-14T00:00:00Z');
      stubClass({ date: new Date('2026-10-16T00:00:00Z'), rescheduledFrom: original });
      await move();
      expect(mockPrisma.classes.update.mock.calls[0][0].data.rescheduledFrom).toEqual(original);
    });

    it('reprogramar: 400 si la clase es pasada, 400 si la fecha nueva es anterior a hoy, 400 si start >= end, 409 si está cancelada', async () => {
      stubClass({ date: new Date('2026-10-10T00:00:00Z') });
      await expect(move()).rejects.toThrow(BadRequestException);

      stubClass({});
      await expect(move({ date: '2026-10-11' })).rejects.toThrow(BadRequestException);
      await expect(move({ startTime: '16:00', endTime: '16:00' })).rejects.toThrow(BadRequestException);
      await expect(move({ date: '2026-02-31' })).rejects.toThrow(BadRequestException);

      stubClass({ cancelledAt: new Date() });
      await expect(move()).rejects.toThrow(ConflictException);
      expect(mockPrisma.classes.update).not.toHaveBeenCalled();
    });
  });

  // ─── cancelar por rango ─────────────────────────────────────────────────────

  describe('cancelRange', () => {
    const base = {
      groupId: 'group-1',
      from: '2026-10-19',
      to: '2026-10-21',
      reason: 'Receso',
      uid: 'r',
      contextRole: 'director',
      timezone: TZ,
    };

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-12T15:00:00Z'));
      mockPrisma.groups.findUnique.mockResolvedValue({
        uid: 'group-1',
        profesorId: 'r',
        _count: { users: 0 },
      });
    });

    it('cancela las clases sin asistencia y salta las que tienen', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([
        { uid: 'a', date: new Date('2026-10-19T00:00:00Z'), _count: { attendance: 0 } },
        { uid: 'b', date: new Date('2026-10-20T00:00:00Z'), _count: { attendance: 2 } },
        { uid: 'c', date: new Date('2026-10-21T00:00:00Z'), _count: { attendance: 0 } },
      ]);
      mockPrisma.classes.updateMany.mockResolvedValue({ count: 2 });

      const res = await service.cancelRange(base);

      expect(res).toEqual({
        cancelled: 2,
        skipped: [{ uid: 'b', date: '2026-10-20', reason: 'has-attendance' }],
      });
      const upd = mockPrisma.classes.updateMany.mock.calls[0][0];
      expect(upd.where).toEqual({ uid: { in: ['a', 'c'] } });
      expect(upd.data).toMatchObject({ cancelReason: 'Receso', cancelledById: 'r' });
      // solo las no canceladas del grupo, en el rango
      expect(mockPrisma.classes.findMany.mock.calls[0][0].where).toMatchObject({
        groupId: 'group-1',
        cancelledAt: null,
      });
    });

    it('si todas tienen asistencia no escribe nada', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([
        { uid: 'b', date: new Date('2026-10-20T00:00:00Z'), _count: { attendance: 1 } },
      ]);
      const res = await service.cancelRange(base);
      expect(res.cancelled).toBe(0);
      expect(mockPrisma.classes.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['empieza en el pasado', { from: '2026-10-11', to: '2026-10-13' }],
      ['to < from', { from: '2026-10-21', to: '2026-10-19' }],
      ['más de 62 días', { from: '2026-10-12', to: '2026-12-14' }],
    ])('rango que %s es 400 y no consulta clases', async (_n, over) => {
      await expect(service.cancelRange({ ...base, ...over })).rejects.toThrow(
        BadRequestException,
      );
      expect(mockPrisma.classes.findMany).not.toHaveBeenCalled();
    });

    it('acepta exactamente 62 días empezando hoy', async () => {
      mockPrisma.classes.findMany.mockResolvedValue([]);
      await expect(
        service.cancelRange({ ...base, from: '2026-10-12', to: '2026-12-12' }),
      ).resolves.toEqual({ cancelled: 0, skipped: [] });
    });
  });

  // ─── getCurrentClass ────────────────────────────────────────────────────────

  describe('getCurrentClass', () => {
    const q = { groupId: 'group-1', uid: 'u1', timezone: TZ };
    const row = (over: object = {}) => ({
      uid: 'class-1',
      startTime: '10:00',
      endTime: '11:00',
      attendance: [],
      ...over,
    });

    it('devuelve la clase activa cuando la hora local está dentro de la ventana', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z')); // 10:30 Bogotá
      mockPrisma.classes.findMany.mockResolvedValue([row()]);

      expect(await service.getCurrentClass(q)).toEqual({
        active: true,
        classId: 'class-1',
        attendedAt: null,
      });
    });

    it('busca la fecha de HOY EN LA ZONA de la institución, sin canceladas', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-25T01:30:00Z')); // 20:30 Bogotá del 24, UTC ya es 25
      mockPrisma.classes.findMany.mockResolvedValue([]);

      await service.getCurrentClass(q);

      const args = mockPrisma.classes.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        groupId: 'group-1',
        isActive: true,
        cancelledAt: null,
        date: new Date('2026-04-24T00:00:00.000Z'),
      });
      expect(args.select.attendance).toEqual({
        where: { userId: 'u1' },
        select: { takenAt: true },
      });
    });

    it('una clase de 19 a 21 está activa a las 20 h de Bogotá (01:00Z del día siguiente)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-25T01:00:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([
        row({ startTime: '19:00', endTime: '21:00' }),
      ]);

      expect(await service.getCurrentClass(q)).toMatchObject({ active: true });
    });

    it('devuelve attendedAt cuando el usuario ya registró asistencia', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      const takenAt = new Date('2026-04-24T15:05:00Z');
      mockPrisma.classes.findMany.mockResolvedValue([
        row({ attendance: [{ takenAt }] }),
      ]);

      expect(await service.getCurrentClass(q)).toMatchObject({
        attendedAt: takenAt.toISOString(),
      });
    });

    it.each([
      ['antes de la ventana', '2026-04-24T14:59:00Z'],
      ['después de la ventana', '2026-04-24T16:01:00Z'],
    ])('inactiva %s', async (_n, now) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(now));
      mockPrisma.classes.findMany.mockResolvedValue([row()]);

      expect(await service.getCurrentClass(q)).toEqual({ active: false });
    });

    it('inactiva sin clases hoy', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findMany.mockResolvedValue([]);

      expect(await service.getCurrentClass(q)).toEqual({ active: false });
    });

    it('con varias clases hoy devuelve la que está en curso', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T19:30:00Z')); // 14:30 Bogotá
      mockPrisma.classes.findMany.mockResolvedValue([
        row({ uid: 'class-morning' }),
        row({ uid: 'class-afternoon', startTime: '14:00', endTime: '16:00' }),
      ]);

      expect(await service.getCurrentClass(q)).toMatchObject({
        classId: 'class-afternoon',
      });
    });
  });

  // ─── attend ─────────────────────────────────────────────────────────────────

  describe('attend', () => {
    const params = {
      classId: 'class-1',
      userId: 'user-1',
      institutionId: 'inst-1',
      timezone: TZ,
    };
    const CLASS = { ...CLASS_TODAY, cancelledAt: null };

    it('throws NotFoundException when class does not exist', async () => {
      mockPrisma.classes.findUnique.mockResolvedValue(null);
      await expect(service.attend(params)).rejects.toThrow(NotFoundException);
    });

    it('una clase CANCELADA responde 403 aunque sea hoy y esté en horario', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({
        ...CLASS,
        cancelledAt: new Date(),
      });
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });

      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.attendance.create).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when class is not today', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({
        ...CLASS,
        date: new Date('2026-04-23T00:00:00Z'),
      });
      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when class is today but outside time window', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T17:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS);
      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('una clase de 19 a 21 deja asistir a las 20 h de Bogotá (01:00Z: en UTC ya es el día siguiente)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-25T01:00:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue({
        ...CLASS,
        startTime: '19:00',
        endTime: '21:00',
      });
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });
      mockPrisma.attendance.create.mockResolvedValue({ uid: 'att-1' });

      await expect(service.attend(params)).resolves.toEqual({ success: true });
    });

    it('la zona es la de la institución: en Asia/Tokyo la misma hora UTC es otro día', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z')); // 00:30 del 25 en Tokio
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS);
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });

      await expect(
        service.attend({ ...params, timezone: 'Asia/Tokyo' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when user is not in the group', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS);
      mockPrisma.usersGroups.findFirst.mockResolvedValue(null);
      await expect(service.attend(params)).rejects.toThrow(ForbiddenException);
    });

    it('throws ConflictException on duplicate attendance (P2002)', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS);
      mockPrisma.usersGroups.findFirst.mockResolvedValue({ uid: 'ug-1' });
      mockPrisma.attendance.create.mockRejectedValue({ code: 'P2002' });
      await expect(service.attend(params)).rejects.toThrow(ConflictException);
    });

    it('returns success when all conditions are met', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-24T15:30:00Z'));
      mockPrisma.classes.findUnique.mockResolvedValue(CLASS);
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
