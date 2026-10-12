/**
 * Contexto que provee el guard (nunca el cliente): quién llama, con qué rol y
 * en qué zona horaria vive la institución activa.
 */
export interface ClassActor {
  uid: string;
  contextRole: string;
  timezone: string;
}

export interface CreateClassUseCase extends ClassActor {
  groupId: string;
  date: Date;
  startTime: string;
  endTime: string;
  topic?: string;
  institutionId: string;
}

export interface UpdateTopicUseCase extends ClassActor {
  classId: string;
  topic?: string;
  review?: string;
}

export interface AttendUseCase {
  classId: string;
  userId: string;
  institutionId: string;
  timezone: string;
}

/** Rango del DTO + contexto del guard (uid, rol): el cliente no lo manda. */
export interface CalendarQuery {
  from: string;
  to: string;
  uid: string;
  contextRole: string;
}

export interface AttendanceSummaryQuery {
  uid: string;
  contextRole: string;
}

/** Campos calculados (`rate`): no es columna de ninguna tabla. */
export interface AttendanceSummaryRow {
  groupId: string;
  name: string;
  held: number;
  rate: number | null;
}

export interface CurrentClassQuery {
  groupId: string;
  uid: string;
  timezone: string;
}

export interface CurrentClassResult {
  active: boolean;
  classId?: string;
  /** Cuándo registró asistencia el usuario de la sesión; null si no lo hizo. */
  attendedAt?: string | null;
}

export interface GroupClassesQuery extends ClassActor {
  groupId: string;
}

export interface ClassRef extends ClassActor {
  classId: string;
}

export interface CancelClassUseCase extends ClassRef {
  reason: string;
}

export interface RescheduleClassUseCase extends ClassRef {
  /** YYYY-MM-DD (convertido a medianoche UTC en el service). */
  date: string;
  startTime: string;
  endTime: string;
}

export interface CancelRangeUseCase extends ClassActor {
  groupId: string;
  from: string;
  to: string;
  reason: string;
}

export interface RemoveAttendanceUseCase extends ClassRef {
  attendanceId: string;
}

export interface CancelRangeResult {
  cancelled: number;
  skipped: { uid: string; date: string; reason: 'has-attendance' }[];
}
