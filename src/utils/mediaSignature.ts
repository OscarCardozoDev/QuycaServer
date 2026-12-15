import { v4 as uuidv4 } from 'uuid';

/**
 * Firmas de archivo compartidas por audio y video.
 *
 * Extraído de `audioDecoder.ts` (donde vivía como `looksLikeAudio`, exclusivo
 * de audio) para la Tarea 2.4 de
 * `documentacion/Raw/Planes/2026-09-14-productos-por-categoria.md`: la subida de
 * video necesita el mismo principio — el MIME lo declara el cliente y se
 * puede mentir, los primeros bytes del archivo no — y no tenía sentido
 * duplicar la función.
 *
 * `'audio' | 'video'`, no el enum Prisma `MediaKind` (que además incluye
 * `IMAGE`/`TEXT` y vive en el schema, no acá): este tipo es solo "qué firma
 * binaria toca revisar".
 */
export type SignatureKind = 'audio' | 'video';

export function looksLikeMedia(buffer: Buffer, kind: SignatureKind): boolean {
  if (buffer.length < 12) return false;

  const ascii = (start: number, end: number) =>
    buffer.subarray(start, end).toString('ascii');

  if (kind === 'audio') {
    // MP3: tag ID3, o un frame MPEG que arranca con 0xFF 0xEx/0xFx
    if (ascii(0, 3) === 'ID3') return true;
    if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return true;

    // WAV: "RIFF"…"WAVE"
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return true;

    // OGG
    if (ascii(0, 4) === 'OggS') return true;

    // MP4 / M4A: caja "ftyp" en el offset 4
    if (ascii(4, 8) === 'ftyp') return true;

    return false;
  }

  // video
  // MP4 / MOV: misma caja "ftyp" en el offset 4 que usa el contenedor de audio
  // m4a — es el mismo formato de contenedor, la diferencia está en el códec
  // interno, no en esta firma. No se distingue acá; lo hace la extensión que
  // elige el caller según el MIME declarado.
  if (ascii(4, 8) === 'ftyp') return true;

  // WebM: cabecera EBML, 0x1A45DFA3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return true;
  }

  return false;
}

/**
 * Nombre con el que se guarda en disco.
 *
 * **El nombre del cliente se descarta por completo**, no se sanitiza: lo único
 * que aporta es legibilidad, y el archivo se referencia siempre por su URL. Sin
 * usarlo no hay recorrido de rutas (`../`) ni doble extensión que revisar.
 *
 * Generalización de `buildAudioFileName` (antes exclusivo de audio) para
 * cualquier extensión, reusado por la subida de video.
 */
export function buildFileName(extension: string): string {
  return `${uuidv4()}.${extension}`;
}
