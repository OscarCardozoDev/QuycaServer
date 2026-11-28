import { readFileSync } from 'fs';
import { join } from 'path';
import { MediaKind } from 'src/generated/prisma/client';
import { ProductService } from '../Product.service';

/**
 * `Products.submittedAt` = cuándo entró a la cola de revisión. Se fija al
 * entrar a PENDING, se conserva al editar una PENDING y se limpia al
 * aprobar o rechazar.
 */
describe('Products.submittedAt', () => {
  const prisma = {
    products: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    groups: { findUnique: jest.fn() },
    groupCategory: { findUnique: jest.fn() },
  };
  const service = new ProductService(prisma as any, {} as any);

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.products.findFirst.mockResolvedValue({
      uid: 'p1',
      status: 'DRAFT',
      groupId: 'g1',
      releaseType: null,
      photos: [{ photoId: 'f1' }],
      tracks: [],
    });
    prisma.products.update.mockResolvedValue({ uid: 'p1' });
    prisma.groups.findUnique.mockResolvedValue({ uid: 'g1', categoryId: 'c1' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Artes',
      mediaKinds: [MediaKind.IMAGE],
      metadataSchema: null,
    });
  });

  describe('submit', () => {
    it('un estudiante envía a PENDING: se fija submittedAt = ahora', async () => {
      const before = Date.now();
      await service.submitProductUseCase('p1', 'u1', 'student');
      const { data } = prisma.products.update.mock.calls[0][0];
      expect(data.status).toBe('PENDING');
      expect(data.submittedAt).toBeInstanceOf(Date);
      expect(data.submittedAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('un docente publica directo (APPROVED): submittedAt queda null', async () => {
      await service.submitProductUseCase('p1', 'u1', 'institutional');
      const { data } = prisma.products.update.mock.calls[0][0];
      expect(data.status).toBe('APPROVED');
      expect(data.submittedAt).toBeNull();
    });
  });

  describe('statusDataAfterEdit', () => {
    it('DRAFT sigue DRAFT sin tocar submittedAt', () => {
      expect(service.statusDataAfterEdit('DRAFT' as any)).toEqual({ status: 'DRAFT' });
    });

    it('PENDING conserva submittedAt: editar no reinicia la espera', () => {
      const data = service.statusDataAfterEdit('PENDING' as any);
      expect(data).toEqual({ status: 'PENDING' });
      expect(data).not.toHaveProperty('submittedAt');
    });

    it.each(['APPROVED', 'REJECTED'])('%s vuelve a PENDING y fija submittedAt', (s) => {
      const data = service.statusDataAfterEdit(s as any);
      expect(data.status).toBe('PENDING');
      expect(data.submittedAt).toBeInstanceOf(Date);
    });
  });

  describe('revisión', () => {
    const reviewer = { uid: 'doc', contextRole: 'institutional' };

    it.each(['APPROVED', 'REJECTED'] as const)('updateStatus %s limpia submittedAt', async (status) => {
      prisma.products.updateMany.mockResolvedValue({ count: 1 });
      prisma.products.findUnique.mockResolvedValue({ uid: 'p1', status });
      await service.updateStatus({ uid: 'p1', status, reviewerUid: 'doc', contextRole: 'institutional' });
      expect(prisma.products.updateMany.mock.calls[0][0].data).toMatchObject({
        status,
        submittedAt: null,
      });
    });

    it('approveMany limpia submittedAt', async () => {
      prisma.products.findMany.mockResolvedValue([{ uid: 'p1' }]);
      prisma.products.updateMany.mockResolvedValue({ count: 1 });
      await service.approveMany(['p1'], reviewer);
      expect(prisma.products.updateMany.mock.calls[0][0].data).toEqual({
        status: 'APPROVED',
        submittedAt: null,
      });
    });
  });

  // Un sitio que vuelva a escribir `status: PENDING` a mano reintroduce una
  // obra en cola sin fecha: este test los cuenta.
  it('los 9 caminos de edición pasan por statusDataAfterEdit', () => {
    const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
    const product = read('Product.service.ts');
    const track = read('Track.service.ts');
    expect(product.match(/\.\.\.this\.statusDataAfterEdit\(/g)).toHaveLength(3);
    expect(track.match(/\.\.\.this\.productService\.statusDataAfterEdit\(/g)).toHaveLength(6);
    expect(product + track).not.toMatch(/status:\s*this\.(productService\.)?(nextStatus|statusData)/);
  });
});
