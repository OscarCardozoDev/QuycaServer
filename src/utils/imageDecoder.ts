import { BadRequestException } from '@nestjs/common';

/**
 * Decodificador de imágenes en base64: fotos de perfil, de obras, de eventos y
 * portadas. Mismo principio que `audioDecoder.ts`: el tipo lo dicen los
 * primeros bytes del archivo, nunca el MIME ni el nombre que manda el cliente.
 *
 * Antes `Photos.service.base64ToBuffer` aceptaba cualquier contenido y la
 * extensión salía del `name` del cliente: un `x.html` quedaba en
 * `public/images/` y `ServeStaticModule` lo servía como `text/html` en el
 * mismo origen de la app — XSS almacenado (AB#263).
 */

/** Tope del archivo ya decodificado. Es el mismo que valida el frontend. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const DATA_URL = /^data:[a-z0-9.+/-]*;base64,(.+)$/is;

export interface DecodedImage {
  buffer: Buffer;
  extension: 'jpeg' | 'png' | 'webp';
}

/** El formato según la firma binaria, o `null` si no es JPG, PNG ni WEBP. */
export function detectImageExtension(buffer: Buffer): DecodedImage['extension'] | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Convierte un base64 (con o sin prefijo `data:`) en un Buffer validado.
 * Lanza `BadRequestException` ante cualquier cosa que no sea JPG, PNG o WEBP
 * de hasta 2 MB. El prefijo se ignora: lo que manda es el contenido.
 */
export function decodeImageBase64(base64: string): DecodedImage {
  if (typeof base64 !== 'string' || base64.length === 0) {
    throw new BadRequestException('La imagen es obligatoria');
  }

  const match = DATA_URL.exec(base64);
  const buffer = Buffer.from(match ? match[1] : base64, 'base64');

  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new BadRequestException('La imagen supera el máximo de 2 MB');
  }

  const extension = detectImageExtension(buffer);
  if (!extension) {
    throw new BadRequestException('El archivo no es una imagen JPG, PNG o WEBP');
  }

  return { buffer, extension };
}
