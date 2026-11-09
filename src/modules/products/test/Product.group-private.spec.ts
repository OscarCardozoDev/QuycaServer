import { tenantStorage } from 'src/tenant/tenant-context';
import { ProductService } from '../Product.service';

const GROUP = 'g-artes';
const DIRECTOR = { uid: 'dir', contextRole: 'director' };

describe('ProductService — la lectura privada por grupo no lleva bypass', () => {
  let service: ProductService;
  let prismaMock: any;
  let seenBypass: boolean | undefined;

  beforeEach(() => {
    seenBypass = undefined;
    prismaMock = {
      products: {
        // Emula PrismaPromise: lazy, no ejecuta hasta el await. Solo así se
        // puede capturar el store vigente en el momento en que la consulta
        // efectivamente corre (ver tenant-context.ts).
        findMany: jest.fn(() => ({
          then(onFulfilled: (v: unknown[]) => unknown) {
            seenBypass = tenantStorage.getStore()?.bypass;
            return Promise.resolve([]).then(onFulfilled);
          },
        })),
      },
    };
    service = new ProductService(prismaMock as any, {} as any);
  });

  // El test que importa: si alguien copia y pega el metodo publico, el
  // runWithoutTenant se cuela y este assert lo caza. Se comprueba por el
  // efecto observable — que la consulta corre SIN store de bypass, dejando
  // que la extensión inyecte el institutionId — no por espiar la función.
  it('corre sin bypass activo, a diferencia del método público', async () => {
    const store = { institutionId: 'inst-1', bypass: false };
    await tenantStorage.run(store, async () => {
      await service.getAllByGroupPrivate(GROUP, DIRECTOR, {});
    });

    expect(seenBypass).toBe(false);
  });

  it('consulta por groupId, dejando que la extensión agregue el institutionId', async () => {
    await service.getAllByGroupPrivate(GROUP, DIRECTOR, {});

    expect(prismaMock.products.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { groupId: GROUP, status: { not: 'DRAFT' }, isActive: true },
      }),
    );
  });

  // Fase 7, tarea 7.1 — el borrador ajeno no es asunto del grupo: solo su
  // propio autor lo ve, en GET /products/mine.
  it('excluye DRAFT del where — el borrador de otra persona no es asunto del grupo', async () => {
    await service.getAllByGroupPrivate(GROUP, DIRECTOR, {});

    const { where } = prismaMock.products.findMany.mock.calls[0][0];
    expect(where.status).toEqual({ not: 'DRAFT' });
  });

  // Tarea 0.1 — el dashboard del grupo necesita mediaKinds/metadataSchema de
  // su categoría sin volver a ramificar por slug.
  it('pide mediaKinds y metadataSchema de la categoría del grupo', async () => {
    await service.getAllByGroupPrivate(GROUP, DIRECTOR, {});

    const { include } = prismaMock.products.findMany.mock.calls[0][0];
    expect(include.group.select.groupCategory.select).toEqual(
      expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
    );
  });

  it('pendientes y rechazadas solo para el docente a cargo; el resto ve lo publicado (AB#63)', async () => {
    for (const contextRole of ['institutional', 'student']) {
      prismaMock.products.findMany.mockClear();
      await service.getAllByGroupPrivate(GROUP, { uid: 'u1', contextRole }, {});

      const { where } = prismaMock.products.findMany.mock.calls[0][0];
      expect(where.OR).toEqual([
        { group: { profesorId: 'u1' } },
        { status: 'APPROVED', isActive: true, hiddenAt: null },
      ]);
    }
  });

  // Antes acá se afirmaba que la lectura pública `getAllByGroup` seguía viva.
  // Se borró el 2026-08-24: era el mismo `where: { groupId }` con
  // `runWithoutTenant()` y sin guards en el controller, o sea las obras PENDING
  // y REJECTED de cualquier grupo servidas sin sesión.
  it('ya no existe una lectura de grupo que saltee el tenant', () => {
    expect((service as any).getAllByGroup).toBeUndefined();
  });
});
