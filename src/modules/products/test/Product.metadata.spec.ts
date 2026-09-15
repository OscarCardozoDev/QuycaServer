import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';

/**
 * Fase 4, tarea 4.2 — `ProductService.assertMetadataValid` resuelve
 * `GroupCategory.metadataSchema` (nunca lo manda el cliente) y delega la
 * whitelist a `validateMetadataAgainstSchema`. Mismo patrón de mock que
 * `test/Product.category-access.spec.ts`.
 */
describe('ProductService.assertMetadataValid', () => {
  let service: ProductService;
  let prisma: any;

  beforeEach(async () => {
    prisma = { groupCategory: { findUnique: jest.fn() } };

    const module = await Test.createTestingModule({
      providers: [
        ProductService,
        { provide: PrismaService, useValue: prisma as unknown as PrismaService },
        { provide: PhotosService, useValue: {} },
      ],
    }).compile();

    service = module.get<ProductService>(ProductService);
  });

  const sonoro = { name: 'Música', mediaKinds: ['AUDIO', 'IMAGE'], metadataSchema: 'sonoro' };
  const visual = { name: 'Artes Plásticas', mediaKinds: ['IMAGE'], metadataSchema: 'visual' };

  it('acepta metadatos sonoro sobre un producto de categoría sonoro', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(sonoro);

    await expect(
      service.assertMetadataValid('cat-musica', { label: 'Discos Fuentes' }),
    ).resolves.toBeUndefined();
  });

  it('rechaza metadatos de visual sobre un producto de categoría sonoro (criterio de aceptación 3)', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(sonoro);

    await expect(
      service.assertMetadataValid('cat-musica', {
        technique: 'Óleo sobre lienzo',
        widthCm: 80,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza metadatos de sonoro sobre un producto de categoría visual', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(visual);

    await expect(
      service.assertMetadataValid('cat-artes', { isrc: 'COBMC2100123' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lanza NotFoundException si la categoría no existe', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(null);

    await expect(
      service.assertMetadataValid('cat-inexistente', { label: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sin metadata no consulta nada más allá de la categoría — no truena con undefined', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(visual);

    await expect(
      service.assertMetadataValid('cat-artes', undefined),
    ).resolves.toBeUndefined();
  });
});
