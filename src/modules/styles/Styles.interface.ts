import type { Prisma } from 'src/generated/prisma/client';

/**
 * Las columnas que devuelve toda lectura del catálogo.
 *
 * El `as const` no es decorativo: sin él TypeScript infiere
 * `{ uid: boolean, ... }` y `StylesGetPayload` no puede derivar nada. Con él,
 * sacar una columna de acá rompe el build en cada lugar que la usaba, en vez
 * de devolver `undefined` en runtime.
 */
export const STYLE_SELECT = {
  uid: true,
  name: true,
  description: true,
  categoryId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Un estilo tal como sale de la query. Derivado, no escrito a mano. */
export type Style = Prisma.StylesGetPayload<{ select: typeof STYLE_SELECT }>;

/** Lo que devuelven create / update / delete: solo el uid. */
export type StyleUidResult = Prisma.StylesGetPayload<{ select: { uid: true } }>;
