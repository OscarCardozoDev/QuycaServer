/** Contexto que provee el guard (nunca el cliente). */
export interface ScheduleActor {
  uid: string;
  contextRole: string;
  timezone: string;
  /** Fin de semestre de la institución; null = el de `SEMESTER_END_DATE`. */
  semesterEndDate: Date | null;
}

export interface CreateScheduleUseCase extends ScheduleActor {
  groupId: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  institutionId: string;
}

export interface UpdateScheduleUseCase extends ScheduleActor {
  scheduleId: string;
  data: Partial<
    Pick<CreateScheduleUseCase, 'dayOfWeek' | 'startTime' | 'endTime'>
  >;
  institutionId: string;
}

export interface RemoveScheduleUseCase extends ScheduleActor {
  scheduleId: string;
}

export interface ScheduleGroupQuery extends ScheduleActor {
  groupId: string;
}
