import {
  Prisma,
  ProductStatus,
  ReleaseType,
} from 'src/generated/prisma/client';

export { ReleaseType };

export { ProductStatus };

/* =========================
 * CASOS DE USO
 * ========================= */

export interface CreateProductUseCase {
  product: {
    name: string;
    description: string;
    price?: number;
    madeAt: Date;
    groupId: string;
    /** SINGLE | EP | ALBUM. Lo valida `assertReleaseType` contra la categoría. */
    releaseType?: ReleaseType;
    /**
     * Ficha técnica. La forma la decide `GroupCategory.metadataSchema`, que
     * resuelve el servidor: por eso viaja como objeto opaco hasta
     * `assertMetadataValid` y no como un tipo cerrado acá.
     */
    metadata?: Record<string, unknown>;
  };
  authors: {
    userId: string;
    isAuthor: boolean;
  }[];
  styles?: string[];
  images?: {
    base64: string;
    name: string;
    folder: string;
    isMain?: boolean;
  }[];
  institutionId: string;
}

export interface UpdateProductImageUseCase {
  uid?: string;
  base64?: string;
  name?: string;
  folder?: string;
  isMain: boolean;
  isExisting: boolean;
}

export interface UpdateProductUseCase {
  productId: string;
  /** Quién edita: la obra tiene que ser suya. Ver `updateProductUseCase`. */
  userId: string;
  data: {
    name?: string;
    description?: string;
    price?: number;
    madeAt?: Date;
    /** SINGLE | EP | ALBUM. Ver `CreateProductUseCase.product.releaseType`. */
    releaseType?: ReleaseType;
    /** Ficha técnica. Ver `CreateProductUseCase.product.metadata`. */
    metadata?: Record<string, unknown>;
  };
  authors?: {
    userId: string;
    isAuthor: boolean;
  }[];
  styles?: string[];
  images?: UpdateProductImageUseCase[];
}

export interface UpdateStatusUseCase {
  uid: string;
  status: ProductStatus;
  feedback?: string;
  /** Quien revisa, del JWT: no puede revisar una obra propia. */
  reviewerUid: string;
  /** Rol del revisor en la institución activa: fija el alcance de la cola. */
  contextRole: string;
}

/**
 * Fase 6, tarea 6.1 — `PUT /products/:uid/video`. `userId` lo agrega el
 * guard (la obra tiene que ser suya, criterio de `updateProductUseCase`).
 * `videoUrl` y `video` son mutuamente exclusivos: el servicio exige que
 * venga uno de los dos y prioriza el archivo si llegaran ambos.
 */
/**
 * Fase 8, tarea 8.1 — cuota de almacenamiento. El controller la arma desde
 * `ActiveInstitution` (`institution.uid`, `institution.storageUsedBytes`,
 * `institution.subscriptionPlan.maxStorageMb`), que ya resolvió `TenantGuard`
 * — **nunca** un valor del body: un `maxStorageMb` en el DTO es cuota
 * ilimitada para cualquiera, la misma regla que ya aplica `maxGroups` en
 * `CreateGroupUseCase`.
 */
export interface StorageQuotaContext {
  institutionId: string;
  usedBytes: bigint;
  maxMb: number | null;
}

export interface SetVideoUseCase {
  productId: string;
  userId: string;
  /** Link externo, ya validado por `SetVideoDto` (@IsUrl + lista blanca de hosts). */
  videoUrl?: string;
  /** Archivo propio. `undefined` si `fileFilter` descartó el MIME — se
   *  rechaza explícito (G3), nunca un TypeError. */
  video?: Express.Multer.File;
  storageQuota: StorageQuotaContext;
}

/* =========================
 * RETORNOS DE LECTURA (derivados del select)
 * ========================= */

const MAIN_PHOTO_SELECT = {
  where: { isMain: true },
  select: { photo: { select: { uid: true, name: true, url: true } } },
} as const;

const AUTHORS_SELECT = {
  select: {
    isAuthor: true,
    user: { select: { uid: true, name: true, lastName: true } },
  },
} as const;

/** `GET /products/review-queue`. */
export const REVIEW_QUEUE_SELECT = {
  uid: true,
  name: true,
  submittedAt: true,
  createdAt: true,
  group: { select: { uid: true, name: true } },
  authors: AUTHORS_SELECT,
  photos: MAIN_PHOTO_SELECT,
} as const;

export type ReviewQueueItem = Prisma.ProductsGetPayload<{
  select: typeof REVIEW_QUEUE_SELECT;
}>;

export type ReviewQueue = {
  total: number;
  byGroup: { groupId: string; groupName: string; count: number }[];
  items: ReviewQueueItem[];
};

/** `GET /products/recent`: la forma de `getGalleryHome` más el grupo. */
export const RECENT_PRODUCT_SELECT = {
  uid: true,
  name: true,
  madeAt: true,
  group: { select: { uid: true, name: true } },
  authors: AUTHORS_SELECT,
  photos: MAIN_PHOTO_SELECT,
} as const;

export type RecentProduct = Prisma.ProductsGetPayload<{
  select: typeof RECENT_PRODUCT_SELECT;
}>;
