import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import { PrismaService } from 'src/prisma/prisma.service';
import { MediaKind } from 'src/generated/prisma/client';
import { verifyUploadedFile } from 'src/utils/mediaUpload';
import {
  AUDIO_ROOT,
  photoManagement,
  parsePublicUrl,
  ownFileSizeBytes,
} from 'src/utils/photosManagement';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import { ProductService } from './Product.service';
import { GetPublicTracksDto } from './Track.dto';
import {
  CreateTrackUseCase,
  UpdateTrackUseCase,
  SetTrackAuthorsUseCase,
  ReorderTracksUseCase,
} from './Track.interface';

/** Misma carpeta física que usaba `ProductService.saveAudio` (legacy, una pista). */
const TRACK_AUDIO_FOLDER = 'products';

function trackAudioUrl(fileName: string): string {
  return `${AUDIO_ROOT.urlPrefix}/${TRACK_AUDIO_FOLDER}/${fileName}`;
}

/** Best-effort: un archivo que ya no está no es un error al limpiar. */
async function safeUnlink(filePath: string): Promise<void> {
  await fs.unlink(filePath).catch(() => {});
}

/**
 * Fase 5 — API de pistas (`obsidian/Raw/Planes/2026-09-14-productos-por-categoria.md`).
 *
 * Todo endpoint marca el producto padre `PENDING` y limpia `feedback` —mismo
 * patrón que `updateProductUseCase`— salvo `reorder`, que no cambia contenido.
 *
 * La autoría se verifica siempre en el `where` de la consulta a `Track`
 * (`product: { authors: { some: { userId } } }`), nunca en un `if` posterior:
 * la respuesta tiene que ser 404 y no 403, igual que `updateProductUseCase`.
 */
@Injectable()
export class TrackService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly productService: ProductService,
  ) {}

  /* =========================
   * READ — GET /tracks/public — guarda G9
   *
   * Pública, sin sesión, y `Track` está en SCOPED_MODELS (G1): sin
   * `runWithoutTenant()` esto es un 403 cerrado para cualquier visitante
   * anónimo. Lista canciones, no álbumes (decisión 8 del plan): cada fila es
   * una pista con el contexto de su lanzamiento — portada, releaseType,
   * nombre del producto, autores de LA PISTA (no los del producto).
   *
   * El filtro `product: { status: 'APPROVED', isActive: true }` va en el
   * `where`, nunca aplicado después en memoria: sin esto es
   * obsidian/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md
   * otra vez, ahora publicando audio y letra de obra sin aprobar.
   * ========================= */
  async getPublicTracks(options: GetPublicTracksDto = {}) {
    const { page = 1, limit = 10, releaseType } = options;

    return runWithoutTenant(() =>
      this.prisma.track.findMany({
        where: {
          isActive: true,
          product: {
            status: 'APPROVED',
            isActive: true,
            ...(releaseType ? { releaseType } : {}),
          },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          uid: true,
          title: true,
          trackNo: true,
          audioUrl: true,
          durationSec: true,
          authors: {
            select: {
              isAuthor: true,
              user: { select: { uid: true, name: true, lastName: true } },
            },
          },
          product: {
            select: {
              uid: true,
              name: true,
              releaseType: true,
              photos: {
                where: { isMain: true },
                select: {
                  photo: { select: { uid: true, name: true, url: true } },
                },
              },
            },
          },
        },
      }),
    );
  }

  /* =========================
   * CREATE — POST /products/:uid/tracks
   * ========================= */
  async createTrack(data: CreateTrackUseCase) {
    const { productId, userId, title, durationSec, lyrics, audio, storageQuota } = data;

    // G3 — `fileFilter` descarta un MIME no permitido con `cb(null, false)`,
    // que NO es un error: el handler recibe `file === undefined`. 400
    // explícito acá, nunca un TypeError al leer `audio.path`.
    if (!audio) {
      throw new BadRequestException(
        'El audio es obligatorio y su formato no es válido',
      );
    }

    // Magic bytes DESPUÉS de escribir — `verifyUploadedFile` hace `unlink` y
    // lanza sola si no matchea, no hace falta envolverla acá.
    await verifyUploadedFile(audio.path, 'audio');

    // El resto del trabajo puede fallar por autoría, categoría o la propia
    // base — si eso pasa con el archivo YA validado y escrito, queda
    // huérfano en disco para siempre si no se limpia acá.
    try {
      const product = await this.prisma.products.findFirst({
        where: { uid: productId, authors: { some: { userId } } },
        select: { uid: true, groupId: true, status: true },
      });
      if (!product) throw new NotFoundException('Product not found');

      const categoryId = await this.productService.assertGroupInTenant(
        product.groupId,
      );
      await this.productService.assertCategoryAccepts(
        categoryId,
        MediaKind.AUDIO,
      );

      // Fase 8, tarea 8.1 — corta ANTES de escribir en la base si el audio
      // excede lo que le queda al plan.
      this.productService.assertStorageQuota(storageQuota, audio.size);

      const { _max } = await this.prisma.track.aggregate({
        where: { productId },
        _max: { trackNo: true },
      });
      const trackNo = (_max.trackNo ?? 0) + 1;

      const audioUrl = trackAudioUrl(audio.filename);

      const track = await this.prisma.$transaction(async (tx) => {
        // `institutionId` no se declara acá: la extensión de Prisma la
        // inyecta en la escritura real y la pisa si estuviera. El cast es
        // solo para que TypeScript acepte el literal sin ese campo
        // obligatorio en el tipo generado — mismo criterio que
        // Chapter.service.ts create().
        const created = await tx.track.create({
          data: {
            title,
            trackNo,
            audioUrl,
            durationSec,
            lyrics,
            productId,
          } as Parameters<typeof tx.track.create>[0]['data'],
        });

        await tx.products.update({
          where: { uid: productId },
          // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`: la
          // primera pista de un lanzamiento nuevo no lo manda a revisión.
          data: {
            status: this.productService.nextStatusAfterEdit(product.status),
            feedback: null,
          },
        });

        return created;
      });

      // Fase 8, tarea 8.1 — transacción exitosa → contar los bytes nuevos.
      await this.productService.addStorageUsage(
        storageQuota.institutionId,
        BigInt(audio.size),
      );

      return track;
    } catch (err) {
      await safeUnlink(audio.path);
      throw err;
    }
  }

  /* =========================
   * UPDATE — PATCH /tracks/:uid
   * ========================= */
  async updateTrack(data: UpdateTrackUseCase) {
    const { trackId, userId, title, durationSec, lyrics, audio, storageQuota } = data;

    const track = await this.prisma.track.findFirst({
      where: {
        uid: trackId,
        isActive: true,
        product: { authors: { some: { userId } } },
      },
      select: {
        uid: true,
        productId: true,
        audioUrl: true,
        product: { select: { status: true } },
      },
    });
    if (!track) {
      if (audio) await safeUnlink(audio.path);
      throw new NotFoundException('Track not found');
    }

    if (audio) {
      // Magic bytes: se auto-limpia y lanza si no matchea.
      await verifyUploadedFile(audio.path, 'audio');
    }

    const newAudioUrl = audio ? trackAudioUrl(audio.filename) : undefined;

    try {
      // Fase 8, tarea 8.1 — corta ANTES de escribir en la base si el audio
      // nuevo excede lo que le queda al plan.
      if (audio) {
        this.productService.assertStorageQuota(storageQuota, audio.size);
      }

      const updated = await this.prisma.$transaction(async (tx) => {
        const result = await tx.track.update({
          where: { uid: trackId },
          data: { title, durationSec, lyrics, audioUrl: newAudioUrl },
        });

        await tx.products.update({
          where: { uid: track.productId },
          // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`.
          data: {
            status: this.productService.nextStatusAfterEdit(
              track.product.status,
            ),
            feedback: null,
          },
        });

        return result;
      });

      // Transacción exitosa → contar los bytes nuevos y borrar el audio
      // viejo del disco, si se reemplazó.
      if (audio) {
        await this.productService.addStorageUsage(
          storageQuota.institutionId,
          BigInt(audio.size),
        );
      }
      if (newAudioUrl) {
        try {
          const { folderPath, fileName } = parsePublicUrl(
            track.audioUrl,
            AUDIO_ROOT,
          );
          const freedBytes = await ownFileSizeBytes(fileName, folderPath, AUDIO_ROOT);
          await photoManagement.remove(fileName, folderPath, AUDIO_ROOT);
          await this.productService.addStorageUsage(
            storageQuota.institutionId,
            -freedBytes,
          );
        } catch {
          // Archivo ya no existe, no es crítico.
        }
      }

      return updated;
    } catch (err) {
      // Transacción falló → el audio nuevo (si lo hubo) queda huérfano si no se borra.
      if (audio) await safeUnlink(audio.path);
      throw err;
    }
  }

  /* =========================
   * DELETE — DELETE /tracks/:uid
   * ========================= */
  async deleteTrack(trackId: string, userId: string, institutionId: string) {
    const track = await this.prisma.track.findFirst({
      where: {
        uid: trackId,
        isActive: true,
        product: { authors: { some: { userId } } },
      },
      select: {
        uid: true,
        productId: true,
        audioUrl: true,
        product: { select: { status: true } },
      },
    });
    if (!track) throw new NotFoundException('Track not found');

    await this.prisma.track.update({
      where: { uid: trackId },
      data: { isActive: false },
    });

    // Recompactar 1..N, mismo patrón que Chapter.service.ts deactivate().
    const remaining = await this.prisma.track.findMany({
      where: { productId: track.productId, isActive: true },
      orderBy: { trackNo: 'asc' },
      select: { uid: true },
    });

    await this.prisma.$transaction([
      ...remaining.map((t, i) =>
        this.prisma.track.update({
          where: { uid: t.uid },
          data: { trackNo: i + 1 },
        }),
      ),
      this.prisma.products.update({
        where: { uid: track.productId },
        // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`.
        data: {
          status: this.productService.nextStatusAfterEdit(track.product.status),
          feedback: null,
        },
      }),
    ]);

    try {
      const { folderPath, fileName } = parsePublicUrl(
        track.audioUrl,
        AUDIO_ROOT,
      );
      // Fase 8, tarea 8.1 — descuenta los bytes liberados de la cuota.
      const freedBytes = await ownFileSizeBytes(fileName, folderPath, AUDIO_ROOT);
      await photoManagement.remove(fileName, folderPath, AUDIO_ROOT);
      await this.productService.addStorageUsage(institutionId, -freedBytes);
    } catch {
      // Archivo ya no existe, no es crítico.
    }

    return { success: true };
  }

  /* =========================
   * AUTHORS — PUT /tracks/:uid/authors
   * ========================= */
  async setAuthors(data: SetTrackAuthorsUseCase) {
    const { trackId, userId, institutionId, authors } = data;

    const track = await this.prisma.track.findFirst({
      where: {
        uid: trackId,
        isActive: true,
        product: { authors: { some: { userId } } },
      },
      select: {
        uid: true,
        productId: true,
        product: { select: { status: true } },
      },
    });
    if (!track) throw new NotFoundException('Track not found');

    // Mismo criterio que createProductUseCase: los usuarios tienen que ser
    // miembros activos de la institución.
    if (authors.length) {
      await this.productService.assertActiveMembers(
        authors.map((a) => a.userId),
        institutionId,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.trackAuthor.deleteMany({ where: { trackId } });

      if (authors.length) {
        await tx.trackAuthor.createMany({
          data: authors.map((a) => ({
            trackId,
            userId: a.userId,
            isAuthor: a.isAuthor ?? true,
          })),
          skipDuplicates: true,
        });
      }

      await tx.products.update({
        where: { uid: track.productId },
        // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`.
        data: {
          status: this.productService.nextStatusAfterEdit(track.product.status),
          feedback: null,
        },
      });
    });

    return { success: true };
  }

  /* =========================
   * REORDER — PUT /products/:uid/tracks/reorder — guarda G7
   *
   * Copia de Chapter.service.ts:136-166. Sin @@unique([productId, trackNo]),
   * por la misma razón que Chapters.sequence: reordenar reescribe todas las
   * filas en una transacción y Postgres valida UNIQUE fila por fila.
   *
   * NO marca el producto PENDING: reordenar no cambia contenido.
   * ========================= */
  async reorder(data: ReorderTracksUseCase) {
    const { productId, userId, uids } = data;

    const product = await this.prisma.products.findFirst({
      where: { uid: productId, authors: { some: { userId } } },
      select: { uid: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    const existing = await this.prisma.track.findMany({
      where: { productId, isActive: true },
      select: { uid: true },
    });
    const known = new Set(existing.map((t) => t.uid));

    if (uids.length !== known.size || uids.some((u) => !known.has(u))) {
      throw new BadRequestException(
        'La lista tiene que traer todas las pistas activas del lanzamiento, y solo esas',
      );
    }

    await this.prisma.$transaction(
      uids.map((uid, i) =>
        this.prisma.track.update({ where: { uid }, data: { trackNo: i + 1 } }),
      ),
    );

    return { success: true };
  }
}
