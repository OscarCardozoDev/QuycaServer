/**
 * Contexto que agregan los guards, no el DTO — regla dura del proyecto: un
 * campo que provee un guard nunca va en un DTO (`userId`, `institutionId`).
 * `Track.create()` no necesita `institutionId` explícito: la extensión de
 * tenant lo inyecta en la escritura real (mismo criterio que Chapters.create,
 * `Chapter.service.ts:44`). Sí lo necesita `setAuthors`, porque
 * `assertActiveMembers` consulta `UserInstitution` directamente — bootstrap,
 * fuera del alcance de la extensión.
 */

import type { StorageQuotaContext } from './Product.interface';

export interface CreateTrackUseCase {
  productId: string;
  /** Quién sube: la obra tiene que ser suya. Criterio de `updateProductUseCase`. */
  userId: string;
  title: string;
  durationSec?: number;
  lyrics?: string;
  /** `undefined` si `fileFilter` descartó el MIME — se rechaza explícito, no TypeError. */
  audio: Express.Multer.File | undefined;
  /** Fase 8, tarea 8.1 — la arma el controller desde `ActiveInstitution`, nunca el body. */
  storageQuota: StorageQuotaContext;
}

export interface UpdateTrackUseCase {
  trackId: string;
  userId: string;
  title?: string;
  durationSec?: number;
  lyrics?: string;
  /** Si no viene, el audio ya guardado se conserva. */
  audio?: Express.Multer.File;
  /** Fase 8, tarea 8.1 — la arma el controller desde `ActiveInstitution`, nunca el body. */
  storageQuota: StorageQuotaContext;
}

export interface SetTrackAuthorsUseCase {
  trackId: string;
  userId: string;
  institutionId: string;
  authors: { userId: string; isAuthor: boolean }[];
}

export interface ReorderTracksUseCase {
  productId: string;
  userId: string;
  uids: string[];
}

/**
 * Tarea 0.4 — hermano de `SetVideoUseCase` (Product.interface.ts), con
 * `trackId` en vez de `productId`: el video baja a la pista.
 */
export interface SetTrackVideoUseCase {
  trackId: string;
  userId: string;
  /** Link externo, ya validado por `SetVideoDto` (@IsUrl + lista blanca de hosts). */
  videoUrl?: string;
  /** Archivo propio. `undefined` si `fileFilter` descartó el MIME — se
   *  rechaza explícito (G3), nunca un TypeError. */
  video?: Express.Multer.File;
  storageQuota: StorageQuotaContext;
}
