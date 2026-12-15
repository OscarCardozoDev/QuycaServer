import { tenantStorage } from 'src/tenant/tenant-context';

/**
 * Eventos de dominio que hoy escucha el módulo de notificaciones. Un módulo
 * que dispara un aviso solo emite: no depende de `NotificationsModule`
 * (decisión "Cómo se engancha un módulo" de
 * documentacion/Raw/Planes/2026-11-13-notificaciones.md § 3).
 *
 * Reglas:
 *   - Se emite DESPUÉS del commit, nunca dentro de `$transaction`: el listener
 *     leería una fila que todavía no existe.
 *   - Las claves son los tipos del catálogo (`notification-catalog.ts`): un
 *     nombre mal escrito no compila.
 *   - El payload lleva hechos (ids, actor); el texto lo arma cada canal.
 */
export interface DomainEventMap {
  'product.submitted': { productId: string; actorId: string };
  'product.approved': { productIds: string[]; actorId: string };
  'product.rejected': { productIds: string[]; actorId: string; feedback?: string | null };
  'event.proposed': { eventId: string; actorId: string };
  'event.approved': { eventId: string; actorId: string };
  'event.rejected': { eventId: string; actorId: string; feedback?: string | null };
  'event.group_invited': { eventId: string; groupId: string; actorId: string };
  'event.invitation_answered': {
    eventId: string;
    groupId: string;
    accepted: boolean;
    actorId: string;
  };
  'event.group_joined_external': { eventId: string; groupId: string; actorId: string };
  'event.invitation_reminded': { eventId: string; groupId: string; actorId: string };
  'event.group_joined': { eventId: string; groupIds: string[]; actorId: string };
  'event.cancelled': { eventId: string; actorId: string; feedback?: string | null };
  'class.cancelled': { classId: string; actorId: string; reason: string };
  'class.cancelled_range': {
    groupId: string;
    from: string;
    to: string;
    count: number;
    reason: string;
    actorId: string;
  };
  'class.rescheduled': { classId: string; actorId: string };
  'class.restored': { classId: string; actorId: string };
  'class.special_created': { classId: string; actorId: string };

  // ─── P2 ───────────────────────────────────────────────────────────────────
  'product.hidden': { productId: string; actorId: string };
  'product.removed': { productId: string; actorId: string };
  'event.updated': { eventId: string; actorId: string; dateChanged: boolean };
  'event.group_removed': { eventId: string; groupId: string; actorId: string };
  'schedule.changed': {
    groupId: string;
    change: 'created' | 'updated' | 'removed';
    actorId: string;
  };
  'group.member_added': { userId: string; groupIds: string[]; actorId: string };
  'group.member_joined': { userId: string; groupIds: string[]; actorId: string };
  'group.member_removed': { userIds: string[]; groupId: string; actorId: string };
  'group.teacher_changed': {
    groupId: string;
    newProfesorId: string;
    oldProfesorId: string | null;
    actorId: string;
  };
  /** Sin actor: el controlador no lo pasa y quien invita nunca es el invitado. */
  'institution.invited': { toEmail: string; actorId?: string };
  'institution.invitation_answered': { accepted: boolean; actorId: string };
  'institution.registered': { actorId?: string };
  'institution.reviewed': { status: 'APPROVED' | 'SUSPENDED'; actorId?: string };
  'membership.deactivated': { userId: string; actorId?: string };
  'membership.reactivated': { userId: string; actorId?: string };
  'venue.booking_requested': { bookingId: string; actorId: string };
  'venue.booking_accepted': { bookingId: string; actorId: string };
  'venue.booking_rejected': { bookingId: string; actorId: string };
  /** Sin actor: lo dispara el trabajador de vencimiento. */
  'venue.booking_expired': { bookingId: string };
  /** `by`: quién canceló; el aviso va a la otra parte. */
  'venue.booking_cancelled': { bookingId: string; actorId: string; by: 'requester' | 'manager' };
  'lesson.submitted': { lessonId: string; actorId: string };
  'lesson.reviewed': {
    lessonId: string;
    approved: boolean;
    feedback?: string | null;
    actorId: string;
  };
}

export type DomainEventName = keyof DomainEventMap;

/** Lo que recibe el listener: el evento y la institución activa del request. */
export interface DomainEvent<K extends DomainEventName = DomainEventName> {
  name: K;
  payload: DomainEventMap[K];
  institutionId: string | null;
}

type Listener = (event: DomainEvent) => void;

/**
 * Emisor en proceso. Compra desacople, no escalabilidad: eso lo da el bus de
 * notificaciones. Singleton de módulo y no provider de Nest a propósito: así
 * los specs de los services que emiten no tienen que proveerlo (sin listener,
 * `emit` no hace nada).
 */
class DomainEvents {
  private listener: Listener | null = null;

  /** Un solo listener: el del módulo de notificaciones. */
  listen(listener: Listener) {
    this.listener = listener;
  }

  /**
   * Toma la institución del contexto del request en el momento de emitir: el
   * listener corre en la misma cadena async y hereda el tenant, pero el id
   * queda fijado acá por si la resolución se demora. Las rutas sin tenant
   * (bootstrap, plataforma) la pasan explícita.
   */
  emit<K extends DomainEventName>(
    name: K,
    payload: DomainEventMap[K],
    institutionId: string | null = tenantStorage.getStore()?.institutionId ?? null,
  ) {
    this.listener?.({ name, payload, institutionId } as DomainEvent);
  }
}

export const domainEvents = new DomainEvents();
