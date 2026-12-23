-- Respaldo de la auditoría cuando MongoDB no responde (§ 5.3 del plan
-- documentacion/Raw/Planes/2026-12-16-trazabilidad-de-cambios.md).
-- Prisma no lo ve: el esquema no está en schema.prisma.
--
--   psql -v pwd="'<contraseña>'" -f scripts/audit-buffer.sql <base>
--
-- Idempotente: también fija la contraseña del rol.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quyca_audit_buffer') THEN
    CREATE ROLE quyca_audit_buffer LOGIN;
  END IF;
END $$;
ALTER ROLE quyca_audit_buffer PASSWORD :pwd;

CREATE SCHEMA IF NOT EXISTS audit_buffer;
CREATE TABLE IF NOT EXISTS audit_buffer.pending_event (
  id          uuid PRIMARY KEY,
  collection  text NOT NULL CHECK (collection IN ('audit_events', 'auth_events')),
  op          text NOT NULL CHECK (op IN ('insert', 'group')),
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT USAGE ON SCHEMA audit_buffer TO quyca_audit_buffer;
GRANT SELECT, INSERT, DELETE ON audit_buffer.pending_event TO quyca_audit_buffer;
