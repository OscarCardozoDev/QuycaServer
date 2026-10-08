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
import type {
  CreateClassUseCase,
  UpdateTopicUseCase,
  AttendUseCase,
  CurrentClassResult,
  CalendarQuery,
  AttendanceSummaryQuery,
  AttendanceSummaryRow,
} from './Classes.interface';

const CALENDAR_GROUP_SELECT = {
  uid: true,
  name: true,
  profesor: { select: { uid: true, name: true, lastName: true } },
  schedules: {
    where: { isActive: true },
    select: { dayOfWeek: true, startTime: true, endTime: true },
  },
} as const;

const CALENDAR_CLASS_SELECT = {
  uid: true,
  date: true,
  startTime: true,
  endTime: true,
  topic: true,
  groupId: true,
  scheduleId: true,
} as const;

export type CalendarGroup = Prisma.GroupsGetPayload<{
  select: typeof CALENDAR_GROUP_SELECT;
}>;
export type CalendarClass = Prisma.ClassesGetPayload<{
  select: typeof CALENDAR_CLASS_SELECT;
}>;

const MAX_RANGE_DAYS = 62;
const DAY_MS = 86_400_000;

@Injectable()
export class ClassesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /** rector/coordinator ven todos los grupos; el resto, los que dicta o donde es miembro. */
  private visibleGroupsWhere(
    uid: string,
    contextRole: string,
  ): Prisma.GroupsWhereInput {
    if (contextRole === 'rector' || contextRole === 'coordinator') {
      return { isActive: true };
    }
    return {
      isActive: true,
      OR: [{ profesorId: uid }, { users: { some: { userId: uid } } }],
    };
  }

  async getCalendar({
    from,
    to,
    uid,
    contextRole,
  }: CalendarQuery): Promise<{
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

    const classes = await this.prisma.classes.findMany({
      where: {
        groupId: { in: groups.map((g) => g.uid) },
        isActive: true,
        date: { gte: fromDate, lte: toDate },
      },
      select: CALENDAR_CLASS_SELECT,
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
        contextRole === 'rector' || contextRole === 'coordinator'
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
        const classWhere = { groupId, isActive: true, date: { lt: today } };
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

  private getCurrentTimeStr(): string {
    return new Date().toLocaleTimeString('en-GB', {
      timeZone: 'America/Bogota',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  private getTodayRange(): { start: Date; end: Date } {
    const now = new Date();
    const start = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0,
      0,
      0,
    );
    const end = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
    );
    return { start, end };
  }

  /* =========================
   * FK GUARD
   * `groupId` arrives from the client and is a direct FK on `Classes`
   * (not a bridge table). The tenant extension only rewrites the
   * top-level `where`/`data` of the call it intercepts — it does NOT
   * scope nested `include`/`select` relations resolved by FK. So a
   * `groupId` from another tenant, left unchecked, lets a `Classes` row
   * (correctly stamped with the caller's own institutionId) point at a
   * foreign `Groups` row, and any read that nests `group: {...}` off of
   * it leaks that foreign group's name/category/professor identity.
   * `groups.findUnique` is itself scoped, so a foreign id simply comes
   * back null — the check is just "did the scoped lookup find it".
   * ========================= */
  private async assertGroupInTenant(groupId: string): Promise<void> {
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { uid: true },
    });
    if (!group) {
      throw new NotFoundException('Group not found');
    }
  }

  async getByGroup(groupId: string, from?: string, to?: string) {
    // Read-side half of the same guard: a foreign groupId must return
    // nothing, not leak the nested `group` relation below.
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { uid: true },
    });
    if (!group) return [];

    const where: Record<string, unknown> = { groupId, isActive: true };

    if (from || to) {
      where.date = {
        ...(from && { gte: new Date(from) }),
        ...(to && { lte: new Date(to) }),
      };
    }

    return this.prisma.classes.findMany({
      where,
      orderBy: { date: 'asc' },
      select: {
        uid: true,
        date: true,
        startTime: true,
        endTime: true,
        topic: true,
        review: true,
        groupId: true,
        scheduleId: true,
        group: {
          select: {
            name: true,
            categoryId: true,
            profesor: {
              select: { uid: true, name: true, lastName: true },
            },
          },
        },
      },
    });
  }

  async create(data: CreateClassUseCase) {
    await this.assertGroupInTenant(data.groupId);

    return this.prisma.classes.create({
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
  }

  async updateTopic({ classId, topic, review }: UpdateTopicUseCase) {
    return this.prisma.classes.update({
      where: { uid: classId },
      data: { topic, review },
      select: { uid: true, topic: true, review: true },
    });
  }

  async getAttendance(classId: string) {
    const cls = await this.prisma.classes.findUnique({
      where: { uid: classId },
    });
    if (!cls) throw new NotFoundException('Class not found');

    return this.prisma.attendance.findMany({
      where: { classId },
      select: {
        uid: true,
        takenAt: true,
        user: {
          select: { uid: true, name: true, lastName: true, username: true },
        },
      },
      orderBy: { takenAt: 'asc' },
    });
  }

  async getCurrentClass(groupId: string): Promise<CurrentClassResult> {
    const { start, end } = this.getTodayRange();
    const currentTime = this.getCurrentTimeStr();

    const classes = await this.prisma.classes.findMany({
      where: { groupId, isActive: true, date: { gte: start, lte: end } },
      select: { uid: true, startTime: true, endTime: true },
    });

    const active = classes.find(
      (c) => currentTime >= c.startTime && currentTime <= c.endTime,
    );

    return active ? { active: true, classId: active.uid } : { active: false };
  }

  async attend({ classId, userId, institutionId }: AttendUseCase) {
    const cls = await this.prisma.classes.findUnique({
      where: { uid: classId },
      select: {
        uid: true,
        groupId: true,
        startTime: true,
        endTime: true,
        date: true,
      },
    });
    if (!cls) throw new NotFoundException('Class not found');

    const { start, end } = this.getTodayRange();
    const currentTime = this.getCurrentTimeStr();
    const classDate = new Date(cls.date);
    const isToday = classDate >= start && classDate <= end;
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
