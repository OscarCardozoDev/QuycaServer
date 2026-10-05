import { Test } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

const TRACK = 'track-1';
const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const INSTITUTION = 'inst-1';

/**
 * Fase 5, tarea 5.3 — `PUT /tracks/:uid/authors`. Reusa el mismo criterio
 * que `createProductUseCase`: los usuarios tienen que ser miembros activos
 * de la institución (`ProductService.assertActiveMembers`, ahora público).
 */
describe('TrackService.setAuthors', () => {
  let service: TrackService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      track: {
        findFirst: jest.fn().mockResolvedValue({
          uid: TRACK,
          productId: PRODUCT,
          product: { status: 'PENDING' },
        }),
      },
      userInstitution: { findMany: jest.fn() },
      trackAuthor: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      products: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        // `prisma.trackAuthor` se lee acá adentro, no al construir el
        // objeto: para cuando esto corre, `prisma` ya está asignado.
        fn({
          trackAuthor: prisma.trackAuthor,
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

    service = module.get(TrackService);
  });

  it('a quien no es autor del producto le responde 404, no 403', async () => {
    prisma.track.findFirst.mockResolvedValue(null);

    await expect(
      service.setAuthors({
        trackId: TRACK,
        userId: 'otro-usuario',
        institutionId: INSTITUTION,
        authors: [{ userId: 'u-2', isAuthor: true }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('la autoría se verifica en el where, vía el producto padre', async () => {
    prisma.userInstitution.findMany.mockResolvedValue([{ userId: 'u-2' }]);

    await service.setAuthors({
      trackId: TRACK,
      userId: AUTOR,
      institutionId: INSTITUTION,
      authors: [{ userId: 'u-2', isAuthor: true }],
    });

    expect(prisma.track.findFirst).toHaveBeenCalledWith({
      where: {
        uid: TRACK,
        isActive: true,
        product: { authors: { some: { userId: AUTOR } } },
      },
      select: {
        uid: true,
        productId: true,
        product: { select: { status: true } },
      },
    });
  });

  // Mismo criterio que createProductUseCase: un userId que no es miembro
  // activo de la institución no puede quedar acreditado en la pista.
  it('un usuario que no es miembro activo de la institución se rechaza', async () => {
    prisma.userInstitution.findMany.mockResolvedValue([]); // ninguno es miembro activo

    await expect(
      service.setAuthors({
        trackId: TRACK,
        userId: AUTOR,
        institutionId: INSTITUTION,
        authors: [{ userId: 'u-ajeno', isAuthor: true }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.trackAuthor.deleteMany).not.toHaveBeenCalled();
  });

  it('reemplaza la lista completa: borra y vuelve a crear', async () => {
    prisma.userInstitution.findMany.mockResolvedValue([
      { userId: 'u-2' },
      { userId: 'u-3' },
    ]);

    let deleteCalls = 0;
    let createArgs: any;
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          trackAuthor: {
            deleteMany: jest.fn((args: any) => {
              deleteCalls += 1;
              expect(args).toEqual({ where: { trackId: TRACK } });
              return Promise.resolve({});
            }),
            createMany: jest.fn((args: any) => {
              createArgs = args;
              return Promise.resolve({});
            }),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    await service.setAuthors({
      trackId: TRACK,
      userId: AUTOR,
      institutionId: INSTITUTION,
      authors: [
        { userId: 'u-2', isAuthor: true },
        { userId: 'u-3', isAuthor: false },
      ],
    });

    expect(deleteCalls).toBe(1);
    expect(createArgs.data).toEqual([
      { trackId: TRACK, userId: 'u-2', isAuthor: true },
      { trackId: TRACK, userId: 'u-3', isAuthor: false },
    ]);
  });

  it('una lista vacía borra los autores sin volver a crear nada', async () => {
    let createCalled = false;
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          trackAuthor: {
            deleteMany: jest.fn().mockResolvedValue({}),
            createMany: jest.fn(() => {
              createCalled = true;
              return Promise.resolve({});
            }),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    await service.setAuthors({
      trackId: TRACK,
      userId: AUTOR,
      institutionId: INSTITUTION,
      authors: [],
    });

    expect(createCalled).toBe(false);
  });
});
