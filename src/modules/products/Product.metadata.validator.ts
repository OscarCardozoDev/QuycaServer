import { BadRequestException } from '@nestjs/common';
import {
  METADATA_LIMITS,
  MetadataSchemaSlug,
} from 'src/modules/products/Product.metadata.interface';

/**
 * Fase 4, tarea 4.2 — guarda G8.
 *
 * Whitelist de claves por esquema, techo de bytes del `Json` serializado y
 * techo de elementos en los arreglos. Función pura sobre `unknown`, mismo
 * criterio que `ReviewBlocksConstraint`
 * (`src/modules/book-reviews/BookReview.validator.ts`): una clave desconocida
 * se rechaza, nunca se guarda "por si acaso".
 *
 * A propósito NO usa el `discriminator` de `class-transformer`: el plan de
 * reseñas (guarda G2, `documentacion/Raw/Planes/2026-09-13-biblioteca-resenas.md`)
 * ya lo descartó por fallar en silencio dentro de arreglos.
 *
 * El esquema no lo manda el cliente — lo resuelve `ProductService` desde
 * `GroupCategory.metadataSchema`, igual que `assertCategoryAccepts` resuelve
 * `mediaKinds`. Por eso esta función recibe el slug ya resuelto, no un DTO.
 */

/** Un objeto de verdad: ni `null`, ni un arreglo (`typeof [] === 'object'`). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function isOptionalString(value: unknown, maxLength: number): boolean {
  return value === undefined || isString(value, maxLength);
}

/** Número finito dentro de [0, max]. Ninguno de los campos numéricos del
 *  metadata (dimensiones, duración) tiene sentido negativo. */
function isNonNegativeNumber(value: unknown, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}

function isOptionalNumber(value: unknown, max: number): boolean {
  return value === undefined || isNonNegativeNumber(value, max);
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

/** Techo de elementos Y de longitud de cada elemento, mismo criterio que
 *  `BLOCK_LIMITS.quotes`/`chapters` en BookReview. */
function isStringArray(value: unknown, maxItemLength: number): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= METADATA_LIMITS.arrayMax &&
      value.every((item) => isString(item, maxItemLength)))
  );
}

/** `credits[]` / `crew[]`: cada elemento es `{ role, name }`, sin claves de más. */
function isCreditEntry(item: unknown): boolean {
  return (
    isRecord(item) &&
    Object.keys(item).every((k) => k === 'role' || k === 'name') &&
    isString(item.role, METADATA_LIMITS.nameText) &&
    isString(item.name, METADATA_LIMITS.nameText)
  );
}

function isCreditArray(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= METADATA_LIMITS.arrayMax &&
      value.every(isCreditEntry))
  );
}

type FieldValidator = (value: unknown) => boolean;

/**
 * Un validador por clave, por esquema. La whitelist ES este objeto: una clave
 * que no aparece acá para el esquema dado se rechaza en
 * `validateMetadataAgainstSchema`, nunca se guarda.
 */
const SCHEMA_FIELDS: Record<MetadataSchemaSlug, Record<string, FieldValidator>> = {
  sonoro: {
    label: (v) => isOptionalString(v, METADATA_LIMITS.shortText),
    isrc: (v) => isOptionalString(v, METADATA_LIMITS.isrc),
    instruments: (v) => isStringArray(v, METADATA_LIMITS.nameText),
    credits: (v) => isCreditArray(v),
    isSold: (v) => isOptionalBoolean(v),
  },
  visual: {
    technique: (v) => isOptionalString(v, METADATA_LIMITS.shortText),
    widthCm: (v) => isOptionalNumber(v, METADATA_LIMITS.dimensionCm),
    heightCm: (v) => isOptionalNumber(v, METADATA_LIMITS.dimensionCm),
    depthCm: (v) => isOptionalNumber(v, METADATA_LIMITS.dimensionCm),
    materials: (v) => isStringArray(v, METADATA_LIMITS.nameText),
    support: (v) => isOptionalString(v, METADATA_LIMITS.shortText),
    isSold: (v) => isOptionalBoolean(v),
  },
  escenico: {
    durationMin: (v) => isOptionalNumber(v, METADATA_LIMITS.durationMin),
    cast: (v) => isStringArray(v, METADATA_LIMITS.nameText),
    premiereVenue: (v) => isOptionalString(v, METADATA_LIMITS.shortText),
    isSold: (v) => isOptionalBoolean(v),
  },
  audiovisual: {
    durationMin: (v) => isOptionalNumber(v, METADATA_LIMITS.durationMin),
    format: (v) => isOptionalString(v, METADATA_LIMITS.shortText),
    crew: (v) => isCreditArray(v),
    isSold: (v) => isOptionalBoolean(v),
  },
};

function isKnownSchema(slug: string): slug is MetadataSchemaSlug {
  return slug in SCHEMA_FIELDS;
}

/**
 * Valida `metadata` contra el esquema resuelto de la categoría del producto.
 * `metadataSchema` viene de `GroupCategory.metadataSchema` (null en
 * `literatura`, que tiene su propio módulo).
 *
 * Lanza `BadRequestException` en la primera violación: clave desconocida,
 * `Json` serializado por encima del techo, tipo inválido o arreglo por
 * encima del techo de elementos.
 */
export function validateMetadataAgainstSchema(
  metadataSchema: string | null,
  metadata: unknown,
): void {
  // Sin metadata no hay nada que validar — es el estado inicial de todo
  // producto antes de llenar la ficha.
  if (metadata === undefined || metadata === null) return;

  if (!metadataSchema || !isKnownSchema(metadataSchema)) {
    throw new BadRequestException(
      'Esta categoría no admite metadatos para sus productos',
    );
  }

  if (!isRecord(metadata)) {
    throw new BadRequestException('El metadata debe ser un objeto');
  }

  // Techo de bytes ANTES de mirar claves: un campo de texto libre gigante en
  // una clave por lo demás válida también tiene que caer acá.
  const bytes = Buffer.byteLength(JSON.stringify(metadata), 'utf8');
  if (bytes > METADATA_LIMITS.maxBytes) {
    throw new BadRequestException(
      `El metadata supera el máximo de ${METADATA_LIMITS.maxBytes} bytes (tiene ${bytes})`,
    );
  }

  const validators = SCHEMA_FIELDS[metadataSchema];
  const allowedKeys = Object.keys(validators);

  const unknownKey = Object.keys(metadata).find(
    (key) => !allowedKeys.includes(key),
  );
  if (unknownKey) {
    throw new BadRequestException(
      `"${unknownKey}" no es una clave válida para los metadatos de esta categoría`,
    );
  }

  for (const [key, isValid] of Object.entries(validators)) {
    if (!isValid(metadata[key])) {
      throw new BadRequestException(
        `El campo "${key}" del metadata no tiene un formato válido`,
      );
    }
  }
}
