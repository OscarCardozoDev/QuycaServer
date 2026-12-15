import type { $Enums } from 'src/generated/prisma/client';

/** Los bloques de texto. `title` es editable por el estudiante: eso es lo que
 *  deja agregar una sección "Personajes" sin un tipo nuevo ni una migración. */
export type TextBlock = {
  id: string;
  type: 'SUMMARY' | 'REVIEW' | 'NOTES';
  title: string;
  text: string;
};

/** Las frases favoritas. */
export type QuotesBlock = {
  id: string;
  type: 'QUOTES';
  title: string;
  items: { text: string; page?: number; note?: string }[];
};

/** El resumen por capítulo. */
export type ChaptersBlock = {
  id: string;
  type: 'CHAPTERS';
  title: string;
  items: { number: number; title: string; text: string }[];
};

export type ReviewBlock = TextBlock | QuotesBlock | ChaptersBlock;

export const BLOCK_LIMITS = {
  blocks: 30, // secciones por reseña
  quotes: 50, // frases por bloque
  chapters: 120, // capítulos por bloque
  text: 8_000, // caracteres de un bloque de texto
  quoteText: 1_000,
  chapterText: 4_000,
  title: 120,
  note: 500,
  id: 40,
  /**
   * Techo GLOBAL de caracteres sumando todos los textos de todos los bloques.
   *
   * Los topes de arriba solos no alcanzan: 30 bloques x 120 capítulos x 4.000
   * caracteres son 14 MB que pasarían campo por campo. Este es el límite que
   * de verdad acota el tamaño de la fila.
   */
  totalChars: 200_000,
} as const;

/* =========================
 * CASOS DE USO
 *
 * Vivían dentro de los services con el sufijo `*Input`. Los tres ganan su
 * existencia (contexto de guards y conversión `string` -> `Date`), pero el
 * lugar y el nombre ahora son los mismos que en el resto del backend.
 * Ver documentacion/Decisiones/Tipos-DTO-Interface-y-Prisma.md
 * ========================= */

export type CreateBookReviewUseCase = {
  bookId: string;
  authorId: string;
  institutionId: string;
  rating?: number;
  startedAt?: Date;
  finishedAt?: Date;
  blocks?: ReviewBlock[];
};

export type UpdateBookReviewUseCase = {
  status?: $Enums.ReviewStatus;
  rating?: number;
  startedAt?: Date;
  finishedAt?: Date;
  blocks?: ReviewBlock[];
};

export type GetOrCreateBookUseCase = {
  title: string;
  author: string;
  genre?: string;
  publishedAt?: number;
  pages?: number;
  /** Uid de una foto ya subida por `POST /photos/create` con `folder: 'books'`. */
  coverPhotoId?: string;
  institutionId: string;
};
