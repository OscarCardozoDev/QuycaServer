import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import type { Options as MulterOptions } from 'multer';
import { promises as fs } from 'fs';
import { MediaRoot, resolveFolder } from './photosManagement';
import { buildFileName, looksLikeMedia, SignatureKind } from './mediaSignature';

/**
 * Un solo lugar que recibe un archivo de multer y lo deja validado en disco.
 * Tarea 2.4 de `documentacion/Raw/Planes/2026-09-14-productos-por-categoria.md`.
 *
 * `diskStorage`, NUNCA `memoryStorage`: un archivo de 200 MB en memoria por
 * request tumba el contenedor con tres subidas simultáneas — es el motivo por
 * el que este archivo existe en vez de reusar `Photos.service.base64ToBuffer`.
 */

/** Tope de video, decidido en el plan. Único dueño del número. */
export const VIDEO_MAX_BYTES = 200 * 1024 * 1024;

/** Formatos de video aceptados. La extensión sale de acá, nunca del cliente. */
export const VIDEO_MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

export interface UploadConfig {
  root: MediaRoot;
  /** Carpeta dentro del root, ej. 'products'. Pasa siempre por resolveFolder. */
  folderPath?: string;
  mimeExtensions: Record<string, string>;
  maxBytes: number;
}

/**
 * Opciones de `FileInterceptor` para guardar en disco un archivo validado.
 *
 * El `fileFilter` es solo la barrera barata por MIME declarado — el cliente
 * puede mentir. La barrera real son los magic bytes, verificados DESPUÉS de
 * escribir por `verifyUploadedFile()`, porque con `diskStorage` el archivo ya
 * está en disco para cuando el handler puede inspeccionarlo.
 *
 * `limits.fileSize` es lo único que hace cumplir el tope: sin esto, `multer`
 * acepta cualquier tamaño y el `client_max_body_size` de nginx queda como
 * única defensa (ver G4).
 */
export function buildUploadOptions(config: UploadConfig): MulterOptions {
  const { root, folderPath = '', mimeExtensions, maxBytes } = config;

  return {
    storage: diskStorage({
      destination: (_req, _file, cb) => {
        let dir: string;
        try {
          dir = resolveFolder(folderPath, root);
        } catch (err) {
          cb(err as Error, '');
          return;
        }

        fs.mkdir(dir, { recursive: true })
          .then(() => cb(null, dir))
          .catch((err: Error) => cb(err, dir));
      },
      filename: (_req, file, cb) => {
        const extension = mimeExtensions[file.mimetype];
        if (!extension) {
          cb(
            new BadRequestException(
              `Formato no permitido: ${file.mimetype}`,
            ),
            '',
          );
          return;
        }
        cb(null, buildFileName(extension));
      },
    }),
    limits: { fileSize: maxBytes },
    fileFilter: (_req, file, cb) => {
      cb(null, Boolean(mimeExtensions[file.mimetype]));
    },
  };
}

/**
 * Verifica los magic bytes de un archivo YA escrito en disco y lo borra si no
 * matchea el tipo declarado. Lee solo la cabecera (16 bytes), no el archivo
 * entero — cargar 200 MB en memoria acá sería el mismo problema que evita
 * `diskStorage`.
 */
export async function verifyUploadedFile(
  filePath: string,
  kind: SignatureKind,
): Promise<void> {
  const handle = await fs.open(filePath, 'r');
  const header = Buffer.alloc(16);
  try {
    await handle.read(header, 0, 16, 0);
  } finally {
    await handle.close();
  }

  if (!looksLikeMedia(header, kind)) {
    await fs.unlink(filePath);
    throw new BadRequestException(
      'El contenido del archivo no corresponde al tipo declarado',
    );
  }
}
