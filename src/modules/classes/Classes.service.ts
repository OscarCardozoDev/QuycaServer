import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import type { Prisma } from 'src/generated/prisma/client';
import {
  todayIn,
  nowHHmmIn,
  dateKey,
  addDays,
  keyToDate,
} from 'src/utils/institutionTime';
import type {
  ClassActor,
  CreateClassUseCase,
  UpdateTopicUseCase,
  AttendUseCase,
  CurrentClassQuery,
  CurrentClassResult,
  CalendarQuery,
  AttendanceSummaryQuery,
  AttendanceSummaryRow,
  GroupClassesQuery,
  ClassRef,
  CancelClassUseCase,
  RescheduleClassUseCase,
  CancelRangeUseCase,
  CancelRangeResult,
  RemoveAttendanceUseCase,
} from './Classes.interface';
import { can } from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';

const CALENDAR_GROUP_SELECT = {
  uid: true,
  name: true,
  profesor: { select: { uid: true, name: true, lastName: true } },
  schedules: {
    where: { isActive: true },
    select: { dayOfWeek: true, startTime: true, endTime: true },
  },
} as const;

/** La asistencia es la PROPIA (`userId`): el calendario no expone la de otros. */
const calendarClassSelect = (uid: string) =>
  ({
    uid: true,
    date: true,
    startTime: true,
    endTime: true,
    topic: true,
    review: true,
    groupId: true,
    scheduleId: true,
    cancelledAt: true,
    cancelReason: true,
    rescheduledFrom: true,
    attendance: { where: { userId: uid }, select: { takenAt: true } },
  }) as const;

const GROUP_CLASS_SELECT = {
  uid: true,
  date: true,
  startTime: true,
  endTime: true,
  topic: true,
  scheduleId: true,
  cancelledAt: true,
  cancelReason: true,
  rescheduledFrom: true,
  _count: { select: { attendance: true } },
} as const;

const CLASS_DETAIL_SELECT = {
  uid: true,
  date: true,
  startTime: true,
  endTime: true,
  topic: true,
  review: true,
  scheduleId: true,
  cancelledAt: true,
  cancelReason: true,
  rescheduledFrom: true,
  cancelledBy: { select: { name: true, lastName: true } },
  schedule: { select: { dayOfWeek: true, startTime: true, endTime: true } },
  group: {
    select: {
      uid: true,
      name: true,
      profesor: { select: { uid: true, name: true, lastName: true } },
      _count: { select: { users: true } },
    },
  },
  attendance: {
    orderBy: { takenAt: 'asc' },
    select: {
      uid: true,
      takenAt: true,
      user: {
        select: { uid: true, name: true, lastName: true, username: true },
      },
    },
  },
} as const;

export type CalendarGroup = Prisma.GroupsGetPayload<{
  select: typeof CALENDAR_GROUP_SELECT;
}>;
export type CalendarClass = Prisma.ClassesGetPayload<{
  select: ReturnType<typeof calendarClassSelect>;
}>;

const MAX_RANGE_DAYS = 62;
const DAY_MS = 86_400_000;
/** Días después de la clase en que la lista de asistencia sigue editable. */
const ATTENDANCE_EDIT_DAYS = 3;

@Injectable()
export class ClassesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /** Con `groups.manage` se ven todos los grupos; el resto, los que dicta o donde es miembro. */
  private visibleGroupsWhere(
    uid: string,
    contextRole: string,
  ): Prisma.GroupsWhereInput {
    if (can(contextRole, 'groups.manage')) {
      return { isActive: true };
    }
    return {
      isActive: true,
      OR: [{ profesorId: uid }, { users: { some: { userId: uid } } }],
    };
  }

  async getCalendar({ from, to, uid, contextRole }: CalendarQuery): Promise<{
    groups: CalendarGroup[];
    classes: CalendarClass[];
  }> {
    // `Classes.date` es medianoche UTC: se compara contra medianoche UTC.
    const fromDate = new Date(`${from}T00:00:00.000Z`);
    const toDate = new Date(`${to}T00:00:00.000Z`);
    const days = (toDate.getTime() - fromDate.getTime()) / DAY_MS;
    if (Number.isNaN(days) || days < 0 || days + 1 > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `Invalid range: "to" must be >= "from" and span at most ${MAX_RANGE_DAYS} days`,
      );
    }

    const groups = await this.prisma.groups.findMany({
      where: this.visibleGroupsWhere(uid, contextRole),
      select: CALENDAR_GROUP_SELECT,
      orderBy: { name: 'asc' },
    });
    if (groups.length === 0) return { groups: [], classes: [] };

    // Las canceladas se siguen devolviendo: el calendario las dibuja tachadas.
    const classes = await this.prisma.classes.findMany({
      where: {
        groupId: { in: groups.map((g) => g.uid) },
        isActive: true,
        date: { gte: fromDate, lte: toDate },
      },
      select: calendarClassSelect(uid),
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    return { groups, classes };
  }

  async getAttendanceSummary({
    uid,
    contextRole,
  }: AttendanceSummaryQuery): Promise<AttendanceSummaryRow[]> {
    const groups = await this.prisma.groups.findMany({
      where:
        can(contextRole, 'groups.manage')
          ? { isActive: true }
          : { isActive: true, profesorId: uid },
      select: { uid: true, name: true },
      orderBy: { name: 'asc' },
    });

    // Clases con `date` anterior a hoy (medianoche UTC, como se guardan).
    // Medianoche UTC del día UTC actual; el error de borde es de horas, aceptable para un % semestral.
    const now = new Date();
    const today = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const userTypeId = this.configService.get<string>('config.roles.user');

    // ponytail: 3 queries por grupo; groupBy si una institución pasa de ~50 grupos.
    return Promise.all(
      groups.map(async ({ uid: groupId, name }) => {
        // Una clase cancelada no se dictó: no cuenta como "dictada" ni en la tasa.
        const classWhere = {
          groupId,
          isActive: true,
          cancelledAt: null,
          date: { lt: today },
        };
        const [held, students, attended] = await Promise.all([
          this.prisma.classes.count({ where: classWhere }),
          this.prisma.usersGroups.count({
            where: { groupId, user: { userTypeId } },
          }),
          this.prisma.attendance.count({ where: { class: classWhere } }),
        ]);
        const rate =
          held * students === 0
            ? null
            : Math.round((attended / (held * students)) * 100);
        return { groupId, name, held, rate };
      }),
    );
  }

  /* =========================
   * GUARD DE DUEÑO
   * director gestionan cualquier grupo del tenant; `institutional`
   * solo el que dicta (`Groups.profesorId`). `groups.findUnique` es scoped:
   * un grupo de otro tenant vuelve null → 404, igual que uno inexistente.
   * También cubre el FK guard de `groupId` (el cliente lo manda).
   * ========================= */
  private async assertCanManageGroup(
    groupId: string,
    uid: string,
    contextRole: string,
  ) {
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: {
        uid: true,
        name: true,
        profesorId: true,
        _count: { select: { users: true } },
      },
    });
    if (!group) throw new NotFoundException('Group not found');
    const isAdmin = can(contextRole, 'groups.manage');
    if (!isAdmin && group.profesorId !== uid) {
      throw new ForbiddenException('You do not manage this group');
    }
    return group;
  }

  private async assertCanManageClass(classId: string, actor: ClassActor) {
    const cls = await this.prisma.classes.findUnique({
      where: { uid: classId },
      select: {
        uid: true,
        groupId: true,
        date: true,
        cancelledAt: true,
        rescheduledFrom: true,
      },
    });
    if (!cls) throw new NotFoundException('Class not found');
    await this.assertCanManageGroup(cls.groupId, actor.uid, actor.contextRole);
    return cls;
  }

  async getByGroup({ groupId, uid, contextRole }: GroupClassesQuery) {
    const group = await this.assertCanManageGroup(groupId, uid, contextRole);

    const rows = await this.prisma.classes.findMany({
      where: { groupId, isActive: true },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      select: GROUP_CLASS_SELECT,
    });

    return {
      group: {
        uid: group.uid,
        name: group.name,
        memberCount: group._count.users,
      },
      classes: rows.map(({ _count, ...c }) => ({
        ...c,
        attendanceCount: _count.attendance,
      })),
    };
  }

  async getDetail({ classId, uid, contextRole, timezone }: ClassRef) {
    await this.assertCanManageClass(classId, { uid, contextRole, timezone });

    const cls = await this.prisma.classes.findUnique({
      where: { uid: classId },
      select: CLASS_DETAIL_SELECT,
    });
    if (!cls) throw new NotFoundException('Class not found');

    const { group, ...rest } = cls;
    const { _count, profesor, ...groupRest } = group;
    const attendanceEditableUntil = addDays(
      dateKey(cls.date),
      ATTENDANCE_EDIT_DAYS,
    );
    return {
      ...rest,
      group: groupRest,
      profesor,
      memberCount: _count.users,
      attendanceEditableUntil,
      attendanceLocked: todayIn(timezone) > attendanceEditableUntil,
    };
  }

  async create(data: CreateClassUseCase) {
    await this.assertCanManageGroup(data.groupId, data.uid, data.contextRole);

    const created = await this.prisma.classes.create({
      data: {
        groupId: data.groupId,
        date: data.date,
        startTime: data.startTime,
        endTime: data.endTime,
        topic: data.topic,
        scheduleId: null,
        institutionId: data.institutionId,
      },
      select: { uid: true },
    });
    domainEvents.emit('class.special_created', { classId: created.uid, actorId: data.uid });
    return created;
  }

  async updateTopic({
    classId,
    topic,
    review,
    uid,
    contextRole,
    timezone,
  }: UpdateTopicUseCase) {
    await this.assertCanManageClass(classId, { uid, contextRole, timezone });
    return this.prisma.classes.update({
      where: { uid: classId },
      data: { topic, review },
      select: { uid: true, topic: true, review: true },
    });
  }

  async cancel({
    classId,
    reason,
    uid,
    contextRole,
    timezone,
  }: CancelClassUseCase) {
    const cls = await this.assertCanManageClass(classId, {
      uid,
      contextRole,
      timezone,
    });
    if (cls.cancelledAt) throw new ConflictException('Class already cancelled');
    if (dateKey(cls.date) < todayIn(timezone)) {
      throw new BadRequestException('A past class cannot be cancelled');
    }
    const updated = await this.prisma.classes.update({
      where: { uid: classId },
      data: {
        cancelledAt: new Date(),
        cancelReason: reason,
        cancelledById: uid,
      },
      select: { uid: true, cancelledAt: true, cancelReason: true },
    });
    domainEvents.emit('class.cancelled', { classId, actorId: uid, reason });
    return updated;
  }

  async restore({ classId, uid, contextRole, timezone }: ClassRef) {
    const cls = await this.assertCanManageClass(classId, {
      uid,
      contextRole,
      timezone,
    });
    if (!cls.cancelledAt) throw new ConflictException('Class is not cancelled');
    const updated = await this.prisma.classes.update({
      where: { uid: classId },
      data: { cancelledAt: null, cancelReason: null, cancelledById: null },
      select: { uid: true, cancelledAt: true },
    });
    domainEvents.emit('class.restored', { classId, actorId: uid });
    return updated;
  }

  async reschedule({
    classId,
    date,
    startTime,
    endTime,
    uid,
    contextRole,
    timezone,
  }: RescheduleClassUseCase) {
    const cls = await this.assertCanManageClass(classId, {
      uid,
      contextRole,
      timezone,
    });
    const today = todayIn(timezone);
    const newDate = keyToDate(date);

    if (Number.isNaN(newDate.getTime())) {
      throw new BadRequestException('Invalid date');
    }
    if (dateKey(cls.date) < today) {
      throw new BadRequestException('A past class cannot be rescheduled');
    }
    if (date < today) {
      throw new BadRequestException('The new date cannot be in the past');
    }
    if (startTime >= endTime) {
      throw new BadRequestException('startTime must be before endTime');
    }
    if (cls.cancelledAt) {
      throw new ConflictException('A cancelled class cannot be rescheduled');
    }

    const updated = await this.prisma.classes.update({
      where: { uid: classId },
      data: {
        date: newDate,
        startTime,
        endTime,
        // La fecha original se guarda una sola vez: mover dos veces la conserva.
        rescheduledFrom: cls.rescheduledFrom ?? cls.date,
      },
      select: {
        uid: true,
        date: true,
        startTime: true,
        endTime: true,
        rescheduledFrom: true,
      },
    });
    domainEvents.emit('class.rescheduled', { classId, actorId: uid });
    return updated;
  }

  async cancelRange({
    groupId,
    from,
    to,
    reason,
    uid,
    contextRole,
    timezone,
  }: CancelRangeUseCase): Promise<CancelRangeResult> {
    await this.assertCanManageGroup(groupId, uid, contextRole);

    const fromDate = keyToDate(from);
    const toDate = keyToDate(to);
    const days = (toDate.getTime() - fromDate.getTime()) / DAY_MS;
    if (Number.isNaN(days) || days < 0 || days + 1 > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `Invalid range: "to" must be >= "from" and span at most ${MAX_RANGE_DAYS} days`,
      );
    }
    if (from < todayIn(timezone)) {
      throw new BadRequestException('The range cannot start in the past');
    }

    const inRange = await this.prisma.classes.findMany({
      where: {
        groupId,
        isActive: true,
        cancelledAt: null,
        date: { gte: fromDate, lte: toDate },
      },
      select: {
        uid: true,
        date: true,
        _count: { select: { attendance: true } },
      },
    });

    const skipped = inRange
      .filter((c) => c._count.attendance > 0)
      .map((c) => ({
        uid: c.uid,
        date: dateKey(c.date),
        reason: 'has-attendance' as const,
      }));
    const toCancel = inRange
      .filter((c) => c._count.attendance === 0)
      .map((c) => c.uid);

    if (toCancel.length > 0) {
      await this.prisma.classes.updateMany({
        where: { uid: { in: toCancel } },
        data: {
          cancelledAt: new Date(),
          cancelReason: reason,
          cancelledById: uid,
        },
      });
      // Una sola notificación por estudiante con el rango, no una por clase.
      domainEvents.emit('class.cancelled_range', {
        groupId,
        from,
        to,
        count: toCancel.length,
        reason,
        actorId: uid,
      });
    }
    return { cancelled: toCancel.length, skipped };
  }

  async removeAttendance({
    classId,
    attendanceId,
    uid,
    contextRole,
    timezone,
  }: RemoveAttendanceUseCase) {
    const cls = await this.assertCanManageClass(classId, {
      uid,
      contextRole,
      timezone,
    });

    const lastEditableDay = addDays(dateKey(cls.date), ATTENDANCE_EDIT_DAYS);
    if (todayIn(timezone) > lastEditableDay) {
      throw new ForbiddenException('Attendance list is closed for this class');
    }

    const record = await this.prisma.attendance.findFirst({
      where: { uid: attendanceId, classId },
      select: { uid: true },
    });
    if (!record) throw new NotFoundException('Attendance record not found');

    await this.prisma.attendance.delete({ where: { uid: attendanceId } });
    return { success: true };
  }

  async getCurrentClass({
    groupId,
    uid,
    timezone,
  }: CurrentClassQuery): Promise<CurrentClassResult> {
    const today = keyToDate(todayIn(timezone));
    const currentTime = nowHHmmIn(timezone);

    const classes = await this.prisma.classes.findMany({
      where: { groupId, isActive: true, cancelledAt: null, date: today },
      select: {
        uid: true,
        startTime: true,
        endTime: true,
        attendance: { where: { userId: uid }, select: { takenAt: true } },
      },
    });

    const active = classes.find(
      (c) => currentTime >= c.startTime && currentTime <= c.endTime,
    );
    if (!active) return { active: false };

    return {
      active: true,
      classId: active.uid,
      attendedAt: active.attendance[0]?.takenAt.toISOString() ?? null,
    };
  }

  async attend({ classId, userId, institutionId, timezone }: AttendUseCase) {
    const cls = await this.prisma.classes.findUnique({
      where: { uid: classId },
      select: {
        uid: true,
        groupId: true,
        startTime: true,
        endTime: true,
        date: true,
        cancelledAt: true,
      },
    });
    if (!cls) throw new NotFoundException('Class not found');
    if (cls.cancelledAt) throw new ForbiddenException('Class is cancelled');

    const currentTime = nowHHmmIn(timezone);
    const isToday = dateKey(cls.date) === todayIn(timezone);
    const isNow = currentTime >= cls.startTime && currentTime <= cls.endTime;

    if (!isToday || !isNow) {
      throw new ForbiddenException('No active class at this time');
    }

    const membership = await this.prisma.usersGroups.findFirst({
      where: { userId, groupId: cls.groupId },
    });
    if (!membership) throw new ForbiddenException('User not in this group');

    try {
      await this.prisma.attendance.create({
        data: { classId, userId, institutionId },
      });
      return { success: true };
    } catch (e: unknown) {
      if ((e as { code?: string }).code === 'P2002') {
        throw new ConflictException('Attendance already registered');
      }
      throw e;
    }
  }
}
