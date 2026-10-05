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
 * Fase 6, tarea 6.1 — criterio 4, de punta a punta: el request HTTP real
 * pasa por el `FileInterceptor` real (`buildUploadOptions`, Fase 2) y
 * escribe en disco de verdad, no en un mock.
 *
 * `VIDEO_ROOT` se remapea a una carpeta descartable propia de esta suite
 * (mismo criterio que `AUDIO_ROOT` en `Track.upload.e2e.spec.ts`): la
 * carpeta real `public/video/products` la puede escribir otra suite en
 * paralelo, en otro worker de Jest — ya pasó una carrera real con
 * `public/audio/products` en la Fase 5, y no hay que repetirla acá.
 */
const TEST_ROOT = {
  dir: '__jest_product_video_upload_e2e__',
  urlPrefix: '/jest-product-video',
};
const VIDEO_DIR = path.join(process.cwd(), 'public', TEST_ROOT.dir, 'products');

jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return { ...actual, VIDEO_ROOT: TEST_ROOT };
});

// Importados DESPUÉS del mock: `Product.controller.ts` arma
// `VIDEO_UPLOAD_OPTIONS` con `VIDEO_ROOT` al cargar el módulo, así que
// tiene que ver ya la versión remapeada.
import { AuthGuard } from 'src/guards/jwt.guard';
import { TenantGuard } from 'src/tenant/tenant.guard';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { ProductController } from '../Product.controller';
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

const prismaMock = { products: { findFirst: jest.fn(), update: jest.fn() } };

// `ProductService` real: los dos casos de este spec fallan ANTES de llegar
// a `assertGroupInTenant`/`assertCategoryAccepts` (el primero por
// `video === undefined && videoUrl === undefined`, el segundo por
// autoría) — `PhotosService` va como stub porque no pinta en un test de
// multipart de video.
@Module({
  controllers: [ProductController],
  providers: [
    ProductService,
    { provide: PhotosService, useValue: {} },
    { provide: PrismaService, useValue: prismaMock },
  ],
})
class ProductVideoUploadTestModule {}

describe('PUT /products/:uid/video — multipart real (criterio 4)', () => {
  let app: INestApplication;
  const prisma = prismaMock;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ProductVideoUploadTestModule],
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
    await fs.rm(VIDEO_DIR, { recursive: true, force: true });
    prisma.products.findFirst.mockReset();
    prisma.products.update.mockReset();
  });

  // G3: `fileFilter` descarta un MIME no permitido con `cb(null, false)`,
  // que NO dispara un error de multer: el handler recibe
  // `video === undefined`. Sin `videoUrl` en el body tampoco, tiene que
  // responder 400 explícito, nunca un TypeError (que caería en un 500).
  it('un MIME no permitido responde 400 explícito, no un TypeError (500)', async () => {
    const res = await request(app.getHttpServer())
      .put('/products/prod-1/video')
      .attach('video', Buffer.from('esto no es video, es texto plano'), {
        filename: 'evil.txt',
        contentType: 'text/plain',
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toEqual(expect.any(String));
    // Nunca llega a tocar la base: el 400 sale antes de cualquier consulta.
    expect(prisma.products.findFirst).not.toHaveBeenCalled();

    // El archivo nunca se escribió (fileFilter lo descartó antes de
    // diskStorage).
    const leftover = await fs.readdir(VIDEO_DIR).catch(() => []);
    expect(leftover).toEqual([]);
  });

  // El archivo YA se escribió (MIME válido, magic bytes válidos) cuando
  // falla la autoría. No puede quedar huérfano.
  it('MIME válido pero producto ajeno (404): el archivo no queda en disco', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    const mp4 = Buffer.alloc(20);
    mp4.write('ftyp', 4, 'ascii');

    const res = await request(app.getHttpServer())
      .put('/products/prod-1/video')
      .attach('video', mp4, { filename: 'obra.mp4', contentType: 'video/mp4' });

    expect(res.status).toBe(404);

    const leftover = await fs.readdir(VIDEO_DIR).catch(() => []);
    expect(leftover).toEqual([]);
  });
});
