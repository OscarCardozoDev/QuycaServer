import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';

/**
 * Fase 5, tarea 5.4 — guarda G7. Copia de `Chapter.service.ts` `reorder()`:
 * mismos dos casos de rechazo (criterio 5) y NO marca el producto PENDING
 * (criterio 6, mitad "reorder").
 */
describe('TrackService.reorder', () => {
  let service: TrackService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      products: {
        findFirst: jest.fn().mockResolvedValue({ uid: PRODUCT }),
        update: jest.fn().mockResolvedValue({}),
      },
      track: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { uid: 'track-1' },
            { uid: 'track-2' },
            { uid: 'track-3' },
          ]),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn((ops: unknown[]) =>
        Promise.all(ops as Promise<unknown>[]),
      ),
    };

    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        { provide: ProductService, useValue: {} },
      ],
    }).compile();

    service = module.get(TrackService);
  });

  it('a quien no es autor del producto le responde 404', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    await expect(
      service.reorder({
        productId: PRODUCT,
        userId: 'otro-usuario',
        uids: ['track-1'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reescribe trackNo 1..N en el orden pedido', async () => {
    await service.reorder({
      productId: PRODUCT,
      userId: AUTOR,
      uids: ['track-3', 'track-1', 'track-2'],
    });

    const written = prisma.track.update.mock.calls.map((c: any) => [
      c[0].where.uid,
      c[0].data.trackNo,
    ]);
    expect(written).toEqual([
      ['track-3', 1],
      ['track-1', 2],
      ['track-2', 3],
    ]);
  });

  // Criterio 5 — lista incompleta → 400.
  it('una lista incompleta (falta track-3) falla con 400', async () => {
    await expect(
      service.reorder({
        productId: PRODUCT,
        userId: AUTOR,
        uids: ['track-1', 'track-2'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.track.update).not.toHaveBeenCalled();
  });

  // Criterio 5 — un uid ajeno (de otro producto o de otro tenant, que acá
  // simplemente no aparece en `existing`) → 400.
  it('un uid ajeno al lanzamiento falla con 400', async () => {
    await expect(
      service.reorder({
        productId: PRODUCT,
        userId: AUTOR,
        uids: ['track-1', 'track-2', 'track-de-otro-producto'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.track.update).not.toHaveBeenCalled();
  });

  // Criterio 6 — reorder NO marca el producto PENDING: no cambia contenido.
  it('reordenar no marca el producto PENDING', async () => {
    await service.reorder({
      productId: PRODUCT,
      userId: AUTOR,
      uids: ['track-1', 'track-2', 'track-3'],
    });

    expect(prisma.products.update).not.toHaveBeenCalled();
  });
});

/**
 * Criterio 6, la otra mitad: los cuatro endpoints que SÍ cambian contenido
 * marcan el producto PENDING y limpian `feedback`. `createTrack` y
 * `deleteTrack` ya lo verifican en sus propios specs; acá se verifica
 * `setAuthors`, que comparte esta suite por reusar el mismo `prisma` mock de
 * `track`.
 */
describe('TrackService.setAuthors — marca PENDING (criterio 6, contraparte)', () => {
  it('reemplazar los autores de una pista marca el producto PENDING', async () => {
    const prisma: any = {
      track: {
        findFirst: jest.fn().mockResolvedValue({
          uid: 'track-1',
          productId: PRODUCT,
          product: { status: 'PENDING' },
        }),
      },
      userInstitution: {
        findMany: jest.fn().mockResolvedValue([{ userId: 'u-2' }]),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          trackAuthor: {
            deleteMany: jest.fn().mockResolvedValue({}),
            createMany: jest.fn().mockResolvedValue({}),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
      ),
    };

    const productService = new ProductService(prisma, {} as any);
    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        { provide: ProductService, useValue: productService },
      ],
    }).compile();

    const service = module.get(TrackService);

    const productsUpdateCalls: unknown[] = [];
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          trackAuthor: {
            deleteMany: jest.fn().mockResolvedValue({}),
            createMany: jest.fn().mockResolvedValue({}),
          },
          products: {
            update: jest.fn((args: unknown) => {
              productsUpdateCalls.push(args);
              return Promise.resolve({});
            }),
          },
        }),
    );

    await service.setAuthors({
      trackId: 'track-1',
      userId: AUTOR,
      institutionId: 'inst-1',
      authors: [{ userId: 'u-2', isAuthor: true }],
    });

    expect(productsUpdateCalls).toEqual([
      { where: { uid: PRODUCT }, data: { status: 'PENDING', feedback: null } },
    ]);
  });
});
