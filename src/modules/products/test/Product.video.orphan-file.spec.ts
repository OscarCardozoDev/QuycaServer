import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';

/**
 * Fase 6, tarea 6.1 — mismo criterio que `Track.orphan-file.spec.ts`: si el
 * handler falla DESPUÉS de que multer ya escribió el archivo en disco (acá,
 * porque la obra no es del usuario), el video no puede quedar huérfano.
 *
 * A propósito NO mockea `src/utils/mediaUpload`: usa un archivo real, con
 * la caja "ftyp" real (pasa `looksLikeMedia`, así que `verifyUploadedFile`
 * NO lo toca), en un directorio temporal propio, y verifica con
 * `fs.readdir` — "un spec del criterio 4 que no lista el directorio no
 * prueba nada".
 */
describe('ProductService.setVideo — no deja huérfanos en disco (criterio 4)', () => {
  const PRODUCT = 'prod-1';
  let service: ProductService;
  let prisma: any;
  let tmpDir: string;
  let videoPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'quyca-video-orphan-'));
    videoPath = path.join(tmpDir, 'subida.mp4');

    // Caja "ftyp" en el offset 4 — la firma que looksLikeMedia('video') exige.
    const header = Buffer.alloc(20);
    header.write('ftyp', 4, 'ascii');
    await fs.writeFile(videoPath, header);

    // La autoría falla — mismo criterio que "producto ajeno → 404", pero
    // acá el archivo YA está escrito en disco cuando eso pasa.
    prisma = {
      products: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    service = new ProductService(prisma, {} as any);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('un fallo posterior a la escritura (autoría) borra el archivo del disco', async () => {
    const video = {
      path: videoPath,
      filename: 'subida.mp4',
      mimetype: 'video/mp4',
      originalname: 'obra.mp4',
      fieldname: 'video',
      size: 20,
    } as Express.Multer.File;

    await expect(
      service.setVideo({
        productId: PRODUCT,
        userId: 'otro-usuario',
        video,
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
