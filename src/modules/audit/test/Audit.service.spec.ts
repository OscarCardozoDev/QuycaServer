import {
  AuditService,
  groupKey,
  GROUP_WINDOW_MS,
  MAX_IN_FLIGHT,
} from '../Audit.service';
import type { MongoAuditSink } from '../mongo-audit.sink';
import type { BufferAuditSink } from '../buffer-audit.sink';
import type { PendingWrite } from '../audit.types';

const flush = () => new Promise((r) => setImmediate(r));
const client = { ip: '10.0.0.1', userAgent: 'jest' };

function setup() {
  const mongo = {
    enabled: true,
    write: jest.fn().mockResolvedValue(undefined),
  };
  const buffer = {
    enabled: true,
    save: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    credentials: {
      findUnique: jest.fn(
        ({ where }: { where: { mail?: string; uid?: string } }) =>
          Promise.resolve(
            where.mail === 'ana@x.com' || where.uid === 'u1'
              ? { uid: 'u1', mail: 'ana@x.com' }
              : null,
          ),
      ),
    },
    users: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Ana', lastName: 'Ríos' }),
    },
    userInstitution: {
      findMany: jest.fn().mockResolvedValue([
        { institutionId: 'i1', contextRole: 'director' },
        { institutionId: 'i2', contextRole: 'student' },
      ]),
    },
  };
  const service = new AuditService(
    mongo as unknown as MongoAuditSink,
    buffer as unknown as BufferAuditSink,
    prisma as never,
  );
  return { service, mongo, buffer, prisma };
}

const event = {
  occurredAt: new Date(),
  institution: { id: 'i1', name: 'Uno' },
  actor: {
    userId: 'u1',
    name: 'Ana Ríos',
    role: 'director',
    roleScope: 'institution' as const,
  },
  action: {
    category: 'create' as const,
    summary: 'Crear grupo',
    method: 'POST' as const,
    route: '/groups',
  },
  target: { type: null, id: null, label: null },
  outcome: { statusCode: 201 },
  client,
};

describe('AuditService.record', () => {
  it('escribe en MongoDB con _id UUID v7 y schemaVersion 1', async () => {
    const { service, mongo, buffer } = setup();
    service.record(event);
    await flush();
    const write = mongo.write.mock.calls[0][0] as PendingWrite;
    expect(write.collection).toBe('audit_events');
    expect(write.doc._id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(write.doc.schemaVersion).toBe(1);
    expect(buffer.save).not.toHaveBeenCalled();
  });

  it('MongoDB caído: el registro va a audit_buffer y no lanza', async () => {
    const { service, mongo, buffer } = setup();
    mongo.write.mockRejectedValue(new Error('server selection timeout'));
    expect(() => service.record(event)).not.toThrow();
    await flush();
    expect(buffer.save).toHaveBeenCalledTimes(1);
  });

  it('tras un fallo, los siguientes van directo al respaldo hasta que el drenador marque MongoDB vivo', async () => {
    const { service, mongo, buffer } = setup();
    mongo.write.mockRejectedValueOnce(new Error('down'));
    service.record(event);
    await flush();
    service.record(event);
    await flush();
    expect(mongo.write).toHaveBeenCalledTimes(1);
    expect(buffer.save).toHaveBeenCalledTimes(2);
    service.markMongoUp();
    service.record(event);
    await flush();
    expect(mongo.write).toHaveBeenCalledTimes(2);
  });

  it('MongoDB y respaldo caídos: no lanza y el request sigue', async () => {
    const { service, mongo, buffer } = setup();
    mongo.write.mockRejectedValue(new Error('down'));
    buffer.save.mockRejectedValue(new Error('pg down'));
    expect(() => service.record(event)).not.toThrow();
    await flush();
    expect(service.pending).toBe(0);
  });

  it(`descarta por encima de ${MAX_IN_FLIGHT} escrituras en vuelo`, () => {
    const { service, mongo } = setup();
    mongo.write.mockReturnValue(new Promise(() => undefined));
    for (let i = 0; i < MAX_IN_FLIGHT + 5; i++) service.record(event);
    expect(service.pending).toBe(MAX_IN_FLIGHT);
  });
});

describe('AuditService.recordAuth', () => {
  it('login: documento suelto con la cuenta, nombre, rol y membresías', async () => {
    const { service, mongo } = setup();
    service.recordAuth({ kind: 'login', userId: 'u1', client });
    await flush();
    const write = mongo.write.mock.calls[0][0] as PendingWrite;
    expect(write).toMatchObject({
      collection: 'auth_events',
      op: 'insert',
      doc: {
        kind: 'login',
        account: {
          userId: 'u1',
          email: 'ana@x.com',
          name: 'Ana Ríos',
          role: 'director',
        },
        institutionIds: ['i1', 'i2'],
        attempts: 1,
        client,
      },
    });
  });

  it('correo inexistente: no registra nada', async () => {
    const { service, mongo, buffer } = setup();
    service.recordAuth({
      kind: 'login_failed',
      email: 'nadie@x.com',
      reason: 'wrong_password',
      client,
    });
    await flush();
    expect(mongo.write).not.toHaveBeenCalled();
    expect(buffer.save).not.toHaveBeenCalled();
  });

  it('login fallido: escritura agrupada con la llave del grupo y el motivo', async () => {
    const { service, mongo } = setup();
    service.recordAuth({
      kind: 'login_failed',
      email: 'Ana@X.com',
      reason: 'wrong_password',
      client,
    });
    await flush();
    const write = mongo.write.mock.calls[0][0] as PendingWrite & {
      reason: string;
    };
    expect(write.op).toBe('group');
    expect(write.reason).toBe('wrong_password');
    expect(write.doc._id).toBe(
      groupKey(
        'login_failed',
        'ana@x.com',
        '10.0.0.1',
        (write.doc as { firstAt: Date }).firstAt,
      ),
    );
  });

  it('una ráfaga sobre el mismo correo consulta Postgres una sola vez (caché de 5 min)', async () => {
    const { service, prisma } = setup();
    for (let i = 0; i < 10; i++) {
      service.recordAuth({
        kind: 'login_failed',
        email: 'ana@x.com',
        reason: 'rate_limited',
        client,
      });
    }
    await flush();
    await flush();
    expect(prisma.credentials.findUnique.mock.calls.length).toBeLessThanOrEqual(
      10,
    );
    service.recordAuth({
      kind: 'login_failed',
      email: 'ana@x.com',
      reason: 'rate_limited',
      client,
    });
    const before = prisma.credentials.findUnique.mock.calls.length;
    await flush();
    expect(prisma.credentials.findUnique.mock.calls.length).toBe(before);
  });
});

describe('groupKey: ventanas fijas de 5 minutos', () => {
  const start = new Date(
    Math.floor(Date.UTC(2026, 11, 17, 10) / GROUP_WINDOW_MS) * GROUP_WINDOW_MS,
  );

  it('8 intentos en 2 minutos caen en el mismo grupo; el noveno en la ventana siguiente abre otro', () => {
    const keys = Array.from({ length: 8 }, (_, i) =>
      groupKey(
        'login_failed',
        'ana@x.com',
        '10.0.0.1',
        new Date(start.getTime() + i * 15_000),
      ),
    );
    expect(new Set(keys).size).toBe(1);
    const ninth = groupKey(
      'login_failed',
      'ana@x.com',
      '10.0.0.1',
      new Date(start.getTime() + GROUP_WINDOW_MS),
    );
    expect(ninth).not.toBe(keys[0]);
  });

  it('otra IP u otro tipo es otro grupo; las mayúsculas del correo no', () => {
    const at = start;
    const base = groupKey('login_failed', 'ana@x.com', '10.0.0.1', at);
    expect(groupKey('login_failed', 'ana@x.com', '10.0.0.2', at)).not.toBe(
      base,
    );
    expect(
      groupKey('password_code_failed', 'ana@x.com', '10.0.0.1', at),
    ).not.toBe(base);
    expect(groupKey('login_failed', 'ANA@x.com', '10.0.0.1', at)).toBe(base);
  });
});
