import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';

/**
 * Fase 7, tarea 7.1 — `POST /products/:uid/submit`. `DRAFT` → `PENDING`,
 * recién acá se hacen cumplir los invariantes que `create` no puede exigir
 * de una sola vez (la subida es una pista por request).
 */
describe('ProductService.submitProductUseCase', () => {
  let service: ProductService;
  let prisma: any;

  const musica = {
    name: 'Música',
    mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE],
    metadataSchema: 'sonoro',
  };
  const artes = {
    name: 'Artes Plásticas',
    mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
    metadataSchema: 'visual',
  };

  const draftMusica = {
    uid: PRODUCT,
    status: 'DRAFT',
    groupId: 'grupo-musica',
    releaseType: 'SINGLE',
    photos: [{ photoId: 'foto-1' }],
    tracks: [{ uid: 'track-1' }],
  };

  beforeEach(async () => {
    prisma = {
      products: {
        findFirst: jest.fn().mockResolvedValue(draftMusica),
        update: jest
          .fn()
          .mockResolvedValue({ uid: PRODUCT, status: 'PENDING' }),
      },
      groups: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ uid: 'grupo-musica', categoryId: 'cat-musica' }),
      },
      groupCategory: { findUnique: jest.fn().mockResolvedValue(musica) },
    };

    const module = await Test.createTestingModule({
      providers: [
        ProductService,
        { provide: PrismaService, useValue: prisma },
        { provide: PhotosService, useValue: {} },
      ],
    }).compile();

    service = module.get(ProductService);
  });

  it('obra ajena → 404, no 403', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    await expect(
      service.submitProductUseCase(PRODUCT, 'otro-usuario', 'student'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('la autoría se verifica en el where, no en un if posterior', async () => {
    await service.submitProductUseCase(PRODUCT, AUTOR, 'student');

    expect(prisma.products.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uid: PRODUCT, authors: { some: { userId: AUTOR } } },
      }),
    );
  });

  it('una obra que ya no está en DRAFT → 400, no se reenvía dos veces', async () => {
    prisma.products.findFirst.mockResolvedValue({
      ...draftMusica,
      status: 'PENDING',
    });

    await expect(
      service.submitProductUseCase(PRODUCT, AUTOR, 'student'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.products.update).not.toHaveBeenCalled();
  });

  // Criterio 1 del brief — sin pistas en una categoría con AUDIO → 400.
  it('categoría con AUDIO y sin pistas → 400, nombrando qué falta', async () => {
    prisma.products.findFirst.mockResolvedValue({
      ...draftMusica,
      tracks: [],
    });

    await expect(service.submitProductUseCase(PRODUCT, AUTOR, 'student')).rejects.toThrow(
      'al menos una pista de audio',
    );
  });

  it('categoría con AUDIO y sin releaseType → 400, nombrando qué falta', async () => {
    prisma.products.findFirst.mockResolvedValue({
      ...draftMusica,
      releaseType: null,
    });

    await expect(service.submitProductUseCase(PRODUCT, AUTOR, 'student')).rejects.toThrow(
      'tipo de lanzamiento',
    );
  });

  it('sin foto principal → 400, nombrando qué falta', async () => {
    prisma.products.findFirst.mockResolvedValue({
      ...draftMusica,
      photos: [],
    });

    await expect(service.submitProductUseCase(PRODUCT, AUTOR, 'student')).rejects.toThrow(
      'una foto principal',
    );
  });

  it('junta TODOS los faltantes en un solo mensaje, no solo el primero', async () => {
    prisma.products.findFirst.mockResolvedValue({
      ...draftMusica,
      photos: [],
      tracks: [],
      releaseType: null,
    });

    await expect(service.submitProductUseCase(PRODUCT, AUTOR, 'student')).rejects.toThrow(
      'una foto principal, al menos una pista de audio, el tipo de lanzamiento',
    );
  });

  // Una categoría sin AUDIO (artes) no exige pistas ni releaseType — solo
  // la foto principal. Aplica a TODAS las categorías (decisión del plan).
  it('categoría sin AUDIO (artes): alcanza con la foto principal', async () => {
    prisma.groups.findUnique.mockResolvedValue({
      uid: 'grupo-artes',
      categoryId: 'cat-artes',
    });
    prisma.groupCategory.findUnique.mockResolvedValue(artes);
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      status: 'DRAFT',
      groupId: 'grupo-artes',
      releaseType: null,
      photos: [{ photoId: 'foto-1' }],
      tracks: [],
    });

    await expect(service.submitProductUseCase(PRODUCT, AUTOR, 'student')).resolves.toEqual(
      {
        uid: PRODUCT,
        status: 'PENDING',
      },
    );
  });

  it('la obra del docente se publica sin revisión: DRAFT → APPROVED (AB#63)', async () => {
    await service.submitProductUseCase(PRODUCT, AUTOR, 'institutional');

    expect(prisma.products.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'APPROVED', feedback: null, submittedAt: null } }),
    );
  });

  it('con todos los invariantes cumplidos: DRAFT → PENDING, feedback en null', async () => {
    await service.submitProductUseCase(PRODUCT, AUTOR, 'student');

    expect(prisma.products.update).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
      data: { status: 'PENDING', feedback: null, submittedAt: expect.any(Date) },
      select: { uid: true, status: true },
    });
  });
});
