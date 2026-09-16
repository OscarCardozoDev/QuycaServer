import { ProductStatus, ReleaseType } from 'src/generated/prisma/client';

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
    isSold?: boolean;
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
  /** Audio de la obra (categoria `musica`). El data-URL lo valida audioDecoder. */
  audio?: { base64: string };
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
    isSold?: boolean;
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
  /** Audio nuevo. Si no viene, el que ya estaba se conserva. */
  audio?: { base64: string };
}

export interface UpdateStatusUseCase {
  uid: string;
  status: ProductStatus;
  feedback?: string;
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
