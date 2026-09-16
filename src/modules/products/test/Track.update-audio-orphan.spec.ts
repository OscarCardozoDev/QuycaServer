import * as path from 'path';
import { promises as fs } from 'fs';
import { Test } from '@nestjs/testing';

/**
 * Fase 8, tarea 8.2 — criterio 3 del brief: reemplazar el audio de una
 * pista (`PATCH /tracks/:uid`) borra el archivo anterior del disco.
 * `TrackService.updateTrack` ya trae el código que hace esto (Fase 5), pero
 * no tenía un spec que lo probara contra disco real con `fs.readdir` — los
 * specs existentes (`Track.delete.spec.ts`, `Product.video.spec.ts`)
 * mockean `photoManagement.remove` y solo verifican los argumentos de la
 * llamada, no que el archivo VIEJO efectivamente desaparezca y el NUEVO
 * quede.
 *
 * `AUDIO_ROOT` se remapea a una carpeta descartable propia de esta suite
 * (mismo criterio que `Track.upload.e2e.spec.ts`): la carpeta real
 * `public/audio/products` la escriben otras suites en paralelo, en otros
 * workers de Jest.
 */
const TEST_ROOT = {
  dir: '__jest_track_update_orphan__',
  urlPrefix: '/jest-track-update-orphan',
};
const AUDIO_DIR = path.join(process.cwd(), 'public', TEST_ROOT.dir, 'products');

jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return { ...actual, AUDIO_ROOT: TEST_ROOT };
});

// Importados DESPUÉS del mock: `Track.service.ts` resuelve `AUDIO_ROOT` al
// cargar el módulo.
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

const PRODUCT = 'prod-1';
const TRACK = 'track-1';
const AUTOR = 'u-autor';
const NO_LIMIT = { institutionId: 'inst-1', usedBytes: 0n, maxMb: null };

// Cabecera ID3 real: pasa `looksLikeMedia('audio')`, así que
// `verifyUploadedFile` no la toca ni la borra por firma inválida — el único
// borrado en juego acá es el del audio VIEJO al reemplazarlo.
const mp3 = () => Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)]);

describe('TrackService.updateTrack — reemplazar el audio borra el viejo del disco (criterio 3)', () => {
  let service: TrackService;
  let prisma: any;

  beforeEach(async () => {
    await fs.mkdir(AUDIO_DIR, { recursive: true });
    await fs.writeFile(path.join(AUDIO_DIR, 'viejo.mp3'), mp3());
    await fs.writeFile(path.join(AUDIO_DIR, 'nuevo.mp3'), mp3());

    prisma = {
      track: {
        findFirst: jest.fn().mockResolvedValue({
          uid: TRACK,
          productId: PRODUCT,
          audioUrl: `${TEST_ROOT.urlPrefix}/products/viejo.mp3`,
          product: { status: 'PENDING' },
        }),
      },
      products: { update: jest.fn().mockResolvedValue({}) },
      institution: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          track: { update: jest.fn().mockResolvedValue({ uid: TRACK }) },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
      ),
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
    await fs.rm(path.join(process.cwd(), 'public', TEST_ROOT.dir), {
      recursive: true,
      force: true,
    });
  });

  it('deja solo el archivo nuevo en disco, listando el directorio (no asumiendo)', async () => {
    const audio = {
      path: path.join(AUDIO_DIR, 'nuevo.mp3'),
      filename: 'nuevo.mp3',
      mimetype: 'audio/mpeg',
      originalname: 'cancion-nueva.mp3',
      fieldname: 'audio',
      size: 23,
    } as Express.Multer.File;

    await service.updateTrack({
      trackId: TRACK,
      userId: AUTOR,
      audio,
      storageQuota: NO_LIMIT,
    });

    const leftover = await fs.readdir(AUDIO_DIR);
    expect(leftover.sort()).toEqual(['nuevo.mp3']);
  });

  it('no tocar el audio (solo título) no borra nada del disco', async () => {
    await service.updateTrack({
      trackId: TRACK,
      userId: AUTOR,
      title: 'Nuevo título',
      storageQuota: NO_LIMIT,
    });

    const leftover = await fs.readdir(AUDIO_DIR);
    expect(leftover.sort()).toEqual(['nuevo.mp3', 'viejo.mp3']);
  });
});
