/**
 * Fase 4, tarea 4.1 — la forma de `Products.metadata Json?`.
 *
 * Postgres no valida nada de una columna `Json`: esta es la ÚNICA forma que
 * el sistema conoce. `GroupCategory.metadataSchema` dice cuál de las cuatro
 * aplica a un producto dado; `Product.metadata.validator.ts` es el único
 * lugar que lee estos tipos para decidir si un `metadata` entrante es válido.
 *
 * Lo que NO va acá porque es por PISTA y no por LANZAMIENTO: la letra es
 * `Track.lyrics`, la duración de una canción es `Track.durationSec`. Si algún
 * día se quieren `bpm` o tonalidad, van en `Track`, no en este `metadata`.
 */

export type MetadataSchemaSlug = 'sonoro' | 'visual' | 'escenico' | 'audiovisual';

/** Un crédito por rol: compositor, intérprete, productor, editor, etc. Texto
 *  libre estructurado, no un usuario de la plataforma (decisión 3 del plan). */
export type CreditEntry = { role: string; name: string };

export type SonoroMetadata = {
  label?: string;
  isrc?: string;
  instruments?: string[];
  credits?: CreditEntry[];
  /** Se migra a columna en la Fase 7. No se toca todavía (decisión 6 del plan). */
  isSold?: boolean;
};

export type VisualMetadata = {
  technique?: string;
  widthCm?: number;
  heightCm?: number;
  depthCm?: number;
  materials?: string[];
  support?: string;
  isSold?: boolean;
};

export type EscenicoMetadata = {
  durationMin?: number;
  cast?: string[];
  premiereVenue?: string;
  isSold?: boolean;
};

export type AudiovisualMetadata = {
  durationMin?: number;
  format?: string;
  crew?: CreditEntry[];
  isSold?: boolean;
};

export type ProductMetadata =
  | SonoroMetadata
  | VisualMetadata
  | EscenicoMetadata
  | AudiovisualMetadata;

/**
 * Techos de la guarda G8. Los mismos para los cuatro esquemas: ninguno de
 * los campos declarados abajo necesita un límite distinto del vecino, y un
 * solo juego de números es un solo lugar para subirlos si molestan en uso
 * real (mismo criterio que `MAX_CONTENIDO_MD` en `src/common/validation.ts`).
 */
export const METADATA_LIMITS = {
  /** Techo del `Json` serializado completo. 20 KB es generoso para texto
   *  estructurado — un lanzamiento con 10 créditos y una ficha técnica no se
   *  acerca. Sin esto, un string de 5 MB en un solo campo string vive en la
   *  base para siempre. */
  maxBytes: 20_000,
  /** Elementos por arreglo: `instruments`, `credits`, `materials`, `cast`, `crew`. */
  arrayMax: 50,
  /** `technique`, `support`, `premiereVenue`, `format`, `label`. */
  shortText: 200,
  /** `isrc`: 12 caracteres en el estándar, se deja margen sin exigir el formato exacto. */
  isrc: 20,
  /** `credits[].role/name`, `crew[].role/name`, y cada elemento de `instruments`/`materials`/`cast`. */
  nameText: 150,
  /** `widthCm`/`heightCm`/`depthCm`: 100 m en cm, techo de cordura para una obra física. */
  dimensionCm: 10_000,
  /** `durationMin`: 24 horas, techo de cordura para una función o un largometraje. */
  durationMin: 1_440,
} as const;
