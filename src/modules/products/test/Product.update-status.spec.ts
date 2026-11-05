import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';

describe('ProductService.updateStatus y approveMany — solo obras pendientes de otro autor (AB#545)', () => {
  const prisma = {
    products: { updateMany: jest.fn(), findUnique: jest.fn() },
  };
  const service = new ProductService(prisma as any, {} as any);

  beforeEach(() => jest.resetAllMocks());

  const reviewFilter = (uid: unknown, reviewer: string) => ({
    uid,
    status: 'PENDING',
    authors: { none: { userId: reviewer } },
  });

  it('revisa una obra pendiente de otro autor', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });
    prisma.products.findUnique.mockResolvedValue({ uid: 'p1', status: 'APPROVED' });

    await expect(
      service.updateStatus({ uid: 'p1', status: 'APPROVED', reviewerUid: 'doc' }),
    ).resolves.toMatchObject({ status: 'APPROVED' });
    expect(prisma.products.updateMany.mock.calls[0][0].where).toEqual(reviewFilter('p1', 'doc'));
  });

  it('una obra propia, un borrador o una ya revisada responde 400 sin cambiar nada', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 0 });
    prisma.products.findUnique.mockResolvedValue({ uid: 'p1' });

    await expect(
      service.updateStatus({ uid: 'p1', status: 'APPROVED', reviewerUid: 'doc' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('una obra inexistente o de otra institución responde 404', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 0 });
    prisma.products.findUnique.mockResolvedValue(null);

    await expect(
      service.updateStatus({ uid: 'p1', status: 'APPROVED', reviewerUid: 'doc' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('aprobar en lote excluye las obras del revisor', async () => {
    prisma.products.updateMany.mockResolvedValue({ count: 1 });

    await service.approveMany(['p1', 'p2'], 'doc');
    expect(prisma.products.updateMany.mock.calls[0][0].where).toEqual(
      reviewFilter({ in: ['p1', 'p2'] }, 'doc'),
    );
  });
});
