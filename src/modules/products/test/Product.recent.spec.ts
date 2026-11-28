import { readFileSync } from 'fs';
import { join } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { tenantStorage } from 'src/tenant/tenant-context';
import { ProductService } from '../Product.service';
import { RecentProductsQueryDto } from '../Product.dto';
import { RECENT_PRODUCT_SELECT } from '../Product.interface';
import { createFakeDb, FakeGroup, FakeProduct } from './fakeProductsDb';

const A = 'inst-a';
const B = 'inst-b';
const day = (n: number) => new Date(Date.UTC(2026, 10, n));

const groups: FakeGroup[] = [
  { uid: 'ga1', name: 'Óleo', institutionId: A, profesorId: 'doc', isActive: true },
  { uid: 'ga-off', name: 'Cerrado', institutionId: A, profesorId: 'doc', isActive: false },
  { uid: 'gb1', name: 'Óleo B', institutionId: B, profesorId: 'doc-b', isActive: true },
];

function product(over: Partial<FakeProduct> & { uid: string; groupId: string }): FakeProduct {
  const group = groups.find((g) => g.uid === over.groupId)!;
  return {
    name: over.uid,
    institutionId: group.institutionId,
    status: 'APPROVED',
    isActive: true,
    hiddenAt: null,
    submittedAt: null,
    createdAt: day(1),
    updatedAt: day(1),
    authors: [{ userId: 'alumno' }],
    ...over,
  };
}

const products: FakeProduct[] = [
  product({ uid: 'a-vieja', groupId: 'ga1', updatedAt: day(3) }),
  product({ uid: 'a-nueva', groupId: 'ga1', updatedAt: day(9) }),
  product({ uid: 'a-media', groupId: 'ga1', updatedAt: day(6) }),
  product({ uid: 'a-oculta', groupId: 'ga1', hiddenAt: day(8), updatedAt: day(10) }),
  product({ uid: 'a-baja', groupId: 'ga1', isActive: false, updatedAt: day(10) }),
  product({ uid: 'a-pending', groupId: 'ga1', status: 'PENDING', updatedAt: day(10) }),
  product({ uid: 'a-rejected', groupId: 'ga1', status: 'REJECTED', updatedAt: day(10) }),
  product({ uid: 'a-draft', groupId: 'ga1', status: 'DRAFT', updatedAt: day(10) }),
  product({ uid: 'a-grupo-off', groupId: 'ga-off', updatedAt: day(10) }),
  product({ uid: 'b-nueva', groupId: 'gb1', updatedAt: day(15) }),
];

const run = <T>(institutionId: string, fn: () => Promise<T>) =>
  tenantStorage.run({ institutionId, bypass: false }, fn);

describe('ProductService.getRecent — publicadas recientes de la institución activa', () => {
  let service: ProductService;
  let calls: ReturnType<typeof createFakeDb>['calls'];

  beforeEach(() => {
    const fake = createFakeDb(products, groups);
    calls = fake.calls;
    service = new ProductService(fake.db as any, {} as any);
  });

  const uids = (rows: { uid: string }[]) => rows.map((r) => r.uid);

  it('el director de A no ve obras de B, aunque B tenga la más reciente', async () => {
    const rows = await run(A, () => service.getRecent());
    expect(uids(rows)).not.toContain('b-nueva');
  });

  it('el director de B solo ve lo de B', async () => {
    expect(uids(await run(B, () => service.getRecent()))).toEqual(['b-nueva']);
  });

  it('excluye ocultas, dadas de baja, de grupos inactivos y todo lo no APPROVED', async () => {
    const rows = await run(A, () => service.getRecent());
    expect(uids(rows)).toEqual(['a-nueva', 'a-media', 'a-vieja']);
  });

  it('ordena por updatedAt descendente y respeta el limit', async () => {
    const rows = await run(A, () => service.getRecent({ limit: 2 }));
    expect(uids(rows)).toEqual(['a-nueva', 'a-media']);
  });

  it('pide el select derivado y nunca escribe institutionId en el where', async () => {
    await run(A, () => service.getRecent());
    const { args } = calls[0];
    expect(args.select).toBe(RECENT_PRODUCT_SELECT);
    expect(args.where).not.toHaveProperty('institutionId');
  });

  it('sin tenant el fake devuelve de B: los tests de arriba sí distinguen tenant', async () => {
    expect(uids(await service.getRecent())).toContain('b-nueva');
  });

  it('el service no usa runWithoutTenant ni escribe institutionId', () => {
    const src = readFileSync(join(__dirname, '..', 'Product.service.ts'), 'utf8');
    const body = src
      .slice(src.indexOf('async getRecent'), src.indexOf('async getAllByGroupPrivate'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(body).not.toMatch(/runWithoutTenant/);
    expect(body).not.toMatch(/institutionId/);
  });
});

describe('RecentProductsQueryDto', () => {
  it('limit 13 se rechaza (máx 12)', async () => {
    const dto = plainToInstance(RecentProductsQueryDto, { limit: '13' });
    expect(await validate(dto)).not.toHaveLength(0);
  });
  it('limit 12 pasa; sin limit queda en 12', async () => {
    expect(await validate(plainToInstance(RecentProductsQueryDto, { limit: '12' }))).toHaveLength(0);
    expect(plainToInstance(RecentProductsQueryDto, {}).limit).toBe(12);
  });
});
