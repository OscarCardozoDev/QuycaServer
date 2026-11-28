import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { ProductService } from '../Product.service';

/**
 * Fase 6, tarea 6.1 — `PUT/DELETE /products/:uid/video`. Lógica pura del
 * servicio: `verifyUploadedFile` y `photoManagement.remove` se mockean
 * (el disco real lo ejercitan `Product.video.orphan-file.spec.ts` y
 * `Product.video.upload.e2e.spec.ts`, mismo criterio que separó
 * `Track.delete.spec.ts` de `Track.orphan-file.spec.ts`).
 */
jest.mock('src/utils/mediaUpload', () => ({
  ...jest.requireActual('src/utils/mediaUpload'),
  verifyUploadedFile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return {
    ...actual,
    photoManagement: { remove: jest.fn().mockResolvedValue(undefined) },
  };
});

const { verifyUploadedFile } = jest.requireMock('src/utils/mediaUpload') as {
  verifyUploadedFile: jest.Mock;
};
const { photoManagement } = jest.requireMock('src/utils/photosManagement') as {
  photoManagement: { remove: jest.Mock };
};

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const GROUP = 'g-1';
const INST = 'inst-1';

// Fase 8, tarea 8.1 — plan sin límite: estos tests no ejercitan la cuota
// (eso lo hace Product.storage-quota.spec.ts), pero `storageQuota` pasó a
// ser un campo obligatorio del caso de uso — lo arma el controller, nunca
// el cliente — así que hay que pasarlo igual en cada llamada.
const NO_LIMIT = { institutionId: INST, usedBytes: 0n, maxMb: null };

const fakeFile = (): Express.Multer.File =>
  ({
    path: '/tmp/fake.mp4',
    filename: 'fake.mp4',
    mimetype: 'video/mp4',
    originalname: 'obra.mp4',
    fieldname: 'video',
    size: 1234,
  }) as Express.Multer.File;

describe('ProductService.setVideo / deleteVideo (Fase 6, tarea 6.1 — guarda G11)', () => {
  let service: ProductService;
  let prisma: any;

  beforeEach(() => {
    jest.clearAllMocks();
    verifyUploadedFile.mockResolvedValue(undefined);
    photoManagement.remove.mockResolvedValue(undefined);

    prisma = {
      products: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ uid: PRODUCT, groupId: GROUP, videoUrl: null }),
        update: jest.fn().mockResolvedValue({}),
      },
      groups: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ uid: GROUP, categoryId: 'cat-artes' }),
      },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Artes Plásticas',
          mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
          metadataSchema: 'visual',
        }),
      },
      institution: { update: jest.fn().mockResolvedValue({}) },
    };
    service = new ProductService(prisma, {} as any);
  });

  describe('setVideo', () => {
    it('sin link ni archivo → 400 explícito, nunca un TypeError', async () => {
      await expect(
        service.setVideo({ productId: PRODUCT, userId: AUTOR, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.products.update).not.toHaveBeenCalled();
    });

    it('verifica los magic bytes cuando llega un archivo', async () => {
      const video = fakeFile();
      await service.setVideo({ productId: PRODUCT, userId: AUTOR, video, storageQuota: NO_LIMIT });

      expect(verifyUploadedFile).toHaveBeenCalledWith(video.path, 'video');
    });

    it('rechaza VIDEO si la categoría no lo acepta (ej. literatura)', async () => {
      prisma.groupCategory.findUnique.mockResolvedValue({
        name: 'Literatura',
        mediaKinds: [MediaKind.TEXT, MediaKind.IMAGE],
        metadataSchema: null,
      });
      const video = fakeFile();

      await expect(
        service.setVideo({ productId: PRODUCT, userId: AUTOR, video, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('obra ajena → 404, no 403', async () => {
      prisma.products.findFirst.mockResolvedValue(null);
      const video = fakeFile();

      await expect(
        service.setVideo({ productId: PRODUCT, userId: 'otro', video, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('con link externo, guarda la URL tal cual y marca PENDING', async () => {
      const videoUrl = 'https://www.youtube.com/watch?v=abc';
      await service.setVideo({ productId: PRODUCT, userId: AUTOR, videoUrl, storageQuota: NO_LIMIT });

      expect(prisma.products.update).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: { videoUrl, status: 'PENDING', submittedAt: expect.any(Date), feedback: null },
      });
    });

    it('con archivo, guarda la ruta propia bajo /video/products/', async () => {
      const video = fakeFile();
      await service.setVideo({ productId: PRODUCT, userId: AUTOR, video, storageQuota: NO_LIMIT });

      expect(prisma.products.update).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: {
          videoUrl: '/video/products/fake.mp4',
          status: 'PENDING',
          submittedAt: expect.any(Date),
          feedback: null,
        },
      });
    });

    it('reemplazar un video PROPIO borra el archivo viejo del disco (criterio 3)', async () => {
      prisma.products.findFirst.mockResolvedValue({
        uid: PRODUCT,
        groupId: GROUP,
        videoUrl: '/video/products/viejo.mp4',
      });

      await service.setVideo({
        productId: PRODUCT,
        userId: AUTOR,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
        storageQuota: NO_LIMIT,
      });

      expect(photoManagement.remove).toHaveBeenCalledWith(
        'viejo.mp4',
        'products',
        { dir: 'video', urlPrefix: '/video' },
      );
    });

    it('reemplazar un link EXTERNO no intenta borrar nada del disco (criterio 3)', async () => {
      prisma.products.findFirst.mockResolvedValue({
        uid: PRODUCT,
        groupId: GROUP,
        videoUrl: 'https://vimeo.com/123',
      });

      await service.setVideo({
        productId: PRODUCT,
        userId: AUTOR,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
        storageQuota: NO_LIMIT,
      });

      expect(photoManagement.remove).not.toHaveBeenCalled();
    });
  });

  describe('deleteVideo', () => {
    it('video PROPIO: borra el archivo del disco (criterio 3)', async () => {
      prisma.products.findFirst.mockResolvedValue({
        uid: PRODUCT,
        videoUrl: '/video/products/own.mp4',
      });

      await service.deleteVideo(PRODUCT, AUTOR, INST);

      expect(photoManagement.remove).toHaveBeenCalledWith(
        'own.mp4',
        'products',
        { dir: 'video', urlPrefix: '/video' },
      );
      expect(prisma.products.update).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: { videoUrl: null, status: 'PENDING', submittedAt: expect.any(Date), feedback: null },
      });
    });

    it('link EXTERNO: NO intenta borrar del disco — no es nuestro archivo (criterio 3)', async () => {
      prisma.products.findFirst.mockResolvedValue({
        uid: PRODUCT,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
      });

      await service.deleteVideo(PRODUCT, AUTOR, INST);

      expect(photoManagement.remove).not.toHaveBeenCalled();
      expect(prisma.products.update).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: { videoUrl: null, status: 'PENDING', submittedAt: expect.any(Date), feedback: null },
      });
    });

    it('obra ajena → 404', async () => {
      prisma.products.findFirst.mockResolvedValue(null);
      await expect(
        service.deleteVideo(PRODUCT, 'otro-usuario', INST),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sin video previo: no falla y no llama update', async () => {
      prisma.products.findFirst.mockResolvedValue({
        uid: PRODUCT,
        videoUrl: null,
      });

      const result = await service.deleteVideo(PRODUCT, AUTOR, INST);

      expect(result).toEqual({ success: true });
      expect(prisma.products.update).not.toHaveBeenCalled();
      expect(photoManagement.remove).not.toHaveBeenCalled();
    });
  });
});
