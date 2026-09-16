import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProductService } from '../Product.service';

/**
 * Tarea 0.5 — `DELETE /products/:uid`. Lógica pura del servicio:
 * `photoManagement.remove` se mockea (mismo criterio que
 * `Product.video.spec.ts`), `ownFileSizeBytes` queda real: sin el archivo en
 * disco resuelve `0n` sola (try/catch interno), no hace falta mockearla.
 */
jest.mock('src/utils/photosManagement', () => {
  const actual = jest.requireActual('src/utils/photosManagement');
  return {
    ...actual,
    photoManagement: {
      ...actual.photoManagement,
      remove: jest.fn().mockResolvedValue(undefined),
    },
  };
});

const { photoManagement } = jest.requireMock('src/utils/photosManagement') as {
  photoManagement: { remove: jest.Mock };
};

const PRODUCT = 'prod-1';
const AUTOR = 'u-autor';
const INST = 'inst-1';

const DRAFT_PRODUCT = {
  uid: PRODUCT,
  status: 'DRAFT',
  videoUrl: '/video/products/vid.mp4',
  photos: [{ photoId: 'photo-1', photo: { url: '/images/products/x.jpg' } }],
  tracks: [{ uid: 'track-1', audioUrl: '/audio/products/a.mp3' }],
};

describe('ProductService.deleteProduct (Tarea 0.5)', () => {
  let service: ProductService;
  let prisma: any;

  beforeEach(() => {
    jest.clearAllMocks();
    photoManagement.remove.mockResolvedValue(undefined);

    prisma = {
      products: {
        findFirst: jest.fn(),
        delete: jest.fn().mockResolvedValue({}),
      },
      trackAuthor: { deleteMany: jest.fn().mockResolvedValue({}) },
      track: { deleteMany: jest.fn().mockResolvedValue({}) },
      productPhoto: { deleteMany: jest.fn().mockResolvedValue({}) },
      productStyle: { deleteMany: jest.fn().mockResolvedValue({}) },
      userProduct: { deleteMany: jest.fn().mockResolvedValue({}) },
      photos: { deleteMany: jest.fn().mockResolvedValue({}) },
      institution: { update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((fn) => fn(prisma)),
    };

    service = new ProductService(prisma, {} as any);
  });

  it('borra un DRAFT propio: vacía las tablas puente, borra la fila y limpia los archivos de sus pistas, su video y sus fotos', async () => {
    prisma.products.findFirst.mockResolvedValue(DRAFT_PRODUCT);

    const result = await service.deleteProduct(PRODUCT, AUTOR, INST);

    expect(result).toEqual({ success: true });

    // Las filas puente y las pistas se vacían ANTES del delete (FK RESTRICT).
    expect(prisma.trackAuthor.deleteMany).toHaveBeenCalledWith({
      where: { trackId: { in: ['track-1'] } },
    });
    expect(prisma.track.deleteMany).toHaveBeenCalledWith({
      where: { uid: { in: ['track-1'] } },
    });
    expect(prisma.productPhoto.deleteMany).toHaveBeenCalledWith({
      where: { productId: PRODUCT },
    });
    expect(prisma.productStyle.deleteMany).toHaveBeenCalledWith({
      where: { productId: PRODUCT },
    });
    expect(prisma.userProduct.deleteMany).toHaveBeenCalledWith({
      where: { productId: PRODUCT },
    });
    expect(prisma.photos.deleteMany).toHaveBeenCalledWith({
      where: { uid: { in: ['photo-1'] } },
    });
    expect(prisma.products.delete).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
    });

    // Los tres archivos de disco: audio de la pista, video propio y foto.
    expect(photoManagement.remove).toHaveBeenCalledWith('a.mp3', 'products', {
      dir: 'audio',
      urlPrefix: '/audio',
    });
    expect(photoManagement.remove).toHaveBeenCalledWith('vid.mp4', 'products', {
      dir: 'video',
      urlPrefix: '/video',
    });
    expect(photoManagement.remove).toHaveBeenCalledWith('x.jpg', 'products');
  });

  it('producto de otro autor → 404, y la autoría viaja en el where de la consulta', async () => {
    prisma.products.findFirst.mockResolvedValue(null);

    await expect(
      service.deleteProduct(PRODUCT, 'otro-usuario', INST),
    ).rejects.toBeInstanceOf(NotFoundException);

    // No un `if` posterior: el filtro de autoría va en el `where` de la
    // misma consulta que trae el producto.
    expect(prisma.products.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uid: PRODUCT, authors: { some: { userId: 'otro-usuario' } } },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['PENDING', 'APPROVED', 'REJECTED'])(
    'producto propio en %s → 400, no se borra',
    async (status) => {
      prisma.products.findFirst.mockResolvedValue({
        ...DRAFT_PRODUCT,
        status,
      });

      await expect(
        service.deleteProduct(PRODUCT, AUTOR, INST),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.products.delete).not.toHaveBeenCalled();
    },
  );

  it('un unlink que rechaza no impide que la fila ya borrada quede borrada', async () => {
    prisma.products.findFirst.mockResolvedValue(DRAFT_PRODUCT);
    photoManagement.remove.mockRejectedValue(new Error('ya no está'));

    await expect(service.deleteProduct(PRODUCT, AUTOR, INST)).resolves.toEqual({
      success: true,
    });

    // La fila se borró en la transacción, que ya corrió y no depende del
    // unlink (que pasa después, best-effort).
    expect(prisma.products.delete).toHaveBeenCalledWith({
      where: { uid: PRODUCT },
    });
  });
});
