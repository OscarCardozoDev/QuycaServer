import { readFileSync } from 'fs';
import { join } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { tenantStorage } from 'src/tenant/tenant-context';
import { ProductService } from '../Product.service';
import { ReviewQueueQueryDto } from '../Product.dto';
import { REVIEW_QUEUE_SELECT } from '../Product.interface';
import { createFakeDb, FakeGroup, FakeProduct } from './fakeProductsDb';

const A = 'inst-a';
const B = 'inst-b';
const day = (n: number) => new Date(Date.UTC(2026, 10, n));

const groups: FakeGroup[] = [
  { uid: 'ga1', name: 'Óleo', institutionId: A, profesorId: 'doc-a', isActive: true },
  { uid: 'ga2', name: 'Acuarela', institutionId: A, profesorId: 'otro-doc', isActive: true },
  { uid: 'ga3', name: 'Grabado', institutionId: A, profesorId: 'doc-a', isActive: true },
  { uid: 'gb1', name: 'Óleo B', institutionId: B, profesorId: 'doc-a', isActive: true },
];

function product(over: Partial<FakeProduct> & { uid: string; groupId: string }): FakeProduct {
  const group = groups.find((g) => g.uid === over.groupId)!;
  return {
    name: over.uid,
    institutionId: group.institutionId,
    status: 'PENDING',
    isActive: true,
    hiddenAt: null,
    submittedAt: day(10),
    createdAt: day(1),
    updatedAt: day(1),
    authors: [{ userId: 'alumno' }],
    ...over,
  };
}

const products: FakeProduct[] = [
  product({ uid: 'p-nueva', groupId: 'ga1', submittedAt: day(20) }),
  product({ uid: 'p-vieja', groupId: 'ga1', submittedAt: day(5) }),
  product({ uid: 'p-sin-fecha', groupId: 'ga3', submittedAt: null, createdAt: day(2) }),
  product({ uid: 'p-otro-grupo', groupId: 'ga2' }), // grupo que doc-a NO enseña
  product({ uid: 'p-propia', groupId: 'ga1', authors: [{ userId: 'doc-a' }] }),
  product({ uid: 'p-draft', groupId: 'ga1', status: 'DRAFT' }),
  product({ uid: 'p-aprobada', groupId: 'ga1', status: 'APPROVED' }),
  product({ uid: 'p-baja', groupId: 'ga1', isActive: false }),
  product({ uid: 'p-de-B', groupId: 'gb1' }), // mismo docente uid, otra institución
];

const run = <T>(institutionId: string, fn: () => Promise<T>) =>
  tenantStorage.run({ institutionId, bypass: false }, fn);

const DOCENTE = { uid: 'doc-a', contextRole: 'institutional' };
const CURADOR = { uid: 'cur', contextRole: 'quyca_curator' };

describe('ProductService.getReviewQueue — aislamiento y alcance', () => {
  let service: ProductService;
  let calls: ReturnType<typeof createFakeDb>['calls'];

  beforeEach(() => {
    const fake = createFakeDb(products, groups);
    calls = fake.calls;
    service = new ProductService(fake.db as any, {} as any);
  });

  const uids = (r: { items: { uid: string }[] }) => r.items.map((i) => i.uid);

  it('el docente de A no recibe obras de B aunque sea profesor de un grupo de B', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE));
    expect(uids(r)).not.toContain('p-de-B');
    expect(r.byGroup.map((g) => g.groupId)).not.toContain('gb1');
  });

  it('el mismo docente en B solo ve lo de B', async () => {
    const r = await run(B, () => service.getReviewQueue(DOCENTE));
    expect(uids(r)).toEqual(['p-de-B']);
  });

  it('el docente no recibe obras de grupos que no enseña', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE));
    expect(uids(r)).not.toContain('p-otro-grupo');
  });

  it('no recibe sus propias obras, borradores, aprobadas ni dadas de baja', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE));
    expect(uids(r).sort()).toEqual(['p-nueva', 'p-sin-fecha', 'p-vieja']);
  });

  it('ordena por submittedAt ascendente y deja las sin fecha al final', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE));
    expect(uids(r)).toEqual(['p-vieja', 'p-nueva', 'p-sin-fecha']);
  });

  it('total y byGroup cuentan toda la cola del alcance, con nombre de grupo', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE));
    expect(r.total).toBe(3);
    expect(r.byGroup).toEqual([
      { groupId: 'ga1', groupName: 'Óleo', count: 2 },
      { groupId: 'ga3', groupName: 'Grabado', count: 1 },
    ]);
  });

  it('limit recorta la lista pero no total ni byGroup', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE, { limit: 1 }));
    expect(uids(r)).toEqual(['p-vieja']);
    expect(r.total).toBe(3);
  });

  it('groupId filtra la lista pero no total ni byGroup', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE, { groupId: 'ga3' }));
    expect(uids(r)).toEqual(['p-sin-fecha']);
    expect(r.total).toBe(3);
    expect(r.byGroup).toHaveLength(2);
  });

  it('un groupId de otra institución no devuelve nada', async () => {
    const r = await run(A, () => service.getReviewQueue(DOCENTE, { groupId: 'gb1' }));
    expect(r.items).toEqual([]);
  });

  it('el curador (products.review.all) ve todo su tenant, sin recorte por grupo (la obra de otro autor, aunque sea docente)', async () => {
    const r = await run(A, () => service.getReviewQueue(CURADOR));
    expect(uids(r).sort()).toEqual(['p-nueva', 'p-otro-grupo', 'p-propia', 'p-sin-fecha', 'p-vieja']);
    expect(uids(r)).not.toContain('p-de-B');
  });

  it('pide el select derivado y nunca escribe institutionId en el where', async () => {
    await run(A, () => service.getReviewQueue(DOCENTE));
    const find = calls.find((c) => c.op === 'findMany')!.args;
    expect(find.select).toBe(REVIEW_QUEUE_SELECT);
    for (const c of calls) expect(c.args.where).not.toHaveProperty('institutionId');
  });

  it('sin tenant resuelto no hay aislamiento que probar: el fake devolvería todo', async () => {
    // Contraste: confirma que el fake sí distingue tenant (los tests de arriba
    // no pasan por casualidad).
    const r = await service.getReviewQueue(CURADOR);
    expect(uids(r)).toContain('p-de-B');
  });

  it('el service no usa runWithoutTenant ni escribe institutionId', () => {
    const src = readFileSync(join(__dirname, '..', 'Product.service.ts'), 'utf8');
    const body = src
      .slice(src.indexOf('async getReviewQueue'), src.indexOf('async getAllByGroupPrivate'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(body).not.toMatch(/runWithoutTenant/);
    expect(body).not.toMatch(/institutionId/);
  });
});

describe('ReviewQueueQueryDto', () => {
  const check = (plain: object) =>
    validate(plainToInstance(ReviewQueueQueryDto, plain));

  it('limit 21 se rechaza (máx 20)', async () => {
    expect(await check({ limit: '21' })).not.toHaveLength(0);
  });
  it('limit 0 se rechaza', async () => {
    expect(await check({ limit: '0' })).not.toHaveLength(0);
  });
  it('limit 20 pasa y llega como número desde el query string', async () => {
    const dto = plainToInstance(ReviewQueueQueryDto, { limit: '20' });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.limit).toBe(20);
  });
  it('sin limit queda en 20 por defecto', () => {
    expect(plainToInstance(ReviewQueueQueryDto, {}).limit).toBe(20);
  });
  it('groupId debe ser UUID', async () => {
    expect(await check({ groupId: 'no-es-uuid' })).not.toHaveLength(0);
  });
});
