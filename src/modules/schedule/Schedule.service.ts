import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { todayIn, dateKey, keyToDate } from 'src/utils/institutionTime';
import type {
  CreateScheduleUseCase,
  UpdateScheduleUseCase,
  RemoveScheduleUseCase,
  ScheduleGroupQuery,
} from './Schedule.interface';
import { can } from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';

@Injectable()
export class ScheduleService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /* =========================
   * GUARD DE DUEÑO (mismo criterio que ClassesService)
   * director: cualquier grupo del tenant. institutional: solo si
   * dicta el grupo. `groups.findUnique` es scoped: un grupo de otro tenant
   * vuelve null → 404. Cubre además el FK guard de `groupId` (lo manda el
   * cliente y la extensión no filtra relaciones anidadas).
   * ========================= */
  private async assertCanManageGroup(
    groupId: string,
    uid: string,
    contextRole: string,
  ): Promise<void> {
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { profesorId: true },
    });
    if (!group) throw new NotFoundException('Group not found');
    const isAdmin = can(contextRole, 'groups.manage');
    if (!isAdmin && group.profesorId !== uid) {
      throw new ForbiddenException('You do not manage this group');
    }
  }

  /** Resuelve el grupo del horario (scoped) y exige ser su dueño. */
  private async assertCanManageSchedule(
    scheduleId: string,
    uid: string,
    contextRole: string,
  ) {
    const schedule = await this.prisma.schedule.findUnique({
      where: { uid: scheduleId },
      select: { groupId: true },
    });
    if (!schedule) throw new NotFoundException('Schedule not found');
    await this.assertCanManageGroup(schedule.groupId, uid, contextRole);
    return schedule;
  }

  /** El de la institución si lo fijó; si no, `SEMESTER_END_DATE`; si no, el 15 de diciembre. */
  private getSemesterEndDate(tz: string, institutionEnd: Date | null): Date {
    if (institutionEnd) return institutionEnd;
    const raw = this.config.get<string>('config.semesterEndDate');
    if (raw) return new Date(raw);
    const year = todayIn(tz).slice(0, 4);
    return keyToDate(`${year}-12-15`);
  }

  /** Fechas (medianoche UTC) desde hoy en `tz` hasta el fin de semestre, cada 7 días. */
  private generateSessionDates(dayOfWeek: number, tz: string, institutionEnd: Date | null): Date[] {
    const semesterEnd = this.getSemesterEndDate(tz, institutionEnd);
    const dates: Date[] = [];

    const current = keyToDate(todayIn(tz));
    while (current.getUTCDay() !== dayOfWeek) {
      current.setUTCDate(current.getUTCDate() + 1);
    }

    while (current <= semesterEnd) {
      dates.push(new Date(current));
      current.setUTCDate(current.getUTCDate() + 7);
    }

    return dates;
  }

  async create(data: CreateScheduleUseCase) {
    const { groupId, dayOfWeek, startTime, endTime, institutionId } = data;

    await this.assertCanManageGroup(groupId, data.uid, data.contextRole);

    const created = await this.prisma.$transaction(async (tx) => {
      const schedule = await tx.schedule.create({
        data: { groupId, dayOfWeek, startTime, endTime, institutionId },
        select: { uid: true },
      });

      const dates = this.generateSessionDates(dayOfWeek, data.timezone, data.semesterEndDate);

      if (dates.length > 0) {
        await tx.classes.createMany({
          data: dates.map((date) => ({
            groupId,
            scheduleId: schedule.uid,
            date,
            startTime,
            endTime,
            institutionId,
          })),
        });
      }

      return schedule;
    });
    domainEvents.emit('schedule.changed', { groupId, change: 'created', actorId: data.uid });
    return created;
  }

  async getByGroup({ groupId, uid, contextRole }: ScheduleGroupQuery) {
    await this.assertCanManageGroup(groupId, uid, contextRole);
    return this.prisma.schedule.findMany({
      where: { groupId, isActive: true },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  /**
   * Borra las clases futuras del horario que no tienen historia: sin
   * asistencia, sin cancelar y sin reprogramar. "Futuras" = estrictamente
   * después de hoy en la zona de la institución; la de hoy no se toca.
   */
  private deleteUntouchedFutureClasses(
    tx: Pick<PrismaService, 'classes'>,
    scheduleId: string,
    timezone: string,
  ) {
    return tx.classes.deleteMany({
      where: {
        scheduleId,
        isActive: true,
        date: { gt: keyToDate(todayIn(timezone)) },
        cancelledAt: null,
        rescheduledFrom: null,
        attendance: { none: {} },
      },
    });
  }

  async update({
    scheduleId,
    data,
    institutionId,
    uid,
    contextRole,
    timezone,
    semesterEndDate,
  }: UpdateScheduleUseCase) {
    const { groupId } = await this.assertCanManageSchedule(scheduleId, uid, contextRole);

    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.schedule.findUniqueOrThrow({
        where: { uid: scheduleId },
      });

      const updated = await tx.schedule.update({
        where: { uid: scheduleId },
        data,
        select: {
          uid: true,
          groupId: true,
          dayOfWeek: true,
          startTime: true,
          endTime: true,
        },
      });

      await this.deleteUntouchedFutureClasses(tx, scheduleId, timezone);

      const dayOfWeek = data.dayOfWeek ?? current.dayOfWeek;
      const startTime = data.startTime ?? current.startTime;
      const endTime = data.endTime ?? current.endTime;

      // Fechas que el horario ya tiene: la `date` actual y, si la clase se
      // movió, también la original (`rescheduledFrom`), para no recrearla.
      // `Classes` no tiene unique (scheduleId, date): sin esto se duplicaba.
      const existing = await tx.classes.findMany({
        where: { scheduleId },
        select: { date: true, rescheduledFrom: true },
      });
      const taken = new Set<string>();
      for (const c of existing) {
        taken.add(dateKey(c.date));
        if (c.rescheduledFrom) taken.add(dateKey(c.rescheduledFrom));
      }

      const missing = this.generateSessionDates(dayOfWeek, timezone, semesterEndDate).filter(
        (d) => !taken.has(dateKey(d)),
      );

      if (missing.length > 0) {
        await tx.classes.createMany({
          data: missing.map((date) => ({
            groupId: updated.groupId,
            scheduleId,
            date,
            startTime,
            endTime,
            institutionId,
          })),
        });
      }

      return updated;
    });
    domainEvents.emit('schedule.changed', { groupId, change: 'updated', actorId: uid });
    return result;
  }

  async remove({
    scheduleId,
    uid,
    contextRole,
    timezone,
  }: RemoveScheduleUseCase) {
    const { groupId } = await this.assertCanManageSchedule(scheduleId, uid, contextRole);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.schedule.update({
        where: { uid: scheduleId },
        data: { isActive: false },
      });

      await this.deleteUntouchedFutureClasses(tx, scheduleId, timezone);

      return { success: true };
    });
    domainEvents.emit('schedule.changed', { groupId, change: 'removed', actorId: uid });
    return result;
  }
}
