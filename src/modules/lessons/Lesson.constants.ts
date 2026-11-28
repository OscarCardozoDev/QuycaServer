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

/**
 * Herramientas y juegos de Quyca que una lección puede recomendar. Cada valor
 * es el último segmento de la ruta de una herramienta o juego disponible del
 * cliente (`ToolsHub.tsx`, `GamesHub.tsx`). Agregar uno exige tocar los dos
 * repos: esta lista y el catálogo del cliente.
 */
export const PRACTICE_SLUGS = [
  'pitch-monitor',
  'sing-along',
  'brazo-guitarra',
  'metronomo',
  'progresion-cromatica',
  'un-solo-aire',
  'escalera',
  'color-mixing',
  'secuencia-al-oido',
] as const;

export type PracticeSlug = (typeof PRACTICE_SLUGS)[number];

/** Techos del apartado Estudiar. */
export const MAX_STUDY_RECOMMENDATIONS = 8;
export const MAX_STUDY_MINE = 12;
/** Mínimo de estudiantes distintos para publicar el conteo de una herramienta. */
export const MIN_STUDY_STUDENTS = 3;
