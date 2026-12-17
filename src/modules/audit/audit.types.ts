// Documentos de la base `quyca_audit`. Plan § 5.1:
// documentacion/Raw/Planes/2026-12-16-trazabilidad-de-cambios.md

export type AuditCategory = 'create' | 'update' | 'delete';
export type AuditMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface AuditTarget {
  type: string | null;
  id: string | null;
  label: string | null;
}

/** Colección `audit_events`: un cambio hecho por una persona. */
export interface AuditEvent {
  _id: string; // UUID v7: el reenvío desde Postgres es idempotente
  schemaVersion: 1;
  occurredAt: Date;
  institution: { id: string | null; name: string | null };
  actor: {
    userId: string | null;
    name: string | null;
    role: string | null;
    roleScope: 'institution' | 'platform' | null;
  };
  action: {
    category: AuditCategory;
    summary: string;
    method: AuditMethod;
    route: string;
  };
  target: AuditTarget;
  outcome: { statusCode: number };
  client: { ip: string | null; userAgent: string | null };
}

export type AuthEventKind =
  | 'login'
  | 'logout'
  | 'login_failed'
  | 'password_code_requested'
  | 'password_changed'
  | 'password_code_failed';

export type AuthEventReason =
  | 'wrong_password'
  | 'account_disabled'
  | 'rate_limited'
  | 'wrong_code'
  | 'expired_code';

/** Colección `auth_events`: sesión y contraseña. Los fallos se agrupan. */
export interface AuthEvent {
  _id: string; // UUID v7, o la llave del grupo
  schemaVersion: 1;
  kind: AuthEventKind;
  account: {
    userId: string;
    email: string;
    name: string | null;
    role: string | null;
  };
  institutionIds: string[];
  client: { ip: string | null; userAgent: string | null };
  firstAt: Date;
  lastAt: Date;
  attempts: number;
  reasons: Partial<Record<AuthEventReason, number>>;
}

export type AuditCollection = 'audit_events' | 'auth_events';

/**
 * Una escritura pendiente. `insert` inserta el documento; `group` suma un
 * intento al grupo de fallos (crea el documento la primera vez).
 */
export type PendingWrite =
  | { collection: 'audit_events'; op: 'insert'; doc: AuditEvent }
  | { collection: 'auth_events'; op: 'insert'; doc: AuthEvent }
  | {
      collection: 'auth_events';
      op: 'group';
      doc: AuthEvent;
      reason: AuthEventReason;
    };

/** Lo mínimo que el registro necesita del request. */
export interface AuditClient {
  ip: string | null;
  userAgent: string | null;
}
