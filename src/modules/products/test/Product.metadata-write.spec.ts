import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';

/**
 * `assertMetadataValid` y los cuatro esquemas existían desde la Fase 4 del plan
 * del backend, pero **nadie los llamaba**: ningún DTO de producto tenía
 * `metadata`, así que la ficha técnica no se podía escribir y la validación era
 * código muerto en el camino de escritura.
 *
 * Estos tests fijan lo que faltaba: que `create` y `update` pasen de verdad por
 * el validador. Si alguien borra la llamada, el primero y el tercero fallan —
 * que es exactamente lo que no pasaba antes, porque los tests unitarios del
 * validador seguían verdes con el camino de escritura desconectado.
 */
describe('ProductService — la ficha técnica se escribe y se valida', () => {
  let service: ProductService;
  let prisma: any;

  const visual = {
    name: 'Artes Plásticas',
    mediaKinds: ['IMAGE'],
    metadataSchema: 'visual',
  };
  /** `literatura` no admite ficha: su `metadataSchema` es null. */
  const sinEsquema = {
    name: 'Literatura',
    mediaKinds: ['TEXT'],
    metadataSchema: null,
  };

  beforeEach(async () => {
    prisma = {
      groups: { findUnique: jest.fn().mockResolvedValue({ uid: 'group-1' }) },
      groupCategory: { findUnique: jest.fn().mockResolvedValue(visual) },
      userInstitution: { findMany: jest.fn() },
      styles: { findMany: jest.fn() },
      products: {
        create: jest.fn().mockResolvedValue({ uid: 'product-1' }),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn((fn) => fn(prisma)),
    };

    const module = await Test.createTestingModule({
      providers: [
        ProductService,
        { provide: PrismaService, useValue: prisma },
        { provide: PhotosService, useValue: { createPhotoUseCase: jest.fn() } },
      ],
    }).compile();

    service = module.get(ProductService);
  });

  const nuevaObra = (metadata?: Record<string, unknown>) => ({
    product: {
      name: 'Obra',
      description: 'Descripción',
      madeAt: new Date('2026-01-01'),
      groupId: 'group-1',
      ...(metadata !== undefined ? { metadata } : {}),
    },
    authors: [],
    institutionId: 'inst-1',
  });

  it('crea con una ficha válida para la categoría y la guarda en la columna', async () => {
    await service.createProductUseCase(
      nuevaObra({ technique: 'Acuarela', widthCm: 30 }),
    );

    expect(prisma.products.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: { technique: 'Acuarela', widthCm: 30 },
        }),
      }),
    );
  });

  it('rechaza una clave que no pertenece al esquema de esa categoría, sin escribir nada', async () => {
    await expect(
      // `isrc` es del esquema sonoro; la categoría de esta obra es visual.
      service.createProductUseCase(nuevaObra({ isrc: 'COBMC2100123' })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.products.create).not.toHaveBeenCalled();
  });

  it('una categoría sin metadataSchema rechaza cualquier ficha', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(sinEsquema);

    await expect(
      service.createProductUseCase(nuevaObra({ technique: 'Acuarela' })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.products.create).not.toHaveBeenCalled();
  });

  it('sin ficha no consulta la categoría para validar: no hay nada que validar', async () => {
    await service.createProductUseCase(nuevaObra());

    expect(prisma.groupCategory.findUnique).not.toHaveBeenCalled();
    expect(prisma.products.create).toHaveBeenCalled();
  });

  it('update valida contra la categoría DEL PRODUCTO, no contra una que mande el cliente', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: 'product-1',
      groupId: 'group-del-producto',
      status: 'APPROVED',
      photos: [],
    });

    await expect(
      service.updateProductUseCase({
        productId: 'product-1',
        userId: 'user-1',
        data: { metadata: { isrc: 'COBMC2100123' } },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // La categoría se resolvió desde el grupo del producto leído de la base.
    expect(prisma.groups.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { uid: 'group-del-producto' } }),
    );
    expect(prisma.products.update).not.toHaveBeenCalled();
  });

  it('el isSold de la ficha manda sobre la columna espejo', async () => {
    await service.createProductUseCase({
      ...nuevaObra({ technique: 'Óleo', isSold: true }),
      product: {
        ...nuevaObra({ technique: 'Óleo', isSold: true }).product,
        isSold: false,
      },
    });

    expect(prisma.products.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isSold: true }),
      }),
    );
  });
});
