import { HttpStatus } from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { ProductService } from '../Product.service';

jest.mock('src/utils/mediaUpload', () => ({
  ...jest.requireActual('src/utils/mediaUpload'),
  verifyUploadedFile: jest.fn().mockResolvedValue(undefined),
}));

const MB = 1024 * 1024;

/**
 * Fase 8, tarea 8.1 — cuota de almacenamiento por plan.
 *
 * `assertStorageQuota` es sync y no toca Prisma: `storageQuota` viaja
 * armado desde el controller con lo que `ActiveInstitution` ya trae
 * (`TenantGuard` la resuelve con `include: { subscriptionPlan: true }`).
 * El campo que decide el tope (`maxMb`) no lo puede mandar un DTO — acá ni
 * siquiera existe la posibilidad: la firma solo acepta el contexto que
 * arma el controller y `incomingBytes`, medido por el servidor
 * (`Express.Multer.File.size`), nunca declarado por el cliente. Ver
 * `Track.dto.spec.ts` / `Product.video.dto.spec.ts` para la mitad de DTO
 * de esta misma regla (un `maxStorageMb` en el body se rechaza por
 * `forbidNonWhitelisted`, igual que `trackNo`).
 */
describe('ProductService.assertStorageQuota', () => {
  let service: ProductService;

  beforeEach(() => {
    service = new ProductService({} as any, {} as any);
  });

  it('maxMb null (sin límite) nunca corta, sin importar el consumo', () => {
    expect(() =>
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(999_999 * MB), maxMb: null },
        200 * MB,
      ),
    ).not.toThrow();
  });

  it('deja pasar una subida que entra en lo que queda', () => {
    // 100 MB de tope, 40 MB usados → quedan 60, sube 50 → entra.
    expect(() =>
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(40 * MB), maxMb: 100 },
        50 * MB,
      ),
    ).not.toThrow();
  });

  it('deja pasar una subida que llena EXACTO lo que queda', () => {
    expect(() =>
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(40 * MB), maxMb: 100 },
        60 * MB,
      ),
    ).not.toThrow();
  });

  it('corta con 402 (no 400) cuando la subida excede lo que le queda al plan', () => {
    // 100 MB de tope, 90 MB usados → quedan 10, sube 15 → rechaza.
    expect(() =>
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(90 * MB), maxMb: 100 },
        15 * MB,
      ),
    ).toThrow(expect.objectContaining({ status: HttpStatus.PAYMENT_REQUIRED }));
  });

  it('el mensaje dice cuánto queda, no solo que se pasó', () => {
    try {
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(90 * MB), maxMb: 100 },
        15 * MB,
      );
      throw new Error('debía cortar');
    } catch (err: any) {
      expect(err.message).toContain('100 MB');
      expect(err.message).toContain('10.0 MB');
    }
  });

  it('con la cuota ya superada (plan degradado) el mensaje no muestra MB negativos', () => {
    // 100 MB de tope, 150 MB ya usados (ej. el director bajó de plan) → 0 MB libres.
    try {
      service.assertStorageQuota(
        { institutionId: 'inst-1', usedBytes: BigInt(150 * MB), maxMb: 100 },
        1 * MB,
      );
      throw new Error('debía cortar');
    } catch (err: any) {
      expect(err.message).toContain('0.0 MB');
      expect(err.message).not.toContain('-');
    }
  });
});

describe('ProductService.addStorageUsage', () => {
  it('no toca la base cuando el delta es 0 (ej. remove() de un archivo que ya no estaba)', async () => {
    const prisma = { institution: { update: jest.fn() } };
    const service = new ProductService(prisma as any, {} as any);

    await service.addStorageUsage('inst-1', 0n);

    expect(prisma.institution.update).not.toHaveBeenCalled();
  });

  it('incrementa storageUsedBytes con un delta positivo al escribir', async () => {
    const prisma = { institution: { update: jest.fn().mockResolvedValue({}) } };
    const service = new ProductService(prisma as any, {} as any);

    await service.addStorageUsage('inst-1', 500n);

    expect(prisma.institution.update).toHaveBeenCalledWith({
      where: { uid: 'inst-1' },
      data: { storageUsedBytes: { increment: 500n } },
    });
  });

  it('descuenta con un delta negativo al borrar', async () => {
    const prisma = { institution: { update: jest.fn().mockResolvedValue({}) } };
    const service = new ProductService(prisma as any, {} as any);

    await service.addStorageUsage('inst-1', -500n);

    expect(prisma.institution.update).toHaveBeenCalledWith({
      where: { uid: 'inst-1' },
      data: { storageUsedBytes: { increment: -500n } },
    });
  });
});

/**
 * Contra `setVideo` de verdad, no solo `assertStorageQuota` en aislamiento
 * — prueba que el embudo de la Tarea 2.4 (setVideo) está conectado a la
 * cuota, mismo criterio que `Track.storage-quota.spec.ts` para las pistas.
 */
describe('ProductService.setVideo — cuota de almacenamiento (Fase 8, tarea 8.1)', () => {
  const PRODUCT = 'prod-1';
  const AUTOR = 'u-autor';
  const GROUP = 'g-1';

  const fakeVideo = (size: number): Express.Multer.File =>
    ({
      path: '/tmp/fake.mp4',
      filename: 'fake.mp4',
      mimetype: 'video/mp4',
      originalname: 'obra.mp4',
      fieldname: 'video',
      size,
    }) as Express.Multer.File;

  it('corta con 402 cuando el video excede lo que le queda al plan', async () => {
    const prisma = {
      products: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ uid: PRODUCT, groupId: GROUP, videoUrl: null }),
        update: jest.fn(),
      },
      groups: {
        findUnique: jest.fn().mockResolvedValue({ categoryId: 'cat-artes' }),
      },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Artes Plásticas',
          mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
          metadataSchema: 'visual',
        }),
      },
    };
    const service = new ProductService(prisma as any, {} as any);

    // 100 MB de tope, 90 usados → quedan 10, sube 50 → rechaza.
    await expect(
      service.setVideo({
        productId: PRODUCT,
        userId: AUTOR,
        video: fakeVideo(50 * MB),
        storageQuota: { institutionId: 'inst-1', usedBytes: BigInt(90 * MB), maxMb: 100 },
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.PAYMENT_REQUIRED,
      message: expect.stringContaining('10.0 MB'),
    });

    // Nunca llegó a escribir en la base.
    expect(prisma.products.update).not.toHaveBeenCalled();
  });

  it('un link externo no consume cuota: no corta aunque el plan esté lleno', async () => {
    const prisma = {
      products: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ uid: PRODUCT, groupId: GROUP, videoUrl: null }),
        update: jest.fn().mockResolvedValue({}),
      },
      groups: {
        findUnique: jest.fn().mockResolvedValue({ categoryId: 'cat-artes' }),
      },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Artes Plásticas',
          mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
          metadataSchema: 'visual',
        }),
      },
    };
    const service = new ProductService(prisma as any, {} as any);

    await expect(
      service.setVideo({
        productId: PRODUCT,
        userId: AUTOR,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
        // Plan lleno: 100 MB de tope, 100 usados.
        storageQuota: { institutionId: 'inst-1', usedBytes: BigInt(100 * MB), maxMb: 100 },
      }),
    ).resolves.toEqual({ videoUrl: 'https://www.youtube.com/watch?v=abc' });
  });
});
