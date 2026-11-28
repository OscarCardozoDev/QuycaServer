import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MediaKind } from 'src/generated/prisma/client';
import { TrackService } from '../Track.service';
import { ProductService } from '../Product.service';
import { PrismaService } from 'src/prisma/prisma.service';

// `verifyUploadedFile` hace I/O real de disco (abre el archivo y lee los
// magic bytes). Estos son tests de UNIDAD de `createTrack` — autoría,
// categoría, trackNo — así que se mockea para no depender de un archivo real
// en cada caso. El comportamiento real de `verifyUploadedFile` ya lo prueba
// `src/utils/test/mediaUpload.spec.ts` (Fase 2).
jest.mock('src/utils/mediaUpload', () => ({
  verifyUploadedFile: jest.fn().mockResolvedValue(undefined),
}));

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const INST = 'inst-1';

// Fase 8, tarea 8.1 — plan sin límite: estos tests no ejercitan la cuota
// (eso lo hace Track.storage-quota.spec.ts), pero `storageQuota` pasó a ser
// un campo obligatorio del caso de uso — lo arma el controller, nunca el
// cliente — así que hay que pasarlo igual en cada llamada.
const NO_LIMIT = { institutionId: INST, usedBytes: 0n, maxMb: null };

function fakeAudioFile(): Express.Multer.File {
  return {
    path: '/tmp/no-existe.mp3',
    filename: 'uuid-generado.mp3',
    mimetype: 'audio/mpeg',
    originalname: 'cancion.mp3',
    fieldname: 'audio',
    size: 1234,
  } as Express.Multer.File;
}

/**
 * Fase 5, tarea 5.1 — `TrackService.createTrack`. Criterios 1, 2, 3 y 7 del
 * brief.
 */
describe('TrackService.createTrack', () => {
  let service: TrackService;
  let prisma: any;
  let productService: ProductService;

  beforeEach(async () => {
    prisma = {
      products: { findFirst: jest.fn() },
      groups: { findUnique: jest.fn() },
      groupCategory: { findUnique: jest.fn() },
      institution: { update: jest.fn().mockResolvedValue({}) },
      track: {
        aggregate: jest.fn().mockResolvedValue({ _max: { trackNo: null } }),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          track: { create: jest.fn().mockResolvedValue({ uid: 'track-1' }) },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
      ),
    };

    // ProductService REAL, instanciado sobre el mismo prisma mockeado — así
    // `assertGroupInTenant` y `assertCategoryAccepts` corren de verdad, sin
    // reimplementar su lógica acá (mismo criterio que
    // Product.update-author.spec.ts).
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

  // Criterio 1 — subir pista a un producto ajeno → 404, no 403.
  it('a quien no es autor del producto le responde 404', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    await expect(
      service.createTrack({
        productId: PRODUCT,
        userId: 'otro-usuario',
        title: 'Intro',
        audio: fakeAudioFile(),
        storageQuota: NO_LIMIT,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('la autoría se verifica en el where de la consulta, no en un if posterior', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    await service
      .createTrack({
        productId: PRODUCT,
        userId: AUTOR,
        title: 'Intro',
        audio: fakeAudioFile(),
        storageQuota: NO_LIMIT,
      })
      .catch(() => {});

    expect(prisma.products.findFirst).toHaveBeenCalledWith({
      where: { uid: PRODUCT, authors: { some: { userId: AUTOR } } },
      select: { uid: true, groupId: true, status: true },
    });
  });

  // Criterio 2 — categoría que no acepta AUDIO → 400, nombrando la categoría.
  it('una categoría que no acepta AUDIO (artes) responde 400', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      groupId: 'grupo-artes',
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-artes' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Artes Plásticas',
      mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO],
      metadataSchema: 'visual',
    });

    await expect(
      service.createTrack({
        productId: PRODUCT,
        userId: AUTOR,
        title: 'Intro',
        audio: fakeAudioFile(),
        storageQuota: NO_LIMIT,
      }),
    ).rejects.toThrow('Un producto de Artes Plásticas no acepta audio');
  });

  // Criterio 3 — trackNo lo asigna el servidor como max + 1.
  it('la primera pista de un lanzamiento arranca en trackNo 1', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      groupId: 'grupo-musica',
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-musica' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Música',
      mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE],
      metadataSchema: 'sonoro',
    });
    prisma.track.aggregate.mockResolvedValue({ _max: { trackNo: null } });

    let createdData: any;
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          track: {
            create: jest.fn((args: any) => {
              createdData = args.data;
              return Promise.resolve({ uid: 'track-1', ...args.data });
            }),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    await service.createTrack({
      productId: PRODUCT,
      userId: AUTOR,
      title: 'Intro',
      audio: fakeAudioFile(),
      storageQuota: NO_LIMIT,
    });

    expect(createdData.trackNo).toBe(1);
  });

  it('la cuarta pista de un lanzamiento con 3 pistas activas es max + 1 = 4', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      groupId: 'grupo-musica',
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-musica' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Música',
      mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE],
      metadataSchema: 'sonoro',
    });
    prisma.track.aggregate.mockResolvedValue({ _max: { trackNo: 3 } });

    let createdData: any;
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          track: {
            create: jest.fn((args: any) => {
              createdData = args.data;
              return Promise.resolve({ uid: 'track-4', ...args.data });
            }),
          },
          products: { update: jest.fn().mockResolvedValue({}) },
        }),
    );

    // El caso de uso NO tiene un campo `trackNo`: aunque un cliente lo
    // mandara en el body, `CreateTrackDto` no lo declara y
    // `forbidNonWhitelisted` (main.ts) lo rechaza antes de llegar acá — ver
    // Track.dto.spec.ts. Estructuralmente, no hay forma de que un valor del
    // cliente llegue a esta función.
    await service.createTrack({
      productId: PRODUCT,
      userId: AUTOR,
      title: 'Pista 4',
      audio: fakeAudioFile(),
      storageQuota: NO_LIMIT,
    });

    expect(createdData.trackNo).toBe(4);
  });

  // El producto padre se marca PENDING y se limpia el feedback.
  it('marca el producto PENDING y limpia el feedback', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      groupId: 'grupo-musica',
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-musica' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Música',
      mediaKinds: [MediaKind.AUDIO],
      metadataSchema: 'sonoro',
    });

    const productsUpdate = jest.fn().mockResolvedValue({});
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          track: { create: jest.fn().mockResolvedValue({ uid: 'track-1' }) },
          products: { update: productsUpdate },
        }),
    );

    await service.createTrack({
      productId: PRODUCT,
      userId: AUTOR,
      title: 'Intro',
      audio: fakeAudioFile(),
      storageQuota: NO_LIMIT,
    });

    expect(productsUpdate).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
      data: { status: 'PENDING', submittedAt: expect.any(Date), feedback: null },
    });
  });

  // Fase 7, tarea 7.1 — un DRAFT tiene que poder acumular pistas SIN salir
  // de DRAFT: si la primera subida lo mandara a PENDING, la cola del
  // docente vería el mismo "lanzamiento a medias" que DRAFT existe para
  // evitar. `statusDataAfterEdit` es real acá (ProductService instanciado,
  // no un stub), así que ejercita la lógica de verdad, no una promesa.
  it('un producto DRAFT sigue DRAFT tras subir la primera pista', async () => {
    prisma.products.findFirst.mockResolvedValue({
      uid: PRODUCT,
      groupId: 'grupo-musica',
      status: 'DRAFT',
    });
    prisma.groups.findUnique.mockResolvedValue({ categoryId: 'cat-musica' });
    prisma.groupCategory.findUnique.mockResolvedValue({
      name: 'Música',
      mediaKinds: [MediaKind.AUDIO],
      metadataSchema: 'sonoro',
    });

    const productsUpdate = jest.fn().mockResolvedValue({});
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          track: { create: jest.fn().mockResolvedValue({ uid: 'track-1' }) },
          products: { update: productsUpdate },
        }),
    );

    await service.createTrack({
      productId: PRODUCT,
      userId: AUTOR,
      title: 'Intro',
      audio: fakeAudioFile(),
      storageQuota: NO_LIMIT,
    });

    expect(productsUpdate).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
      data: { status: 'DRAFT', feedback: null },
    });
  });

  // Criterio 7 — G3: `fileFilter` descarta un MIME no permitido con
  // `cb(null, false)`, que NO es un error de multer: el handler recibe
  // `file === undefined`. Tiene que ser un 400 explícito, nunca un
  // TypeError al leer `audio.path`.
  it('sin audio (MIME rechazado por el fileFilter) responde 400 explícito, no TypeError', async () => {
    await expect(
      service.createTrack({
        productId: PRODUCT,
        userId: AUTOR,
        title: 'Intro',
        audio: undefined,
        storageQuota: NO_LIMIT,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Ni una consulta a la base: el chequeo corta antes de tocar Prisma.
    expect(prisma.products.findFirst).not.toHaveBeenCalled();
  });
});
