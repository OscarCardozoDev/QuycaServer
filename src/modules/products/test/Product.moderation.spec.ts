import { readFileSync } from 'fs';
import { join } from 'path';
import { NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';

describe('ProductService — moderación de obras publicadas (AB#64)', () => {
  const prisma = { products: { updateMany: jest.fn(), findUnique: jest.fn() } };
  const service = new ProductService(prisma as any, {} as any);
  const PUBLISHED = { uid: 'p1', status: 'APPROVED', isActive: true };

  beforeEach(() => jest.resetAllMocks());

  it('ocultar marca hiddenAt y hiddenBy sin tocar el estado de revisión', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await service.setVisibility('p1', true, 'dir');
    const { where, data } = prisma.products.updateMany.mock.calls[0][0];
    expect(where).toEqual(PUBLISHED);
    expect(data).toEqual({ hiddenAt: expect.any(Date), hiddenBy: 'dir' });
    expect(data).not.toHaveProperty('status');
  });

  it('mostrar limpia hiddenAt y hiddenBy', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await service.setVisibility('p1', false, 'dir');
    expect(prisma.products.updateMany.mock.calls[0][0].data).toEqual({
      hiddenAt: null,
      hiddenBy: null,
    });
  });

  it('eliminar es baja lógica: isActive en false, sin borrar la fila', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.moderateRemove('p1', 'dir')).resolves.toEqual({ uid: 'p1' });
    expect(prisma.products.updateMany.mock.calls[0][0]).toEqual({
      where: PUBLISHED,
      data: { isActive: false },
    });
  });

  it('una obra no publicada o de otra institución responde 404', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.setVisibility('p1', true, 'dir')).rejects.toThrow(NotFoundException);
    await expect(service.moderateRemove('p1', 'dir')).rejects.toThrow(NotFoundException);
  });
});

/**
 * Una obra oculta tiene que desaparecer de todo lo público. Cada filtro que
 * pide `status: 'APPROVED'` sobre obras lleva `hiddenAt: null` en el mismo
 * objeto; si alguien agrega un filtro y lo olvida, este spec lo caza.
 */
describe('filtros públicos de obras — hiddenAt: null', () => {
  const FILES = [
    'products/Product.service.ts',
    'products/Track.service.ts',
    'events/Event.service.ts',
  ];

  it.each(FILES)('%s: cada status APPROVED de obras va con hiddenAt: null', (file) => {
    const src = readFileSync(join(__dirname, '..', '..', file), 'utf8');
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const hits = [...code.matchAll(/status: 'APPROVED'/g)];
    expect(hits.length).toBeGreaterThan(0);

    for (const hit of hits) {
      // El objeto que contiene el filtro: hasta la llave de cierre más cercana.
      const end = code.indexOf('}', hit.index);
      const start = code.lastIndexOf('{', hit.index);
      expect(code.slice(start, end)).toContain('hiddenAt: null');
    }
  });
});
