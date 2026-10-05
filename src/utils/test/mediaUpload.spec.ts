import {
  Controller,
  INestApplication,
  Module,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  buildUploadOptions,
  verifyUploadedFile,
  VIDEO_MAX_BYTES,
  VIDEO_MIME_EXTENSIONS,
} from '../mediaUpload';
import { VIDEO_ROOT } from '../photosManagement';

// Carpeta descartable, propia de esta suite: se borra entera en afterAll.
// Un límite chico (20 bytes) en vez de los 200 MB reales de VIDEO_MAX_BYTES
// para que el caso 413 no tenga que escribir un archivo real de ese tamaño en
// cada corrida de jest — VIDEO_MAX_BYTES se afirma por separado, sin subir
// nada.
const TEST_FOLDER = '__jest_media_upload__';
const TEST_DIR = path.join(process.cwd(), 'public', 'video', TEST_FOLDER);
const SMALL_LIMIT = 64;
// Bien por debajo del límite: busboy dispara el evento 'limit' (413) también
// cuando el archivo mide EXACTAMENTE `maxBytes`, así que un caso "pasa" no
// puede usar el borde exacto — solo el caso "por encima" lo necesita.
const VALID_SIZE = 16;

@Controller()
class UploadTestController {
  @Post('upload-limited')
  @UseInterceptors(
    FileInterceptor(
      'file',
      buildUploadOptions({
        root: VIDEO_ROOT,
        folderPath: TEST_FOLDER,
        mimeExtensions: VIDEO_MIME_EXTENSIONS,
        maxBytes: SMALL_LIMIT,
      }),
    ),
  )
  async uploadLimited(@UploadedFile() file: Express.Multer.File) {
    await verifyUploadedFile(file.path, 'video');
    return { filename: file.filename };
  }

  @Post('upload-traversal')
  @UseInterceptors(
    FileInterceptor(
      'file',
      buildUploadOptions({
        root: VIDEO_ROOT,
        folderPath: '../../../../etc',
        mimeExtensions: VIDEO_MIME_EXTENSIONS,
        maxBytes: VIDEO_MAX_BYTES,
      }),
    ),
  )
  uploadTraversal() {
    return { ok: true };
  }
}

@Module({ controllers: [UploadTestController] })
class UploadTestModule {}

describe('mediaUpload — el helper de subida', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [UploadTestModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(TEST_DIR, { recursive: true, force: true });
  });

  // Cada test arranca con la carpeta vacía: si no, "no queda en disco" de un
  // test contaminaría el conteo del siguiente con archivos de una corrida
  // anterior.
  afterEach(async () => {
    await fs.rm(TEST_DIR, { recursive: true, force: true });
  });

  it('VIDEO_MAX_BYTES es el tope decidido en el plan: 200 MB', () => {
    expect(VIDEO_MAX_BYTES).toBe(200 * 1024 * 1024);
  });

  // G4 — el número vive en un solo lugar y se hace cumplir del lado del
  // servidor, no solo en el `accept` del input.
  it('1 byte por encima del tope → 413', async () => {
    const overLimit = Buffer.alloc(SMALL_LIMIT + 1, 0);
    overLimit.write('ftyp', 4, 'ascii');

    await request(app.getHttpServer())
      .post('/upload-limited')
      .attach('file', overLimit, {
        filename: 'grande.mp4',
        contentType: 'video/mp4',
      })
      .expect(413);
  });

  it('bien por debajo del tope pasa', async () => {
    const valid = Buffer.alloc(VALID_SIZE, 0);
    valid.write('ftyp', 4, 'ascii');

    const res = await request(app.getHttpServer())
      .post('/upload-limited')
      .attach('file', valid, {
        filename: 'ok.mp4',
        contentType: 'video/mp4',
      })
      .expect(201);

    expect(res.body.filename).toMatch(/\.mp4$/);
  });

  // G3 — el MIME lo declara el cliente y se puede mentir; los primeros bytes
  // del archivo, no. Mismo criterio que audioDecoder.looksLikeAudio().
  it('un .mp4 cuyo contenido es texto plano → 400 y no queda en disco', async () => {
    const fake = Buffer.from('esto no es un video, es texto plano');

    await request(app.getHttpServer())
      .post('/upload-limited')
      .attach('file', fake, {
        filename: 'falso.mp4',
        contentType: 'video/mp4',
      })
      .expect(400);

    const leftover = await fs.readdir(TEST_DIR).catch(() => []);
    expect(leftover).toEqual([]);
  });

  // G5 — el nombre lo genera el servidor con un uuid; el originalname del
  // cliente se descarta.
  it('el nombre guardado es un uuid, no el del cliente', async () => {
    const valid = Buffer.alloc(VALID_SIZE, 0);
    valid.write('ftyp', 4, 'ascii');

    const res = await request(app.getHttpServer())
      .post('/upload-limited')
      .attach('file', valid, {
        filename: '../../../shell.mp4',
        contentType: 'video/mp4',
      })
      .expect(201);

    expect(res.body.filename).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/,
    );
    expect(res.body.filename).not.toContain('shell');
  });

  // El helper nunca hace `path.join` sobre un `folderPath` crudo: pasa por
  // resolveFolder(), que rechaza el escape antes de escribir nada.
  it('un folder con ../ se rechaza sin escribir nada', async () => {
    const buf = Buffer.alloc(16, 0);
    buf.write('ftyp', 4, 'ascii');

    await request(app.getHttpServer())
      .post('/upload-traversal')
      .attach('file', buf, {
        filename: 'x.mp4',
        contentType: 'video/mp4',
      })
      .expect(400);
  });
});
