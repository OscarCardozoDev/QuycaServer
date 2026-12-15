import { NotFoundException } from '@nestjs/common';
import { tenantStorage } from 'src/tenant/tenant-context';
import { ProductService } from '../Product.service';

/**
 * Fase 6, tarea 6.3 — `GET /products/get/:uid` era pública, sin
 * `@UseGuards` y con `where: { uid }` a secas: devolvía la fila entera
 * (precio, `status`, `feedback` del docente) de una obra en cualquier
 * estado con solo tener el uid. Se partió en `getByIdPublic` (APPROVED +
 * isActive, nunca feedback/status) y `getByIdPrivate` (autoría en el
 * where, cualquier estado, con feedback). Ver
 * documentacion/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md.
 */
describe('ProductService — partición de GET /products/get/:uid', () => {
  let service: ProductService;
  let prismaMock: any;
  let seenBypass: boolean | undefined;
  let resolvedProduct: unknown;

  beforeEach(() => {
    seenBypass = undefined;
    resolvedProduct = null;
    prismaMock = {
      products: {
        // Emula PrismaPromise: lazy, no ejecuta hasta el await — solo así se
        // captura el store vigente en el momento en que la consulta corre.
        findFirst: jest.fn(() => ({
          then(onFulfilled: (v: unknown) => unknown) {
            seenBypass = tenantStorage.getStore()?.bypass;
            return Promise.resolve(resolvedProduct).then(onFulfilled);
          },
        })),
      },
    };
    service = new ProductService(prismaMock as any, {} as any);
  });

  describe('getByIdPublic', () => {
    it('corre con bypass activo — pública, sin tenant resuelto', async () => {
      resolvedProduct = { uid: 'p-1' };
      await tenantStorage.run(
        { institutionId: null, bypass: false },
        async () => {
          await service.getByIdPublic('p-1');
        },
      );
      expect(seenBypass).toBe(true);
    });

    it('filtra APPROVED + isActive en el where', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPublic('p-1');

      expect(prismaMock.products.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { uid: 'p-1', status: 'APPROVED', isActive: true, hiddenAt: null },
        }),
      );
    });

    it('el select nunca pide feedback ni status — la fuga que arregla esta tarea', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPublic('p-1');

      const { select } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(select).toBeDefined();
      expect(select).not.toHaveProperty('feedback');
      expect(select).not.toHaveProperty('status');
    });

    it('trae el video y las pistas con letra y autores', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPublic('p-1');

      const { select } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(select).toHaveProperty('videoUrl', true);
      expect(select).toHaveProperty('metadata', true);
      expect(select).toHaveProperty('releaseType', true);
      expect(select.tracks.select).toHaveProperty('lyrics', true);
      expect(select.tracks.select).toHaveProperty('authors');
    });

    it('404 si no existe o no está aprobada/activa', async () => {
      resolvedProduct = null;
      await expect(service.getByIdPublic('p-x')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    // Tarea 0.1 — sin mediaKinds/metadataSchema de la categoría del grupo,
    // la ficha de detalle no puede saber qué capacidades acepta la obra.
    it('pide mediaKinds y metadataSchema de la categoría del grupo', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPublic('p-1');

      const { select } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(select.group.select.groupCategory.select).toEqual(
        expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
      );
    });
  });

  describe('getByIdPrivate', () => {
    it('corre sin bypass — scoped, la extensión inyecta institutionId', async () => {
      resolvedProduct = { uid: 'p-1', status: 'PENDING', feedback: null };
      await tenantStorage.run(
        { institutionId: 'inst-1', bypass: false },
        async () => {
          await service.getByIdPrivate('p-1', 'autor-1');
        },
      );
      expect(seenBypass).toBe(false);
    });

    it('la autoría va en el where, no hay filtro de status', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPrivate('p-1', 'autor-1');

      const { where } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(where).toEqual({
        uid: 'p-1',
        authors: { some: { userId: 'autor-1' } },
      });
    });

    it('obra ajena → 404, no 403 — no confirma que la obra existe', async () => {
      resolvedProduct = null;
      await expect(
        service.getByIdPrivate('p-1', 'otro-usuario'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('devuelve la fila completa (include), con feedback y status', async () => {
      const full = {
        uid: 'p-1',
        status: 'REJECTED',
        feedback: 'La resolución de la imagen es muy baja.',
      };
      resolvedProduct = full;

      const result = await service.getByIdPrivate('p-1', 'autor-1');

      expect(result).toEqual(full);
      const { include } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(include).toBeDefined();
      expect(include).toHaveProperty('tracks');
    });

    // Tarea 0.1 — mismo motivo que getByIdPublic: `GET /products/mine/:uid`
    // es lo que el dueño usa para corregir una obra rechazada, y necesita
    // saber qué capacidades acepta su categoría.
    it('pide mediaKinds y metadataSchema de la categoría del grupo', async () => {
      resolvedProduct = { uid: 'p-1' };
      await service.getByIdPrivate('p-1', 'autor-1');

      const { include } = prismaMock.products.findFirst.mock.calls[0][0];
      expect(include.group.select.groupCategory.select).toEqual(
        expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
      );
    });
  });
});
