import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { AuditReadService, PAGE_SIZE } from '../audit-read.service';
import { AuditEventsQueryDto, PlatformAuditEventsQueryDto } from '../Audit.dto';
import type { MongoAuditSink } from '../mongo-audit.sink';
import { can, PLATFORM_PERMISSIONS } from 'src/permissions/permissions';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function doc(i: number, institutionId: string) {
  return {
    _id: `0190000${i}`,
    schemaVersion: 1,
    occurredAt: new Date(Date.UTC(2026, 11, 17, 12, 0, i)),
    institution: {
      id: institutionId,
      name: institutionId === A ? 'Uno' : 'Dos',
    },
    actor: {
      userId: 'u1',
      name: 'Ana',
      role: 'director',
      roleScope: 'institution',
    },
    action: {
      category: 'update',
      summary: 'Editar',
      method: 'PATCH',
      route: '/x',
    },
    target: { type: null, id: null, label: null },
    outcome: { statusCode: 200 },
    client: { ip: '10.0.0.1', userAgent: 'jest' },
  };
}

/** Colección falsa: aplica el filtro de institución como lo haría MongoDB y guarda cada filtro. */
function setup() {
  const docs = [
    ...Array.from({ length: 30 }, (_, i) => doc(i, A)),
    ...Array.from({ length: 30 }, (_, i) => doc(i, B)),
  ];
  const filters: Record<string, unknown>[] = [];
  const collection = {
    find: (filter: Record<string, unknown>) => {
      filters.push(filter);
      const inst = filter['institution.id'];
      const rows = docs.filter(
        (d) => inst === undefined || d.institution.id === inst,
      );
      const cursor = {
        sort: () => cursor,
        limit: (n: number) => ({
          toArray: () => Promise.resolve(rows.slice(0, n)),
        }),
      };
      return cursor;
    },
    countDocuments: (filter: Record<string, unknown>) =>
      Promise.resolve(
        docs.filter(
          (d) =>
            filter['institution.id'] === undefined ||
            d.institution.id === filter['institution.id'],
        ).length,
      ),
  };
  const mongo = {
    db: () => ({ collection: () => collection }),
  } as unknown as MongoAuditSink;
  const prisma = {
    credentials: {
      findUnique: () => Promise.resolve({ uid: 'u-b' }),
    },
  };
  return { read: new AuditReadService(mongo, prisma as never), filters };
}

describe('Aislamiento de la vista del director (RNF-AUD-05)', () => {
  it('el director de A nunca recibe registros de B, con cualquier filtro', async () => {
    const { read, filters } = setup();
    const queries: AuditEventsQueryDto[] = [
      {},
      { q: 'Ana' },
      { userId: 'u1', category: 'update' },
      { from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' },
      { q: 'ana@x.com' },
    ];
    for (const query of queries) {
      const page = await read.listForInstitution(A, query);
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.every((e) => e.institution.id === A)).toBe(true);
    }
    expect(filters.every((f) => f['institution.id'] === A)).toBe(true);
  });

  it('la respuesta del director no incluye la IP', async () => {
    const { read } = setup();
    const page = await read.listForInstitution(A, {});
    expect(page.items.every((e) => !('ip' in e.client))).toBe(true);
    expect(page.items[0].client.userAgent).toBe('jest');
  });

  it(`página de ${PAGE_SIZE} con cursor`, async () => {
    const { read } = setup();
    const page = await read.listForInstitution(A, {});
    expect(page.items).toHaveLength(PAGE_SIZE);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.total).toBe(30);
  });

  it('sin institución no hay consulta posible', async () => {
    const { read } = setup();
    await expect(read.listForInstitution('', {})).rejects.toThrow();
  });

  it('el equipo de Quyca ve todas las instituciones y la IP', async () => {
    const { read } = setup();
    const page = await read.listAll({});
    expect(page.items[0].client.ip).toBe('10.0.0.1');
  });
});

describe('La query del director no elige institución', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('institutionId o ip en GET /audit/events responden 400', async () => {
    for (const extra of [{ institutionId: B }, { ip: '10.0.0.1' }]) {
      await expect(
        pipe.transform(extra, { type: 'query', metatype: AuditEventsQueryDto }),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it('la plataforma sí los acepta', async () => {
    await expect(
      pipe.transform(
        { institutionId: B, ip: '10.0.0.1' },
        { type: 'query', metatype: PlatformAuditEventsQueryDto },
      ),
    ).resolves.toMatchObject({ institutionId: B });
  });
});

describe('Quién ve la auditoría', () => {
  it('solo el director tiene audit.view; el subdirector no', () => {
    expect(can('director', 'audit.view')).toBe(true);
    for (const role of [
      'subdirector',
      'institutional',
      'independent',
      'student',
      'self-taught',
    ]) {
      expect(can(role, 'audit.view')).toBe(false);
    }
  });

  it('platform.audit: quyca_admin y quyca_manager, no el curador', () => {
    expect([...PLATFORM_PERMISSIONS['platform.audit']].sort()).toEqual([
      'quyca_admin',
      'quyca_manager',
    ]);
  });
});
