import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return {
    ...actual,
    photoManagement: { remove: jest.fn().mockResolvedValue(undefined) },
  };
});

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const INST = 'inst-1';

/**
 * Fase 5, tarea 5.2 — `DELETE /tracks/:uid`. Criterio 4: la numeración queda
 * 1..N contigua. Mismo patrón que `Chapter.service.ts` `deactivate()`.
 */
describe('TrackService.deleteTrack', () => {
  let service: TrackService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      track: {
        findFirst: jest.fn().mockResolvedValue({
          uid: 'track-2',
          productId: PRODUCT,
          audioUrl: '/audio/products/track-2.mp3',
          product: { status: 'PENDING' },
        }),
        update: jest.fn().mockResolvedValue({}),
        findMany: jest
          .fn()
          .mockResolvedValue([
            { uid: 'track-1' },
            { uid: 'track-3' },
            { uid: 'track-4' },
          ]),
      },
      products: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((ops: unknown[]) =>
        Promise.all(ops as Promise<unknown>[]),
      ),
    };

    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ProductService,
          // `deleteTrack` solo usa `statusDataAfterEdit` de ProductService
          // (Fase 7, tarea 7.1) — stub mínimo, no la clase real.
          useValue: {
            statusDataAfterEdit: (s: string) => ({
              status: s === 'DRAFT' ? 'DRAFT' : 'PENDING',
            }),
            // Fase 8, tarea 8.1 — `deleteTrack` lo llama para descontar la
            // cuota; acá no se ejercita ese número (`ownFileSizeBytes` lee
            // disco real y da 0 para esta ruta inexistente), así que un
            // stub sin lógica alcanza.
            addStorageUsage: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get(TrackService);
  });

  it('a quien no es autor le responde 404', async () => {
    prisma.track.findFirst.mockResolvedValue(null);

    await expect(
      service.deleteTrack('track-2', 'otro-usuario', INST),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.track.update).not.toHaveBeenCalled();
  });

  it('la autoría se verifica en el where, vía el producto padre', async () => {
    await service.deleteTrack('track-2', AUTOR, INST).catch(() => {});

    expect(prisma.track.findFirst).toHaveBeenCalledWith({
      where: {
        uid: 'track-2',
        isActive: true,
        product: { authors: { some: { userId: AUTOR } } },
      },
      select: {
        uid: true,
        productId: true,
        audioUrl: true,
        product: { select: { status: true } },
      },
    });
  });

  it('desactiva la pista borrada', async () => {
    await service.deleteTrack('track-2', AUTOR, INST);

    expect(prisma.track.update).toHaveBeenCalledWith({
      where: { uid: 'track-2' },
      data: { isActive: false },
    });
  });

  // Criterio 4 — deja 1..N contiguo, en el orden de trackNo previo.
  it('renumera las pistas restantes en 1..N contiguo', async () => {
    await service.deleteTrack('track-2', AUTOR, INST);

    const renumbered = prisma.$transaction.mock.calls[0][0];
    // Los primeros N-1 elementos son los updates de renumeración (el último
    // es el update de Products a PENDING).
    const trackUpdates = renumbered.slice(0, -1);

    expect(prisma.track.update).toHaveBeenCalledWith({
      where: { uid: 'track-1' },
      data: { trackNo: 1 },
    });
    expect(prisma.track.update).toHaveBeenCalledWith({
      where: { uid: 'track-3' },
      data: { trackNo: 2 },
    });
    expect(prisma.track.update).toHaveBeenCalledWith({
      where: { uid: 'track-4' },
      data: { trackNo: 3 },
    });
    expect(trackUpdates).toHaveLength(3);
  });

  it('marca el producto padre PENDING y limpia el feedback', async () => {
    await service.deleteTrack('track-2', AUTOR, INST);

    expect(prisma.products.update).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
      data: { status: 'PENDING', feedback: null },
    });
  });

  it('borra el archivo de audio del disco', async () => {
    const { photoManagement } = jest.requireMock(
      'src/utils/photosManagement',
    ) as {
      photoManagement: { remove: jest.Mock };
    };

    await service.deleteTrack('track-2', AUTOR, INST);

    expect(photoManagement.remove).toHaveBeenCalledWith(
      'track-2.mp3',
      'products',
      {
        dir: 'audio',
        urlPrefix: '/audio',
      },
    );
  });
});
