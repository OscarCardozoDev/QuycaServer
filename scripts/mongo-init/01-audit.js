// Base `quyca_audit`: colecciones, índices, rol y usuario de la aplicación.
// Plan: documentacion/Raw/Planes/2026-12-16-trazabilidad-de-cambios.md § 5.1 y § 5.7.
//
// Corre solo la primera vez que arranca el contenedor `mongo` (montado en
// /docker-entrypoint-initdb.d), como el usuario root. Es idempotente: para
// aplicar un índice nuevo sobre un volumen que ya existe,
//   bun run audit:indexes            (dev; en pruebas, el mismo comando con quyca_mongo_test)
//
// El usuario de la aplicación no borra nada y no modifica `audit_events`
// (RNF-AUD-04): `update` en `auth_events` existe solo para agrupar intentos.
const audit = db.getSiblingDB('quyca_audit');

for (const name of ['audit_events', 'auth_events']) {
  if (!audit.getCollectionNames().includes(name)) audit.createCollection(name);
}

audit.audit_events.createIndexes([
  { 'institution.id': 1, occurredAt: -1, _id: -1 },
  { occurredAt: -1, _id: -1 },
  { 'actor.userId': 1, occurredAt: -1 },
  { 'client.ip': 1, occurredAt: -1 },
]);
audit.auth_events.createIndexes([
  { lastAt: -1, _id: -1 },
  { institutionIds: 1, lastAt: -1 },
  { 'client.ip': 1, lastAt: -1 },
]);

const privileges = [
  { resource: { db: 'quyca_audit', collection: 'audit_events' }, actions: ['insert', 'find'] },
  { resource: { db: 'quyca_audit', collection: 'auth_events' }, actions: ['insert', 'find', 'update'] },
];
if (audit.getRole('quycaAuditWriter')) audit.updateRole('quycaAuditWriter', { privileges, roles: [] });
else audit.createRole({ role: 'quycaAuditWriter', privileges, roles: [] });

const pwd = process.env.AUDIT_APP_PASSWORD;
if (!pwd) throw new Error('Falta AUDIT_APP_PASSWORD');
if (audit.getUser('quyca_audit_app')) audit.updateUser('quyca_audit_app', { pwd, roles: ['quycaAuditWriter'] });
else audit.createUser({ user: 'quyca_audit_app', pwd, roles: ['quycaAuditWriter'] });

print('quyca_audit lista: colecciones, índices, quycaAuditWriter y quyca_audit_app');
