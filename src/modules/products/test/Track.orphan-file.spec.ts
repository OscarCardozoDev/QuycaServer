import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Fase 5 — criterio 8 y guarda G3/G5 heredada de la Fase 2: si el handler
 * falla DESPUÉS de que multer ya escribió el archivo en disco, el archivo no
 * puede quedar huérfano.
 *
 * A propósito NO mockea `src/utils/mediaUpload`: usa un archivo real, con
 * cabecera ID3 real (pasa `looksLikeMedia`, así que `verifyUploadedFile` NO
 * lo toca), en un directorio temporal propio, y verifica con `fs.readdir` —
 * "un spec del 8 que no lista el directorio no prueba nada".
 */
describe('TrackService.createTrack — no deja huérfanos en disco (criterio 8)', () => {
  const PRODUCT = 'prod-1';
  let service: TrackService;
  let prisma: any;
  let tmpDir: string;
  let audioPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quyca-track-orphan-'));
    audioPath = path.join(tmpDir, 'subida.mp3');
    await fs.writeFile(
      audioPath,
      Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)]),
    );

    // La autoría falla — mismo criterio que "producto ajeno → 404" (criterio
    // 1), pero acá el archivo YA está escrito en disco cuando eso pasa.
    prisma = {
      products: { findFirst: jest.fn().mockResolvedValue(null) },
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

  it('un fallo posterior a la escritura (autoría) borra el archivo del disco', async () => {
    const audio = {
      path: audioPath,
      filename: 'subida.mp3',
      mimetype: 'audio/mpeg',
      originalname: 'cancion.mp3',
      fieldname: 'audio',
      size: 23,
    } as Express.Multer.File;

    await expect(
      service.createTrack({
        productId: PRODUCT,
        userId: 'otro-usuario',
        title: 'Intro',
        audio,
        // Fase 8, tarea 8.1 — campo obligatorio del caso de uso; este test
        // nunca llega a usarlo (falla antes, por autoría).
        storageQuota: { institutionId: 'inst-1', usedBytes: 0n, maxMb: null },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Listando el directorio, no asumiendo que `unlink` corrió.
    const leftover = await fs.readdir(tmpDir);
    expect(leftover).toEqual([]);
  });
});
