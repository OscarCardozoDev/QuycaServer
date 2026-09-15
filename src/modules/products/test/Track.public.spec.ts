import { tenantStorage } from 'src/tenant/tenant-context';
import { ReleaseType } from 'src/generated/prisma/client';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Fase 6, tarea 6.2 — `GET /tracks/public`, guarda G9. Dos cosas opuestas,
 * las dos obligatorias:
 *
 * - Pública: `Track` está en SCOPED_MODELS (G1), así que sin
 *   `runWithoutTenant()` un visitante anónimo se lleva un 403 cerrado.
 * - Filtra `product: { status: 'APPROVED', isActive: true }` en el `where`:
 *   sin esto es obsidian/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md
 *   otra vez, ahora publicando audio y letra de obra sin aprobar.
 */
describe('TrackService.getPublicTracks — GET /tracks/public (guarda G9)', () => {
  let service: TrackService;
  let prisma: any;
  let seenBypass: boolean | undefined;

  beforeEach(() => {
    seenBypass = undefined;
    prisma = {
      track: {
        // Emula PrismaPromise: lazy, no ejecuta hasta el await.
        findMany: jest.fn(() => ({
          then(onFulfilled: (v: unknown[]) => unknown) {
            seenBypass = tenantStorage.getStore()?.bypass;
            return Promise.resolve([]).then(onFulfilled);
          },
        })),
      },
    };
    const productService = new ProductService(prisma, {} as any);
    service = new TrackService(
      prisma as unknown as PrismaService,
      productService,
    );
  });

  it('corre con bypass activo — pública, sin tenant resuelto', async () => {
    await tenantStorage.run(
      { institutionId: null, bypass: false },
      async () => {
        await service.getPublicTracks();
      },
    );
    expect(seenBypass).toBe(true);
  });

  it('funciona sin sesión — sin store de tenant en absoluto (criterio 6)', async () => {
    await expect(service.getPublicTracks()).resolves.toEqual([]);
  });

  it('no deja el bypass activo en el store externo', async () => {
    const store = { institutionId: null as string | null, bypass: false };
    await tenantStorage.run(store, async () => {
      await service.getPublicTracks();
    });
    expect(store.bypass).toBe(false);
  });

  const whereDe = (mock: jest.Mock) => mock.mock.calls[0][0].where;

  it('filtra product APPROVED + isActive en el where — nunca DRAFT/PENDING/REJECTED (criterio 5)', async () => {
    await service.getPublicTracks();

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: { status: 'APPROVED', isActive: true },
    });
  });

  it('sin releaseType no manda esa clave dentro de product', async () => {
    await service.getPublicTracks();

    expect(whereDe(prisma.track.findMany).product).not.toHaveProperty(
      'releaseType',
    );
  });

  it('con releaseType=ALBUM filtra solo ese tipo de lanzamiento, sin perder APPROVED/isActive', async () => {
    await service.getPublicTracks({ releaseType: ReleaseType.ALBUM });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: {
        status: 'APPROVED',
        isActive: true,
        releaseType: ReleaseType.ALBUM,
      },
    });
  });

  it('pagina con page/limit', async () => {
    await service.getPublicTracks({ page: 2, limit: 5 });

    expect(prisma.track.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 5, take: 5 }),
    );
  });
});
