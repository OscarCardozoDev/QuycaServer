import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { Test } from '@nestjs/testing';
import { HttpStatus } from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

// `verifyUploadedFile` hace I/O real (magic bytes) — no pinta acá, que
// ejercita la cuota, no la firma binaria. Mismo criterio que Track.create.spec.ts.
jest.mock('src/utils/mediaUpload', () => ({
  verifyUploadedFile: jest.fn().mockResolvedValue(undefined),
}));

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const INST = 'inst-1';
const MB = 1024 * 1024;

function fakeAudioFile(size = 5 * MB): Express.Multer.File {
  return {
    path: '/tmp/no-existe.mp3',
    filename: 'uuid-generado.mp3',
    mimetype: 'audio/mpeg',
    originalname: 'cancion.mp3',
    fieldname: 'audio',
    size,
  } as Express.Multer.File;
}

/**
 * Fase 8, tarea 8.1 — criterio 1: una subida que excede la cuota se
 * rechaza, con el mensaje diciendo cuánto queda. Acá contra `createTrack`
 * y `updateTrack` de verdad (no solo `assertStorageQuota` en aislamiento,
 * que ya cubre `Product.storage-quota.spec.ts`) para probar que el
 * embudo está conectado.
 */
describe('TrackService — cuota de almacenamiento (Fase 8, tarea 8.1)', () => {
  let service: TrackService;
  let prisma: any;
  let productService: ProductService;

  beforeEach(async () => {
    prisma = {
      products: {
        findFirst: jest.fn().mockResolvedValue({
          uid: PRODUCT,
          groupId: 'grupo-musica',
          status: 'PENDING',
        }),
      },
      groups: {
        findUnique: jest.fn().mockResolvedValue({ categoryId: 'cat-musica' }),
      },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Música',
          mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE],
          metadataSchema: 'sonoro',
        }),
      },
      track: {
        aggregate: jest.fn().mockResolvedValue({ _max: { trackNo: null } }),
        findFirst: jest.fn(),
      },
      institution: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          track: {
            create: jest.fn().mockResolvedValue({ uid: 'track-1' }),
            update: jest.fn().mockResolvedValue({ uid: 'track-1' }),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
      ),
    };

    productService = new ProductService(prisma, {} as any);

    const module = await Test.createTestingModule({
      providers: [
        TrackService,
        { provide: PrismaService, useValue: prisma },
        { provide: ProductService, useValue: productService },
      ],
    }).compile();

    service = module.get(TrackService);
  });

  // 100 MB de tope, 98 usados → quedan 2, sube 5 → rechaza.
  const OVER_QUOTA = { institutionId: INST, usedBytes: BigInt(98 * MB), maxMb: 100 };

  it('createTrack corta con 402 y el mensaje dice cuánto queda', async () => {
    await expect(
      service.createTrack({
        productId: PRODUCT,
        userId: AUTOR,
        title: 'Intro',
        audio: fakeAudioFile(5 * MB),
        storageQuota: OVER_QUOTA,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.PAYMENT_REQUIRED,
      message: expect.stringContaining('2.0 MB'),
    });

    // Nunca llegó a crear la pista ni a marcar el producto.
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('updateTrack (reemplazar el audio) también corta con 402 sobre cuota', async () => {
    prisma.track.findFirst.mockResolvedValue({
      uid: 'track-1',
      productId: PRODUCT,
      audioUrl: '/audio/products/viejo.mp3',
      product: { status: 'PENDING' },
    });

    await expect(
      service.updateTrack({
        trackId: 'track-1',
        userId: AUTOR,
        audio: fakeAudioFile(5 * MB),
        storageQuota: OVER_QUOTA,
      }),
    ).rejects.toMatchObject({ status: HttpStatus.PAYMENT_REQUIRED });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

/**
 * Mismo criterio que `Track.orphan-file.spec.ts` (G3/G5): si `createTrack`
 * corta DESPUÉS de que multer ya escribió el archivo — acá, por cuota en
 * vez de por autoría — el archivo no puede quedar huérfano. Disco real,
 * `fs.readdir`, no una aserción sobre un mock de `unlink`.
 */
describe('TrackService.createTrack — la cuota tampoco deja huérfanos en disco', () => {
  const PRODUCT_ID = 'prod-1';
  let service: TrackService;
  let prisma: any;
  let tmpDir: string;
  let audioPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quyca-track-quota-'));
    audioPath = path.join(tmpDir, 'subida.mp3');
    await fs.writeFile(
      audioPath,
      Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)]),
    );

    prisma = {
      products: {
        findFirst: jest.fn().mockResolvedValue({
          uid: PRODUCT_ID,
          groupId: 'grupo-musica',
          status: 'PENDING',
        }),
      },
      groups: {
        findUnique: jest.fn().mockResolvedValue({ categoryId: 'cat-musica' }),
      },
      groupCategory: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Música',
          mediaKinds: [MediaKind.AUDIO],
          metadataSchema: 'sonoro',
        }),
      },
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

  it('rechazar por cuota borra el audio recién escrito', async () => {
    const audio = {
      path: audioPath,
      filename: 'subida.mp3',
      mimetype: 'audio/mpeg',
      originalname: 'cancion.mp3',
      fieldname: 'audio',
      size: 5 * MB,
    } as Express.Multer.File;

    await expect(
      service.createTrack({
        productId: PRODUCT_ID,
        userId: 'u-autor',
        title: 'Intro',
        audio,
        // 10 MB de tope, 8 usados → quedan 2, sube 5 → rechaza.
        storageQuota: { institutionId: 'inst-1', usedBytes: BigInt(8 * MB), maxMb: 10 },
      }),
    ).rejects.toMatchObject({ status: HttpStatus.PAYMENT_REQUIRED });

    const leftover = await fs.readdir(tmpDir);
    expect(leftover).toEqual([]);
  });
});
