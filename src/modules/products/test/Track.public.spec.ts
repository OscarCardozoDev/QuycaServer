import { tenantStorage } from 'src/tenant/tenant-context';
import { ReleaseType, Prisma } from 'src/generated/prisma/client';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { TrackSearchBy } from '../Track.dto';

/**
 * Fase 6, tarea 6.2 — `GET /tracks/public`, guarda G9. Dos cosas opuestas,
 * las dos obligatorias:
 *
 * - Pública: `Track` está en SCOPED_MODELS (G1), así que sin
 *   `runWithoutTenant()` un visitante anónimo se lleva un 403 cerrado.
 * - Filtra `product: { status: 'APPROVED', isActive: true }` en el `where`:
 *   sin esto es documentacion/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md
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

  const whereDe = (mock: jest.Mock): Prisma.TrackWhereInput =>
    (mock.mock.calls[0][0] as { where: Prisma.TrackWhereInput }).where;

  it('filtra product APPROVED + isActive en el where — nunca DRAFT/PENDING/REJECTED (criterio 5)', async () => {
    await service.getPublicTracks();

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: { status: 'APPROVED', isActive: true, hiddenAt: null },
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
        hiddenAt: null,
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

  /**
   * Fase 0, tarea 0.3 — los tres tipos de lanzamiento, no solo ALBUM (el
   * comentario del DTO decía "solo ALBUM" y estaba desactualizado).
   */
  it.each([ReleaseType.SINGLE, ReleaseType.EP, ReleaseType.ALBUM])(
    'con releaseType=%s filtra ese tipo sin perder APPROVED/isActive',
    async (releaseType) => {
      await service.getPublicTracks({ releaseType });

      expect(whereDe(prisma.track.findMany)).toEqual({
        isActive: true,
        product: { status: 'APPROVED', isActive: true, hiddenAt: null, releaseType },
      });
    },
  );

  it('el select de product incluye institution (uid, name, slug) para el panel de metadatos', async () => {
    await service.getPublicTracks();

    const select = (
      prisma.track.findMany.mock.calls[0][0] as {
        select: { product: { select: { institution: unknown } } };
      }
    ).select;
    expect(select.product.select.institution).toEqual({
      select: { uid: true, name: true, slug: true },
    });
  });

  /* =========================
   * Fase 0, tarea 0.2 — búsqueda: q + searchBy + authorId
   * ========================= */

  it('sin q ni authorId no agrega AND ni toca product más allá de status/isActive', async () => {
    await service.getPublicTracks({});

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: { status: 'APPROVED', isActive: true, hiddenAt: null },
    });
  });

  it('q sin searchBy busca por canción (default) — title contains, insensitive', async () => {
    await service.getPublicTracks({ q: 'Intro' });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: { status: 'APPROVED', isActive: true, hiddenAt: null },
      AND: [{ title: { contains: 'Intro', mode: 'insensitive' } }],
    });
  });

  it('searchBy=cancion busca por title de la pista, no toca authors ni institution', async () => {
    await service.getPublicTracks({
      q: 'Rock',
      searchBy: TrackSearchBy.CANCION,
    });

    const where = whereDe(prisma.track.findMany);
    expect(where.AND).toEqual([
      { title: { contains: 'Rock', mode: 'insensitive' } },
    ]);
    expect(where.product).not.toHaveProperty('institution');
  });

  it('searchBy=artista busca por nombre/apellido del autor de la pista, no por title', async () => {
    await service.getPublicTracks({
      q: 'García',
      searchBy: TrackSearchBy.ARTISTA,
    });

    const where = whereDe(prisma.track.findMany);
    expect(where.AND).toEqual([
      {
        authors: {
          some: {
            user: {
              OR: [
                { name: { contains: 'García', mode: 'insensitive' } },
                { lastName: { contains: 'García', mode: 'insensitive' } },
              ],
            },
          },
        },
      },
    ]);
    expect(where).not.toHaveProperty('title');
    expect(where.product).not.toHaveProperty('institution');
  });

  it('searchBy=institucion busca sobre product.institution.name, dentro del mismo where de product (no lo reemplaza)', async () => {
    await service.getPublicTracks({
      q: 'Usta',
      searchBy: TrackSearchBy.INSTITUCION,
    });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: {
        status: 'APPROVED',
        isActive: true,
        hiddenAt: null,
        institution: { name: { contains: 'Usta', mode: 'insensitive' } },
      },
    });
  });

  it('authorId filtra por UID de autor, nunca por nombre — independiente de q/searchBy', async () => {
    await service.getPublicTracks({ authorId: 'uid-autor-1' });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: { status: 'APPROVED', isActive: true, hiddenAt: null },
      AND: [{ authors: { some: { userId: 'uid-autor-1' } } }],
    });
  });

  it('authorId se combina con q/searchBy=artista sin pisarse (dos condiciones AND distintas)', async () => {
    await service.getPublicTracks({
      q: 'García',
      searchBy: TrackSearchBy.ARTISTA,
      authorId: 'uid-autor-1',
    });

    const where = whereDe(prisma.track.findMany);
    expect(where.AND).toEqual([
      {
        authors: {
          some: {
            user: {
              OR: [
                { name: { contains: 'García', mode: 'insensitive' } },
                { lastName: { contains: 'García', mode: 'insensitive' } },
              ],
            },
          },
        },
      },
      { authors: { some: { userId: 'uid-autor-1' } } },
    ]);
  });

  it('authorId se combina con releaseType y con la búsqueda por institución, siempre con APPROVED/isActive', async () => {
    await service.getPublicTracks({
      releaseType: ReleaseType.EP,
      q: 'Usta',
      searchBy: TrackSearchBy.INSTITUCION,
      authorId: 'uid-autor-1',
    });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: {
        status: 'APPROVED',
        isActive: true,
        hiddenAt: null,
        releaseType: ReleaseType.EP,
        institution: { name: { contains: 'Usta', mode: 'insensitive' } },
      },
      AND: [{ authors: { some: { userId: 'uid-autor-1' } } }],
    });
  });

  it('la obra no APPROVED nunca vuelve, combinando q con cada searchBy (status/isActive siempre presentes)', async () => {
    for (const searchBy of [
      TrackSearchBy.CANCION,
      TrackSearchBy.ARTISTA,
      TrackSearchBy.INSTITUCION,
    ]) {
      prisma.track.findMany.mockClear();
      await service.getPublicTracks({ q: 'algo', searchBy });

      const product = whereDe(prisma.track.findMany).product!;
      expect(product.status).toBe('APPROVED');
      expect(product.isActive).toBe(true);
    }
  });

  // `/music/:uid` es un link compartible: sin el filtro por uid, la ficha solo
  // abre si la pista cayo en la pagina que la galeria ya tenia cargada.
  it('uid filtra una pista puntual, sin perder APPROVED/isActive', async () => {
    prisma.track.findMany.mockResolvedValue([]);

    await service.getPublicTracks({ uid: 'track-abc' });

    const where = whereDe(prisma.track.findMany);
    expect(where.uid).toBe('track-abc');
    expect((where.product as Prisma.ProductsWhereInput).status).toBe('APPROVED');
    expect((where.product as Prisma.ProductsWhereInput).isActive).toBe(true);
  });

  it('searchBy=album busca por product.name, dentro del mismo where de product (no lo reemplaza)', async () => {
    await service.getPublicTracks({ q: 'Luciano', searchBy: TrackSearchBy.ALBUM });

    expect(whereDe(prisma.track.findMany)).toEqual({
      isActive: true,
      product: {
        status: 'APPROVED',
        isActive: true,
        hiddenAt: null,
        name: { contains: 'Luciano', mode: 'insensitive' },
      },
    });
  });

  it('productId trae las pistas de un lanzamiento, sin perder APPROVED/isActive', async () => {
    prisma.track.findMany.mockResolvedValue([]);

    await service.getPublicTracks({ productId: 'prod-abc' });

    const where = whereDe(prisma.track.findMany);
    expect(where.productId).toBe('prod-abc');
    expect((where.product as Prisma.ProductsWhereInput).status).toBe('APPROVED');
    expect((where.product as Prisma.ProductsWhereInput).isActive).toBe(true);
  });
});
