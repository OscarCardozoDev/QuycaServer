export interface CreateClassUseCase {
  groupId: string;
  date: Date;
  startTime: string;
  endTime: string;
  topic?: string;
  institutionId: string;
}

export interface UpdateTopicUseCase {
  classId: string;
  topic?: string;
  review?: string;
}

export interface AttendUseCase {
  classId: string;
  userId: string;
  institutionId: string;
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

export interface CurrentClassResult {
  active: boolean;
  classId?: string;
}
