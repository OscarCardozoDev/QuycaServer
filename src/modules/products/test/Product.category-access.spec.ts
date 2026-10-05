import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MediaKind, ReleaseType } from 'src/generated/prisma/client';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';

/**
 * Fase 3, tarea 3.1 — `assertCategoryAccepts` es el ÚNICO embudo que decide
 * si una categoría acepta un tipo de medio, leyendo `GroupCategory.mediaKinds`
 * como dato. Comportamiento (criterios 1 y 2 del brief) y la guarda
 * estructural G2 (criterio 3) que prueba que nadie volvió a comparar un slug
 * de categoría a mano.
 */
describe('ProductService.assertCategoryAccepts / assertReleaseType', () => {
  let service: ProductService;
  let prisma: any;

  beforeEach(async () => {
    prisma = { groupCategory: { findUnique: jest.fn() } };

    const module = await Test.createTestingModule({
      providers: [
        ProductService,
        {
          provide: PrismaService,
          useValue: prisma as unknown as PrismaService,
        },
        { provide: PhotosService, useValue: {} },
      ],
    }).compile();

    service = module.get<ProductService>(ProductService);
  });

  const artes = {
    name: 'Artes Plásticas',
    mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
  };
  const musica = {
    name: 'Música',
    mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE, MediaKind.VIDEO],
  };

  it('rechaza AUDIO en una categoría que no lo acepta, nombrando la categoría en el mensaje', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(artes);

    await expect(
      service.assertCategoryAccepts('cat-artes', MediaKind.AUDIO),
    ).rejects.toThrow('Un producto de Artes Plásticas no acepta audio');
    await expect(
      service.assertCategoryAccepts('cat-artes', MediaKind.AUDIO),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('permite VIDEO en artes — mediaKinds trae [IMAGE, VIDEO], no solo imágenes', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(artes);

    await expect(
      service.assertCategoryAccepts('cat-artes', MediaKind.VIDEO),
    ).resolves.toBeUndefined();
  });

  it('lanza NotFoundException si la categoría no existe', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(null);

    await expect(
      service.assertCategoryAccepts('cat-inexistente', MediaKind.IMAGE),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('exige releaseType en una categoría que acepta AUDIO (música)', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(musica);

    await expect(
      service.assertReleaseType('cat-musica', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.assertReleaseType('cat-musica', ReleaseType.ALBUM),
    ).resolves.toBeUndefined();
  });

  it('rechaza releaseType en una categoría que no acepta AUDIO (artes)', async () => {
    prisma.groupCategory.findUnique.mockResolvedValue(artes);

    await expect(
      service.assertReleaseType('cat-artes', ReleaseType.SINGLE),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.assertReleaseType('cat-artes', undefined),
    ).resolves.toBeUndefined();
  });
});

/**
 * Guarda G2 — lee los fuentes de `src/modules/products/` desde disco y falla
 * si el slug `musica` vuelve a RAMIFICAR código (`===`, `case`, `.includes`
 * usado como condición), fuera del embudo `assertCategoryAccepts` /
 * `assertReleaseType`.
 *
 * Precedente exacto: `src/modules/book-reviews/test/BookReview.isolation.spec.ts`,
 * que rompe el build si aparece una segunda consulta sin filtrar.
 *
 * Lo que esto SÍ prohíbe: `categorySlug === 'musica'`, `slug == 'musica'`,
 * `case 'musica':`, `mediaKinds.includes('musica')` como condición de un
 * `if`. Eso es exactamente la rama por slug que G2 mata — la categoría deja
 * de ser una lista de `if` y pasa a ser un dato leído de `mediaKinds`.
 *
 * Lo que esto NO prohíbe, a propósito: pasar `'musica'` como VALOR — un
 * ejemplo de Swagger (`@ApiPropertyOptional({ example: 'musica' })`) o un
 * filtro que viaja tal cual a Prisma (`{ groupCategory: { slug: categorySlug } }`,
 * donde `categorySlug` es lo que mandó el cliente, nunca comparado con
 * `===`). Un regex que prohibiera cualquier aparición del string forzaría a
 * degradar ese código legítimo para complacer al test — que es exactamente
 * lo que NO debe pasar: si la guarda molesta con falsos positivos, alguien
 * la borra en 6 meses y deja de proteger nada.
 */
describe('Products — capacidades por categoría, no por slug (G2)', () => {
  const SOURCE_FILES = [
    'Product.controller.ts',
    'Product.dto.ts',
    'Product.interface.ts',
    'Product.module.ts',
    'Product.service.ts',
  ];

  const MUSICA_COMPARISON_PATTERNS = [
    // slug === 'musica' / slug == 'musica' / slug != 'musica', y su espejo.
    /\w+\s*(===|!==|==|!=)\s*['"]musica['"]/,
    /['"]musica['"]\s*(===|!==|==|!=)\s*\w+/,
    // switch (slug) { case 'musica': ... }
    /case\s*['"]musica['"]/,
    // .includes('musica') / .some(x => x === 'musica') usado como predicado.
    /\.includes\(\s*['"]musica['"]\s*\)/,
  ];

  it.each(SOURCE_FILES)(
    "%s no ramifica código comparando el slug contra 'musica'",
    (file) => {
      const source = readFileSync(join(__dirname, '..', file), 'utf-8');
      for (const pattern of MUSICA_COMPARISON_PATTERNS) {
        expect(source).not.toMatch(pattern);
      }
    },
  );
});
