import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';

describe('ProductService.updateStatus y approveMany — solo obras pendientes de otro autor (AB#545)', () => {
  const prisma = {
    products: { updateMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn() },
  };
  const service = new ProductService(prisma as any, {} as any);
  const DOCENTE = { uid: 'doc', contextRole: 'institutional' };

  beforeEach(() => jest.resetAllMocks());

  // El docente revisa solo las obras de los grupos a su cargo (AB#63).
  const reviewFilter = (uid: unknown, reviewer: string) => ({
    uid,
    status: 'PENDING',
    authors: { none: { userId: reviewer } },
    group: { profesorId: reviewer },
  });

  const review = (status: 'APPROVED' | 'REJECTED' = 'APPROVED') =>
    service.updateStatus({ uid: 'p1', status, reviewerUid: 'doc', contextRole: 'institutional' });

  it('revisa una obra pendiente de otro autor en un grupo a su cargo', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });
    prisma.products.findUnique.mockResolvedValue({ uid: 'p1', status: 'APPROVED' });

    await expect(review()).resolves.toMatchObject({ status: 'APPROVED' });
    expect(prisma.products.updateMany.mock.calls[0][0].where).toEqual(reviewFilter('p1', 'doc'));
  });

  it('una obra propia, un borrador o una ya revisada responde 400 sin cambiar nada', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 0 });
    prisma.products.findFirst.mockResolvedValue({ uid: 'p1' });

    await expect(review()).rejects.toThrow(BadRequestException);
  });

  it('una obra de otro grupo, inexistente o de otra institución responde 404', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 0 });
    prisma.products.findFirst.mockResolvedValue(null);

    await expect(review()).rejects.toThrow(NotFoundException);
    expect(prisma.products.findFirst.mock.calls[0][0].where).toEqual({
      uid: 'p1',
      group: { profesorId: 'doc' },
    });
  });

  it('el Curador revisa sin recorte por grupo', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await service.updateStatus({
      uid: 'p1', status: 'APPROVED', reviewerUid: 'cur', contextRole: 'quyca_curator',
    });
    expect(prisma.products.updateMany.mock.calls[0][0].where).not.toHaveProperty('group');
  });

  it('aprobar en lote excluye las obras del revisor y las de otros grupos', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await service.approveMany(['p1', 'p2'], DOCENTE);
    expect(prisma.products.updateMany.mock.calls[0][0].where).toEqual(
      reviewFilter({ in: ['p1', 'p2'] }, 'doc'),
    );
  });
});
