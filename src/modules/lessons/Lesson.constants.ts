import { LessonStatus } from 'src/generated/prisma/client';

/**
 * Estados en los que el autor todavía puede editar su propia lección.
 *
 * Tipado contra el enum del schema y no como `string[]` suelto: si mañana
 * `LessonStatus` pierde un valor, esto deja de compilar en vez de comparar
 * contra un estado que ya no existe.
 */
export const AUTHOR_EDITABLE_STATUSES: LessonStatus[] = [
  LessonStatus.DRAFT,
  LessonStatus.REJECTED,
];
