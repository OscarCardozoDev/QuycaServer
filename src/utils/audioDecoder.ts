import { BadRequestException } from '@nestjs/common';
import { looksLikeMedia, buildFileName } from './mediaSignature';

/**
 * Decodificador de audio en base64 para la página de música.
 *
 * **Por qué no reusa el de imágenes.** `Photos.service.base64ToBuffer` hace esto
 * cuando el string no matchea su regex:
 *
 * ```ts
 * // Sin prefijo — asume jpeg por defecto
 * return { buffer: Buffer.from(base64, 'base64'), extension: 'jpeg' };
 * ```
 *
 * Ese fallback trasladado al audio significa escribir **bytes arbitrarios, con
 * extensión arbitraria, dentro de una carpeta servida públicamente**. Acá no hay
 * fallback: lo que no se reconoce se rechaza.
 */

/** Formatos aceptados. La extensión sale de acá, nunca del nombre del cliente. */
export const AUDIO_MIME_EXTENSIONS: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

/**
 * Tope del buffer **ya decodificado**, no del string base64.
 * El body parser está en 20mb (`main.ts`), que en base64 son ~15 MB de archivo
 * real; este tope es el mismo número, aplicado del lado del servidor para que no
 * dependa del `accept` del input del navegador.
 */
export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

const DATA_URL = /^data:([a-z0-9.+/-]+);base64,(.+)$/i;

export interface DecodedAudio {
  buffer: Buffer;
  extension: string;
  mime: string;
}

/**
 * Convierte un data-URL de audio en un Buffer validado.
 * Lanza `BadRequestException` ante cualquier cosa que no sea audio reconocible.
 */
export function decodeAudioBase64(base64: string): DecodedAudio {
  if (typeof base64 !== 'string' || base64.length === 0) {
    throw new BadRequestException('El audio es obligatorio');
  }

  const match = DATA_URL.exec(base64);
  if (!match) {
    // Deliberado: acá NO se asume un formato, a diferencia de las imágenes.
    throw new BadRequestException(
      'El audio debe venir como data-URL, con el formato data:<mime>;base64,<datos>',
    );
  }

  const mime = match[1].toLowerCase();
  const extension = AUDIO_MIME_EXTENSIONS[mime];
  if (!extension) {
    throw new BadRequestException(
      `Formato de audio no permitido: ${mime}. Se aceptan ${Object.keys(
        AUDIO_MIME_EXTENSIONS,
      ).join(', ')}`,
    );
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) {
    throw new BadRequestException('El audio está vacío o mal codificado');
  }

  if (buffer.length > MAX_AUDIO_BYTES) {
    const mb = (MAX_AUDIO_BYTES / 1024 / 1024).toFixed(0);
    throw new BadRequestException(
      `El audio supera el máximo de ${mb} MB`,
    );
  }

  if (!looksLikeMedia(buffer, 'audio')) {
    throw new BadRequestException(
      'El contenido del archivo no corresponde a un audio válido',
    );
  }

  return { buffer, extension, mime };
}

/**
 * Nombre con el que se guarda en disco. Alias de `buildFileName`
 * (`mediaSignature.ts`) generalizado a cualquier extensión — sigue exportado
 * con este nombre porque `Product.service.ts` y sus specs ya lo importan así.
 */
export const buildAudioFileName = buildFileName;
