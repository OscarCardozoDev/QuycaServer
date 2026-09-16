import * as path from 'path';
import { promises as fs } from 'fs';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  Module,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

/**
 * Fase 5 — criterios 7 y 8, de punta a punta: el request HTTP real pasa por
 * el `FileInterceptor` real (`buildUploadOptions`, Fase 2) y escribe en
 * disco de verdad, no en un mock.
 *
 * `AUDIO_ROOT` se remapea a una carpeta descartable propia de esta suite
 * (mismo criterio que `TEST_FOLDER` en `mediaUpload.spec.ts`): la carpeta
 * real `public/audio/products` la escribe en paralelo, en su propio worker
 * de Jest, `Product.audio.spec.ts` — sin aislar, el "antes/después" de este
 * spec queda a merced de esa carrera y es un falso negativo esperando pasar
 * (ya pasó una vez en esta misma tarea). El resto del módulo
 * (`resolveFolder`, `parsePublicUrl`, `photoManagement`) sigue siendo el
 * real, así que la escritura, la lectura de magic bytes y el `unlink` que se
 * prueban acá son los de producción.
 */
const TEST_ROOT = {
  dir: '__jest_track_upload_e2e__',
  urlPrefix: '/jest-track',
};
const AUDIO_DIR = path.join(process.cwd(), 'public', TEST_ROOT.dir, 'products');

jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return { ...actual, AUDIO_ROOT: TEST_ROOT };
});

// Importados DESPUÉS del mock: `Track.controller.ts` arma `TRACK_UPLOAD_OPTIONS`
// con `AUDIO_ROOT` al cargar el módulo, así que tiene que ver ya la versión
// remapeada.
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { TrackController } from '../Track.controller';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';

// Deja pasar cualquier request y, para AuthGuard, finge una sesión — el
// objetivo de este spec es el FileInterceptor + el controller + el service,
// no la autenticación (ya cubierta en sus propios specs).
class AllowGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    req.user = { uid: 'u-autor', sub: 'u-autor' };
    req.contextRole = 'independent';
    // Fase 8, tarea 8.1 — el controller arma `storageQuota` desde
    // `ActiveInstitution` en TODO request que llega al handler (incluso el
    // que falla por MIME antes de tocar el servicio), así que hace falta
    // acá aunque este spec no ejercite la cuota.
    req.institution = {
      uid: 'inst-1',
      storageUsedBytes: 0n,
      subscriptionPlan: { maxStorageMb: null },
    };
    return true;
  }
}

const prismaMock = { products: { findFirst: jest.fn() } };

// `ProductService` va como stub: los dos casos de este spec fallan ANTES de
// llegar a `assertGroupInTenant`/`assertCategoryAccepts` (el primero por
// `audio === undefined`, el segundo por autoría) — instanciar la clase real
// pediría `PhotosService`, que no pinta en un test de multipart.
@Module({
  controllers: [TrackController],
  providers: [
    TrackService,
    { provide: ProductService, useValue: {} },
    { provide: PrismaService, useValue: prismaMock },
  ],
})
class TrackUploadTestModule {}

describe('POST /products/:uid/tracks — multipart real (criterios 7 y 8)', () => {
  let app: INestApplication;
  const prisma = prismaMock;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TrackUploadTestModule],
    })
      .overrideGuard(AuthGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantGuard)
      .useClass(AllowGuard)
      .overrideGuard(ContextRoleGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(path.join(process.cwd(), 'public', TEST_ROOT.dir), {
      recursive: true,
      force: true,
    });
  });

  // Carpeta propia de esta suite: nadie más escribe acá, así que "vacía" es
  // una aserción real, no una suposición.
  afterEach(async () => {
    await fs.rm(AUDIO_DIR, { recursive: true, force: true });
  });

  // Criterio 7 — G3: `fileFilter` descarta un MIME no permitido con
  // `cb(null, false)`, que NO dispara un error de multer: el handler recibe
  // `file === undefined`. Tiene que responder 400 explícito, nunca un
  // TypeError (que caería en un 500 genérico).
  it('un MIME no permitido responde 400 explícito, no un TypeError (500)', async () => {
    const res = await request(app.getHttpServer())
      .post('/products/prod-1/tracks')
      .field('title', 'Intro')
      .attach('audio', Buffer.from('esto no es audio, es texto plano'), {
        filename: 'evil.txt',
        contentType: 'text/plain',
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toEqual(expect.any(String));

    // El archivo nunca se escribió (fileFilter lo descartó antes de
    // `diskStorage`).
    const leftover = await fs.readdir(AUDIO_DIR).catch(() => []);
    expect(leftover).toEqual([]);
  });

  // Criterio 8 — el archivo YA se escribió (MIME válido, magic bytes
  // válidos) cuando falla la autoría (criterio 1). No puede quedar huérfano.
  it('MIME válido pero producto ajeno (404): el archivo no queda en disco', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(32)]);

    const res = await request(app.getHttpServer())
      .post('/products/prod-1/tracks')
      .field('title', 'Intro')
      .attach('audio', mp3, {
        filename: 'cancion.mp3',
        contentType: 'audio/mpeg',
      });

    expect(res.status).toBe(404);

    const leftover = await fs.readdir(AUDIO_DIR).catch(() => []);
    expect(leftover).toEqual([]);
  });
});
