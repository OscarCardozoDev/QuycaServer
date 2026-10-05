import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Tarea 0.4 — `PUT/DELETE /tracks/:uid/video`. El video baja del producto a
 * la pista: hermano exacto de `Product.video.spec.ts` (guarda G11), con
 * `trackId` en vez de `productId` y dos tablas (`Track` + `Products`) en
 * vez de una, así que `setVideo`/`deleteVideo` usan `$transaction` — igual
 * que el resto de `TrackService` (`createTrack`, `setAuthors`).
 *
 * `verifyUploadedFile` y `photoManagement.remove` se mockean acá (lógica
 * pura); el disco real lo ejercitan las dos describes de huérfanos al final
 * de este archivo, mismo criterio que separó `Track.orphan-file.spec.ts` de
 * `Track.create.spec.ts`.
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

const TRACK = 'track-1';
const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const GROUP = 'g-1';
const INST = 'inst-1';
const MB = 1024 * 1024;

// Fase 8, tarea 8.1 — plan sin límite: la cuota en sí la ejercitan sus
// propios tests más abajo, pero `storageQuota` es un campo obligatorio del
// caso de uso (lo arma el controller, nunca el cliente).
const NO_LIMIT = { institutionId: INST, usedBytes: 0n, maxMb: null };

const fakeVideo = (size = 1234): Express.Multer.File =>
  ({
    path: '/tmp/fake.mp4',
    filename: 'fake.mp4',
    mimetype: 'video/mp4',
    originalname: 'obra.mp4',
    fieldname: 'video',
    size,
  }) as Express.Multer.File;

describe('TrackService.setVideo / deleteVideo — PUT/DELETE /tracks/:uid/video (tarea 0.4)', () => {
  let service: TrackService;
  let prisma: any;
  let txTrackUpdate: jest.Mock;
  let txProductsUpdate: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    verifyUploadedFile.mockResolvedValue(undefined);
    photoManagement.remove.mockResolvedValue(undefined);

    txTrackUpdate = jest.fn().mockResolvedValue({});
    txProductsUpdate = jest.fn().mockResolvedValue({});

    prisma = {
      track: {
        findFirst: jest.fn().mockResolvedValue({
          uid: TRACK,
          videoUrl: null,
          productId: PRODUCT,
          product: { groupId: GROUP, status: 'PENDING' },
        }),
        // Camino de `deleteVideo`: array de operaciones ya invocadas, no un
        // callback — se llaman directo sobre `prisma.track`/`prisma.products`.
        update: jest.fn().mockResolvedValue({}),
      },
      products: { update: jest.fn().mockResolvedValue({}) },
      groups: { findUnique: jest.fn().mockResolvedValue({ categoryId: 'cat-artes' }) },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Artes Plásticas',
          mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
          metadataSchema: 'visual',
        }),
      },
      institution: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: unknown) => unknown)({
            track: { update: txTrackUpdate },
            products: { update: txProductsUpdate },
          });
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
    };

    const productService = new ProductService(prisma, {} as any);

    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        { provide: ProductService, useValue: productService },
      ],
    }).compile();

    service = module.get(TrackService);
  });

  describe('setVideo', () => {
    // ¿Qué lo haría fallar? Quitar el `if (!video && !videoUrl)` del
    // service, o cambiar el 400 por dejar pasar `video === undefined` hasta
    // `video.path` (TypeError) — el criterio que mordió antes en este
    // proyecto (G3).
    it('sin link ni archivo (MIME rechazado por el fileFilter) → 400 explícito, nunca TypeError', async () => {
      await expect(
        service.setVideo({ trackId: TRACK, userId: AUTOR, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.track.findFirst).not.toHaveBeenCalled();
    });

    // ¿Qué lo haría fallar? Quitar la llamada a `verifyUploadedFile` antes
    // del resto del trabajo.
    it('verifica los magic bytes cuando llega un archivo', async () => {
      const video = fakeVideo();
      await service.setVideo({ trackId: TRACK, userId: AUTOR, video, storageQuota: NO_LIMIT });

      expect(verifyUploadedFile).toHaveBeenCalledWith(video.path, 'video');
    });

    // ¿Qué lo haría fallar? Que el where de `track.findFirst` no filtre por
    // `product.authors.some.userId` — la pista respondería 200 en vez de 404.
    it('pista de otro autor → 404, no 403', async () => {
      prisma.track.findFirst.mockResolvedValue(null);
      const video = fakeVideo();

      await expect(
        service.setVideo({ trackId: TRACK, userId: 'otro', video, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    // ¿Qué lo haría fallar? No propagar `MediaKind.VIDEO` a
    // `assertCategoryAccepts`, o dejar pasar una categoría sin VIDEO en
    // `mediaKinds`.
    it('rechaza VIDEO si la categoría no lo acepta (ej. literatura)', async () => {
      prisma.groupCategory.findUnique.mockResolvedValue({
        name: 'Literatura',
        mediaKinds: [MediaKind.TEXT, MediaKind.IMAGE],
        metadataSchema: null,
      });
      const video = fakeVideo();

      await expect(
        service.setVideo({ trackId: TRACK, userId: AUTOR, video, storageQuota: NO_LIMIT }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    // ¿Qué lo haría fallar? Guardar `videoUrl` en `Products` en vez de en
    // `Track`, o no marcar el producto PENDING.
    it('con link externo, guarda la URL en la pista y marca el producto PENDING', async () => {
      const videoUrl = 'https://www.youtube.com/watch?v=abc';
      await service.setVideo({ trackId: TRACK, userId: AUTOR, videoUrl, storageQuota: NO_LIMIT });

      expect(txTrackUpdate).toHaveBeenCalledWith({
        where: { uid: TRACK },
        data: { videoUrl },
      });
      expect(txProductsUpdate).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: { status: 'PENDING', feedback: null },
      });
    });

    // ¿Qué lo haría fallar? Construir la URL sobre `AUDIO_ROOT` en vez de
    // `VIDEO_ROOT`, o no incluir la carpeta 'products'.
    it('con archivo, guarda la ruta propia bajo /video/products/', async () => {
      const video = fakeVideo();
      await service.setVideo({ trackId: TRACK, userId: AUTOR, video, storageQuota: NO_LIMIT });

      expect(txTrackUpdate).toHaveBeenCalledWith({
        where: { uid: TRACK },
        data: { videoUrl: '/video/products/fake.mp4' },
      });
    });

    // ¿Qué lo haría fallar? Quitar la llamada a `removeOwnVideoIfLocal` tras
    // el `$transaction`, o no distinguir un link propio de uno externo.
    it('reemplazar un video PROPIO por otro (archivo o link) borra el archivo viejo del disco', async () => {
      prisma.track.findFirst.mockResolvedValue({
        uid: TRACK,
        videoUrl: '/video/products/viejo.mp4',
        productId: PRODUCT,
        product: { groupId: GROUP, status: 'PENDING' },
      });

      await service.setVideo({
        trackId: TRACK,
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

    it('reemplazar un link EXTERNO no intenta borrar nada del disco', async () => {
      prisma.track.findFirst.mockResolvedValue({
        uid: TRACK,
        videoUrl: 'https://vimeo.com/123',
        productId: PRODUCT,
        product: { groupId: GROUP, status: 'PENDING' },
      });

      await service.setVideo({
        trackId: TRACK,
        userId: AUTOR,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
        storageQuota: NO_LIMIT,
      });

      expect(photoManagement.remove).not.toHaveBeenCalled();
    });

    // ¿Qué lo haría fallar? Que `setVideo` no llame `assertStorageQuota`
    // antes del `$transaction`, o que la llame después de escribir.
    it('cuota excedida → rechazo 402, antes de escribir en la base', async () => {
      const video = fakeVideo(50 * MB);

      await expect(
        service.setVideo({
          trackId: TRACK,
          userId: AUTOR,
          video,
          storageQuota: { institutionId: INST, usedBytes: BigInt(90 * MB), maxMb: 100 },
        }),
      ).rejects.toMatchObject({ status: HttpStatus.PAYMENT_REQUIRED });

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('un link externo no consume cuota: no corta aunque el plan esté lleno', async () => {
      await expect(
        service.setVideo({
          trackId: TRACK,
          userId: AUTOR,
          videoUrl: 'https://www.youtube.com/watch?v=abc',
          storageQuota: { institutionId: INST, usedBytes: BigInt(100 * MB), maxMb: 100 },
        }),
      ).resolves.toEqual({ videoUrl: 'https://www.youtube.com/watch?v=abc' });
    });
  });

  describe('deleteVideo', () => {
    it('video PROPIO: borra el archivo del disco y limpia la columna', async () => {
      prisma.track.findFirst.mockResolvedValue({
        uid: TRACK,
        videoUrl: '/video/products/own.mp4',
        productId: PRODUCT,
        product: { status: 'PENDING' },
      });

      await service.deleteVideo(TRACK, AUTOR, INST);

      expect(photoManagement.remove).toHaveBeenCalledWith(
        'own.mp4',
        'products',
        { dir: 'video', urlPrefix: '/video' },
      );
      expect(prisma.track.update).toHaveBeenCalledWith({
        where: { uid: TRACK },
        data: { videoUrl: null },
      });
      expect(prisma.products.update).toHaveBeenCalledWith({
        where: { uid: PRODUCT },
        data: { status: 'PENDING', feedback: null },
      });
    });

    it('link EXTERNO: NO intenta borrar del disco — no es nuestro archivo', async () => {
      prisma.track.findFirst.mockResolvedValue({
        uid: TRACK,
        videoUrl: 'https://www.youtube.com/watch?v=abc',
        productId: PRODUCT,
        product: { status: 'PENDING' },
      });

      await service.deleteVideo(TRACK, AUTOR, INST);

      expect(photoManagement.remove).not.toHaveBeenCalled();
    });

    it('pista de otro autor → 404', async () => {
      prisma.track.findFirst.mockResolvedValue(null);
      await expect(
        service.deleteVideo(TRACK, 'otro-usuario', INST),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sin video previo: no falla y no toca la base', async () => {
      prisma.track.findFirst.mockResolvedValue({
        uid: TRACK,
        videoUrl: null,
        productId: PRODUCT,
        product: { status: 'PENDING' },
      });

      const result = await service.deleteVideo(TRACK, AUTOR, INST);

      expect(result).toEqual({ success: true });
      expect(prisma.track.update).not.toHaveBeenCalled();
      expect(photoManagement.remove).not.toHaveBeenCalled();
    });
  });
});

/**
 * Mismo criterio que `Track.orphan-file.spec.ts`/`Product.video.orphan-file.spec.ts`:
 * si `setVideo` corta DESPUÉS de que multer ya escribió el archivo en
 * disco —acá, por categoría o por cuota— el video no puede quedar
 * huérfano. Disco real, `fs.readdir`, no una aserción sobre un mock de
 * `unlink`.
 */
describe('TrackService.setVideo — no deja huérfanos en disco', () => {
  let service: TrackService;
  let prisma: any;
  let tmpDir: string;
  let videoPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quyca-track-video-orphan-'));
    videoPath = path.join(tmpDir, 'subida.mp4');
    const header = Buffer.alloc(20);
    header.write('ftyp', 4, 'ascii'); // caja "ftyp" — la firma que looksLikeMedia('video') exige.
    await fs.writeFile(videoPath, header);

    prisma = {
      track: { findFirst: jest.fn() },
      groups: { findUnique: jest.fn() },
      groupCategory: { findUnique: jest.fn() },
    };
    const productService = new ProductService(prisma, {} as any);

    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        { provide: ProductService, useValue: productService },
      ],
    }).compile();

    service = module.get(TrackService);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const fakeUploadedVideo = (size: number): Express.Multer.File =>
    ({
      path: videoPath,
      filename: 'subida.mp4',
      mimetype: 'video/mp4',
      originalname: 'obra.mp4',
      fieldname: 'video',
      size,
    }) as Express.Multer.File;

  // ¿Qué lo haría fallar? Quitar el `catch { if (video) await safeUnlink(...) }`
  // de `setVideo`, o no propagar el archivo escrito hasta ese catch.
  it('una categoría que no acepta VIDEO borra el archivo recién escrito', async () => {
    prisma.track.findFirst.mockResolvedValue({
      uid: TRACK,
      videoUrl: null,
      productId: PRODUCT,
      product: { groupId: GROUP, status: 'PENDING' },
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-literatura' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Literatura',
      mediaKinds: [MediaKind.TEXT, MediaKind.IMAGE],
      metadataSchema: null,
    });

    await expect(
      service.setVideo({
        trackId: TRACK,
        userId: AUTOR,
        video: fakeUploadedVideo(20),
        storageQuota: NO_LIMIT,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it('exceder la cuota borra el archivo recién escrito', async () => {
    prisma.track.findFirst.mockResolvedValue({
      uid: TRACK,
      videoUrl: null,
      productId: PRODUCT,
      product: { groupId: GROUP, status: 'PENDING' },
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-artes' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Artes Plásticas',
      mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
      metadataSchema: 'visual',
    });

    await expect(
      service.setVideo({
        trackId: TRACK,
        userId: AUTOR,
        video: fakeUploadedVideo(50 * MB),
        // 10 MB de tope, 8 usados → quedan 2, sube 50 → rechaza.
        storageQuota: { institutionId: INST, usedBytes: BigInt(8 * MB), maxMb: 10 },
      }),
    ).rejects.toMatchObject({ status: HttpStatus.PAYMENT_REQUIRED });

    expect(await fs.readdir(tmpDir)).toEqual([]);
  });
});
