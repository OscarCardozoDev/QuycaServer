import { setAuditTarget } from 'src/decorators/audit-target';
import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { Decimal } from '@prisma/client/runtime/client';
import {
  CreateProductUseCase,
  UpdateProductUseCase,
  UpdateStatusUseCase,
  SetVideoUseCase,
  StorageQuotaContext,
  ProductStatus,
  REVIEW_QUEUE_SELECT,
  RECENT_PRODUCT_SELECT,
  type ReviewQueue,
  type RecentProduct,
} from './Product.interface';
import { MediaKind, Prisma, ReleaseType } from 'src/generated/prisma/client';
import {
  GetProductsDto,
  ReviewQueueQueryDto,
  RecentProductsQueryDto,
} from './Product.dto';
import { PhotosService } from 'src/modules/photos/Photos.service';
import {
  photoManagement,
  parsePublicUrl,
  ownFileSizeBytes,
  // Sigue haciendo falta aunque `Products.audioUrl` ya no exista: el audio
  // vive en `Track` y `deleteProduct` borra los archivos de sus pistas.
  AUDIO_ROOT,
  VIDEO_ROOT,
} from 'src/utils/photosManagement';
import { verifyUploadedFile } from 'src/utils/mediaUpload';
import { decodeImageBase64 } from 'src/utils/imageDecoder';
import { buildFileName } from 'src/utils/mediaSignature';
import { promises as fs } from 'fs';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import { validateMetadataAgainstSchema } from './Product.metadata.validator';
import { can } from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';
import type { ActorContext } from 'src/interface/jwtPayload';

/** Best-effort: un archivo que ya no está no es un error al limpiar. Mismo
 *  helper que ya usa `Track.service.ts`. */
async function safeUnlink(filePath: string): Promise<void> {
  await fs.unlink(filePath).catch(() => {});
}

/**
 * `metadata` llega como objeto opaco (su forma la decide el `metadataSchema`
 * de la categoría) y Prisma pide un `InputJsonValue` para una columna `Json`.
 * `undefined` tiene que seguir siendo `undefined`: es lo que hace que un
 * update sin ficha NO borre la que ya estaba.
 */
function toJsonInput(
  metadata: Record<string, unknown> | undefined,
): Prisma.InputJsonValue | undefined {
  return metadata as Prisma.InputJsonValue | undefined;
}

@Injectable()
export class ProductService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly photosService: PhotosService,
  ) {}

  /* =========================
   * BRIDGE-TABLE GUARDS
   * `UserProduct` y `ProductStyle` no tienen `institutionId` propio (son
   * tablas puente) y la extensión de tenant no las filtra. Un userId o
   * styleId que llegue del cliente podría pertenecer a otra institución;
   * se valida explícitamente antes de escribir la relación.
   * ========================= */
  // Público: TrackService lo reusa para `setAuthors` (Fase 5, tarea 5.3) — el
  // mismo criterio que createProductUseCase aplica para los autores de una
  // pista.
  async assertActiveMembers(userIds: string[], institutionId: string) {
    const unique = [...new Set(userIds)];
    if (!unique.length) return;

    const members = await this.prisma.userInstitution.findMany({
      where: { userId: { in: unique }, institutionId, isActive: true },
      select: { userId: true },
    });

    const memberIds = new Set(members.map((m) => m.userId));
    const invalid = unique.filter((id) => !memberIds.has(id));

    if (invalid.length) {
      throw new ForbiddenException(
        `User(s) not an active member of this institution: ${invalid.join(', ')}`,
      );
    }
  }

  /**
   * Los estilos de una obra tienen que ser de la categoría de su grupo.
   *
   * Reemplaza a `assertStylesBelongToTenant`, que ya no tiene sentido: `Styles`
   * salió de `SCOPED_MODELS` el 2026-08-24 y es un catálogo de plataforma, así
   * que *todos* los estilos son de todas las instituciones. Lo que sí sigue
   * siendo un error es etiquetar un óleo con un estilo de Música: la regla que
   * queda es la categoría, no el tenant.
   */
  private async assertStylesMatchCategory(
    styleIds: string[],
    categoryId: string,
  ) {
    const unique = [...new Set(styleIds)];
    if (!unique.length) return;

    const found = await this.prisma.styles.findMany({
      where: { uid: { in: unique }, categoryId, isActive: true },
      select: { uid: true },
    });

    if (found.length !== unique.length) {
      throw new BadRequestException(
        'Some styles do not exist or belong to another category',
      );
    }
  }

  /* =========================
   * FK GUARD
   * `groupId` is a direct FK on `Products` supplied by the client. The
   * tenant extension only scopes the top-level call it intercepts, not
   * nested relations resolved by FK — an unchecked foreign groupId would
   * let a `Products` row (correctly stamped with the caller's own
   * institutionId) point at another tenant's group. `groups.findUnique`
   * is itself scoped, so a foreign id simply comes back null.
   * ========================= */
  /**
   * Devuelve la categoría del grupo, que es contra la que se validan los
   * estilos. Público: TrackService lo reusa en `createTrack` (Fase 5, tarea
   * 5.1) para resolver la categoría del producto antes de llamar
   * `assertCategoryAccepts`.
   */
  async assertGroupInTenant(groupId: string): Promise<string> {
    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { uid: true, categoryId: true },
    });
    if (!group) {
      throw new NotFoundException('Group not found');
    }
    return group.categoryId;
  }

  /* =========================
   * CAPACIDADES POR CATEGORÍA — EMBUDO ÚNICO (guarda G2)
   *
   * Antes de esta fase "esto es música" era el slug de la categoría
   * comparado a mano, esparcido por el módulo. `GroupCategory.mediaKinds` es
   * el dato desde la Fase 1 (seed en env/seed.static.ts);
   * `assertCategoryAccepts` y `assertReleaseType` son el ÚNICO lugar de
   * `src/modules/products/` que lo lee — nadie más vuelve a comparar un slug
   * de categoría. Un spec estructural
   * (`test/Product.category-access.spec.ts`) lee estos archivos de disco y
   * falla si el slug de música vuelve a RAMIFICAR código (`===`, `case`,
   * `.includes` como condición) — no si aparece como dato, que es el uso
   * legítimo que sigue habiendo en el DTO y en el filtro de `getGalleryHome`.
   * ========================= */
  private static readonly MEDIA_KIND_LABEL: Record<MediaKind, string> = {
    IMAGE: 'imágenes',
    AUDIO: 'audio',
    VIDEO: 'video',
    TEXT: 'texto',
  };

  /**
   * Fase 5, tarea 5.5 — las pistas de un lanzamiento, ordenadas por
   * `trackNo`, con sus autores. Un solo objeto reusado en todos los `select`/
   * `include` de lectura de `Products`: `getAll`, `getGalleryHome`, `getById`,
   * `getAllByGroupPrivate`, `getAllByAuthor` y `getMine`.
   */
  /**
   * Alcance de la revisión: el docente revisa solo las obras de los
   * grupos a su cargo, la misma regla de `canEditGroup`. Con
   * `products.review.all` (el Curador) no hay recorte.
   */
  private static reviewScope(
    reviewer: ActorContext,
  ): Prisma.ProductsWhereInput {
    return can(reviewer.contextRole, 'products.review.all')
      ? {}
      : { group: { profesorId: reviewer.uid } };
  }

  private static readonly TRACK_INCLUDE = {
    where: { isActive: true },
    orderBy: { trackNo: 'asc' as const },
    select: {
      uid: true,
      title: true,
      trackNo: true,
      audioUrl: true,
      // El video es de la pista donde hay pistas. Sin esta linea la pantalla de
      // edicion no sabe que video tiene cada una: dibuja el selector, pero
      // ciego, y parece que no se pudiera cargar ninguno.
      videoUrl: true,
      durationSec: true,
      lyrics: true,
      authors: {
        select: {
          isAuthor: true,
          user: { select: { uid: true, name: true, lastName: true } },
        },
      },
    },
  };

  private async getCategoryMedia(categoryId: string): Promise<{
    name: string;
    mediaKinds: MediaKind[];
    metadataSchema: string | null;
  }> {
    const category = await this.prisma.groupCategory.findUnique({
      where: { uid: categoryId },
      select: { name: true, mediaKinds: true, metadataSchema: true },
    });
    if (!category) {
      throw new NotFoundException('Category not found');
    }
    return category;
  }

  /**
   * Único método que decide si una categoría acepta un tipo de medio. Todo
   * endpoint que suba audio, video o imagen (Fases 5 y 6) llama esto antes de
   * escribir el archivo en disco.
   */
  async assertCategoryAccepts(
    categoryId: string,
    kind: MediaKind,
  ): Promise<void> {
    const category = await this.getCategoryMedia(categoryId);
    if (!category.mediaKinds.includes(kind)) {
      throw new BadRequestException(
        `Un producto de ${category.name} no acepta ${ProductService.MEDIA_KIND_LABEL[kind]}`,
      );
    }
  }

  /**
   * `releaseType` (SINGLE/EP/ALBUM) solo tiene sentido donde el lanzamiento
   * puede tener pistas de audio.
   *
   * Guardado explícito: NUNCA se deriva de `tracks.length === 1` — un EP de
   * cuatro pistas y un álbum de cuatro pistas son indistinguibles por
   * conteo. El dato tiene que venir puesto por quien crea/envía el
   * lanzamiento, no inferido de cuántas pistas tiene.
   */
  async assertReleaseType(
    categoryId: string,
    releaseType: ReleaseType | null | undefined,
  ): Promise<void> {
    const category = await this.getCategoryMedia(categoryId);
    const acceptsAudio = category.mediaKinds.includes(MediaKind.AUDIO);

    if (acceptsAudio && !releaseType) {
      throw new BadRequestException(
        `Un producto de ${category.name} necesita releaseType (SINGLE, EP o ALBUM)`,
      );
    }
    if (!acceptsAudio && releaseType) {
      throw new BadRequestException(
        `Un producto de ${category.name} no acepta releaseType`,
      );
    }
  }

  /**
   * Fase 4, tarea 4.2 — guarda G8. Resuelve `GroupCategory.metadataSchema` de
   * la misma forma que `assertCategoryAccepts` resuelve `mediaKinds`, y le
   * pasa el esquema ya resuelto a la whitelist pura de
   * `Product.metadata.validator.ts`. El esquema NUNCA lo manda el cliente.
   */
  async assertMetadataValid(
    categoryId: string,
    metadata: unknown,
  ): Promise<void> {
    const category = await this.getCategoryMedia(categoryId);
    validateMetadataAgainstSchema(category.metadataSchema, metadata);
  }

  /**
   * Fase 7, tarea 7.1 — estado siguiente tras editar contenido (pista, foto,
   * video, autores). Un `DRAFT` recién creado tiene que poder acumular
   * pistas y archivos SIN salir de `DRAFT`: si cada subida lo empujara a
   * `PENDING`, la cola del docente vería la misma "obra a medias en
   * revisión" que `DRAFT` existe para evitar — el primer `POST
   * /products/:uid/tracks` de un lanzamiento nuevo lo mandaría a revisión
   * antes de que exista una sola pista más, exactamente el bug que el
   * invariante de `submitProductUseCase` está para prevenir.
   *
   * Todo lo que YA salió de `DRAFT` (`PENDING`, `APPROVED`, `REJECTED`) sí
   * vuelve a `PENDING` al editarse: es "la edición manda de nuevo a
   * revisión", el criterio que trae `updateProductUseCase` desde la Fase 5.
   *
   * Devuelve el fragmento de `data` (estado y `submittedAt`), no solo el
   * estado. Público: `TrackService` lo reusa en sus cuatro mutaciones (crear,
   * editar, borrar pista, fijar autores) — mismo criterio que
   * `assertActiveMembers`/`assertGroupInTenant`.
   */
  statusDataAfterEdit(current: ProductStatus): {
    status: ProductStatus;
    submittedAt?: Date;
  } {
    if (current === ProductStatus.DRAFT) {
      return { status: ProductStatus.DRAFT };
    }
    // Editar una PENDING no reinicia la espera: conserva su `submittedAt`.
    if (current === ProductStatus.PENDING) {
      return { status: ProductStatus.PENDING };
    }
    // APPROVED/REJECTED vuelven a la cola: la espera empieza ahora.
    return { status: ProductStatus.PENDING, submittedAt: new Date() };
  }

  /* =========================
   * CUOTA DE ALMACENAMIENTO — Fase 8, tarea 8.1
   *
   * `Institution` es bootstrap: no pasa por la extensión de tenant, todo
   * filtro (`where: { uid: institutionId }`) va explícito. Público: lo
   * reusa `TrackService` en `createTrack`/`updateTrack`/`deleteTrack`,
   * mismo criterio que `assertActiveMembers`/`assertGroupInTenant`.
   * ========================= */

  /**
   * Corta ANTES de escribir en la base si la subida excede la cuota del
   * plan. Sync y sin tocar Prisma: `storageQuota` viaja armado desde el
   * controller con lo que `ActiveInstitution` ya trae (`TenantGuard` la
   * resuelve con `include: { subscriptionPlan: true }`), así que no hace
   * falta una consulta extra acá. `incomingBytes` es
   * `Express.Multer.File.size` — lo mide el servidor al escribir el
   * archivo, nunca lo declara el cliente: no hay forma estructural de que
   * un body mande un tope propio (regla dura de CLAUDE.md, la misma que
   * cubre `maxGroups` en `Group.service.ts`).
   *
   * 402, no 400: mismo código que `FeatureGuard` y `assertPlanHasRoom` de
   * grupos — lo que falta es plan, no que el request esté mal formado.
   */
  assertStorageQuota(
    storageQuota: StorageQuotaContext,
    incomingBytes: number,
  ): void {
    const { maxMb, usedBytes } = storageQuota;
    if (maxMb === null) return; // sin límite, mismo criterio que maxGroups.

    const maxBytes = BigInt(maxMb) * 1_048_576n;
    const remaining = maxBytes - usedBytes;
    const remainingMb = remaining > 0n ? Number(remaining) / 1_048_576 : 0;

    if (BigInt(incomingBytes) > remaining) {
      throw new HttpException(
        `Tu plan permite ${maxMb} MB de almacenamiento y te quedan ${remainingMb.toFixed(1)} MB. Subí de plan o liberá espacio para subir este archivo.`,
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  }

  /**
   * Ajusta el contador acumulado de la institución: positivo al escribir un
   * archivo, negativo al borrarlo. Ver el comentario de
   * `Institution.storageUsedBytes` en schema.prisma para por qué es un
   * contador y no un `du` por request, y qué pasa si se desincroniza.
   */
  async addStorageUsage(institutionId: string, deltaBytes: bigint): Promise<void> {
    if (deltaBytes === 0n) return;
    await this.prisma.institution.update({
      where: { uid: institutionId },
      data: { storageUsedBytes: { increment: deltaBytes } },
    });
  }

  /* =========================
   * CREATE
   * ========================= */
  async createProductUseCase(data: CreateProductUseCase) {
    const { product, styles, images, authors, institutionId } = data;

    // FASE 0️⃣ — Validar que el grupo y los autores pertenecen a la institución
    // activa, y que los estilos son de la categoría del grupo, antes de
    // escribir Products y las tablas puente UserProduct/ProductStyle.
    const categoryId = await this.assertGroupInTenant(product.groupId);

    if (authors?.length) {
      await this.assertActiveMembers(
        authors.map((author) => author.userId),
        institutionId,
      );
    }

    if (styles?.length) {
      await this.assertStylesMatchCategory(styles, categoryId);
    }

    // `releaseType` es obligatorio donde la categoría acepta AUDIO y prohibido
    // donde no. Se valida siempre, incluso cuando no viene: que falte en un
    // lanzamiento de música es justo el caso que hay que rechazar.
    await this.assertReleaseType(categoryId, product.releaseType);

    // Guarda G8 — la ficha técnica se valida contra el esquema de la categoría
    // ANTES de escribir nada: una clave inventada o un texto de 5 MB no llegan
    // a la columna `Json`, que Postgres no valida por su cuenta. Solo si viene:
    // sin ficha no hay nada que validar y la consulta de la categoría sobra.
    if (product.metadata !== undefined) {
      await this.assertMetadataValid(categoryId, product.metadata);
    }

    /**
     * FASE 1️⃣ — Crear imágenes (fuera de transacción)
     */
    const photoResults: { uid: string; isMain: boolean }[] = [];

    const savePhoto = async (
      images: {
        base64: string;
        name: string;
        folder: string;
        isMain?: boolean;
      }[],
    ) => {
      for (const image of images) {
        const photo = await this.photosService.createPhotoUseCase({
          base64: image.base64,
          name: product.name,
          folder: image.folder,
        });

        photoResults.push({
          uid: photo.uid,
          isMain: image.isMain ?? false,
        });
      }

      /* Garantizar una sola imagen principal */
      if (photoResults.length) {
        const hasMain = photoResults.some((p) => p.isMain);
        if (!hasMain) {
          photoResults[0].isMain = true;
        }
      }
    };

    /* Convertir price a Decimal */
    const parsedProduct = {
      ...product,
      price:
        product.price !== undefined ? new Decimal(product.price) : undefined,
      metadata: toJsonInput(product.metadata),
      institutionId,
      // Fase 7, tarea 7.1 — nace en DRAFT, invisible en galería y cola del
      // docente. La subida es una pista por request: el producto existe
      // unos segundos sin pistas. `POST /products/:uid/submit` valida los
      // invariantes y recién ahí pasa a PENDING.
      status: ProductStatus.DRAFT,
    };

    /**
     * FASE 2️⃣ — Transacción
     */
    return this.prisma.$transaction(async (tx) => {
      // 1️⃣ Producto
      const createdProduct = await tx.products.create({
        data: parsedProduct,
        select: { uid: true, name: true },
      });
      setAuditTarget({ type: 'product', id: createdProduct.uid, label: createdProduct.name });

      // 2️⃣ Autores
      if (authors?.length) {
        await tx.userProduct.createMany({
          data: authors.map((author) => ({
            userId: author.userId,
            productId: createdProduct.uid,
            isAuthor: author.isAuthor ?? false,
          })),
          skipDuplicates: true,
        });
      }

      // 3️⃣ Estilos
      if (styles?.length) {
        await tx.productStyle.createMany({
          data: styles.map((styleId) => ({
            productId: createdProduct.uid,
            styleId,
          })),
          skipDuplicates: true,
        });
      }

      // 4️⃣ Relación producto ↔ imágenes
      if (images?.length) {
        await savePhoto(images);
        await tx.productPhoto.createMany({
          data: photoResults.map((photo) => ({
            productId: createdProduct.uid,
            photoId: photo.uid,
            isMain: photo.isMain,
          })),
        });
      }

      return {
        uid: createdProduct.uid,
        photos: photoResults.map((p) => ({
          uid: p.uid,
          isMain: p.isMain,
        })),
      };
    });
  }

  /* =========================
   * SUBMIT — POST /products/:uid/submit (Fase 7, tarea 7.1)
   *
   * `DRAFT` → `PENDING`, recién acá se hacen cumplir los invariantes que
   * `POST /products/create` no puede exigir de una: la subida es una pista
   * por request, así que el producto existe unos segundos sin pistas.
   * Aplica a TODAS las categorías (decisión del plan) — el bug que arregla
   * (una imagen que falla a mitad de subida deja una obra rota en la cola)
   * es de `artes`, no de música.
   * ========================= */
  async submitProductUseCase(
    productId: string,
    userId: string,
    contextRole: string,
  ) {
    // Autoría en el where, no en un if posterior — 404, no 403.
    const product = await this.prisma.products.findFirst({
      where: { uid: productId, authors: { some: { userId } } },
      select: {
        uid: true,
        status: true,
        groupId: true,
        releaseType: true,
        photos: { where: { isMain: true }, select: { photoId: true } },
        tracks: { where: { isActive: true }, select: { uid: true } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');

    if (product.status !== ProductStatus.DRAFT) {
      throw new BadRequestException('La obra ya fue enviada a revisión');
    }

    const categoryId = await this.assertGroupInTenant(product.groupId);
    const category = await this.getCategoryMedia(categoryId);

    // El mensaje dice QUÉ falta, no "faltan datos": lo lee alguien parado en
    // un formulario (pedido explícito del brief de la Fase 7).
    const missing: string[] = [];
    if (!product.photos.length) {
      missing.push('una foto principal');
    }
    if (category.mediaKinds.includes(MediaKind.AUDIO)) {
      if (!product.tracks.length) missing.push('al menos una pista de audio');
      if (!product.releaseType) {
        missing.push('el tipo de lanzamiento (SINGLE, EP o ALBUM)');
      }
    }

    if (missing.length) {
      throw new BadRequestException(
        `Para enviar a revisión falta: ${missing.join(', ')}`,
      );
    }

    // La obra del docente se publica sin revisión.
    const status = can(contextRole, 'products.publish')
      ? ProductStatus.APPROVED
      : ProductStatus.PENDING;

    const updated = await this.prisma.products.update({
      where: { uid: productId },
      data: {
        status,
        feedback: null,
        // Entra a la cola ahora; el docente publica directo y no espera.
        submittedAt: status === ProductStatus.PENDING ? new Date() : null,
      },
      select: { uid: true, status: true },
    });
    if (status === ProductStatus.PENDING) {
      domainEvents.emit('product.submitted', { productId, actorId: userId });
    }
    return updated;
  }

  /* =========================
   * READ
   * ========================= */

  // Público: alimenta la galería sin sesión, ver Product.controller.ts.
  async getAll(options: GetProductsDto = {}) {
    const { page = 1, limit = 10, styleId } = options;

    // Mismas dos reglas que la galería: solo obras aprobadas y activas (sin
    // esto se publicaban PENDING y REJECTED con el feedback del docente
    // adentro), y el estilo solo si lo pidieron —escrito `some: { styleId }` a
    // secas, un `styleId` undefined se colapsa a `some: {}`, que filtra por
    // "tener algún estilo".
    // Por uid y no por nombre: desde la migración
    // `20260824190000_styles_catalogo_por_categoria` un estilo existe UNA sola
    // vez en toda la plataforma, así que el uid que manda la galería es el
    // único que hay. Mientras el catálogo estuvo repetido por grupo hubo que
    // resolver el nombre primero, y ese rodeo ya no hace falta.

    return runWithoutTenant(() =>
      this.prisma.products.findMany({
        skip: (page - 1) * limit,
        take: limit,
        where: {
          isActive: true,
          status: 'APPROVED',
          hiddenAt: null,
          ...(styleId ? { styles: { some: { styleId } } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        include: {
          authors: {
            select: {
              isAuthor: true,
              user: {
                select: {
                  name: true,
                  lastName: true,
                },
              },
            },
          },
          photos: {
            select: {
              isMain: true,
              photo: {
                select: {
                  uid: true,
                  name: true,
                  url: true,
                },
              },
            },
          },
          group: {
            select: {
              groupCategory: {
                select: { mediaKinds: true, metadataSchema: true },
              },
            },
          },
          tracks: ProductService.TRACK_INCLUDE,
        },
      }),
    );
  }

  // Público: alimenta la galería sin sesión, ver Product.controller.ts.
  async getGalleryHome(options: GetProductsDto = {}) {
    const { page = 1, limit = 10, styleId, categorySlug } = options;

    // El filtro por estilo solo existe si el usuario eligió uno. Escrito como
    // `styles: { some: { styleId } }` a secas, con `styleId` undefined Prisma
    // lo colapsa a `some: {}` — que NO es "sin filtro" sino "que tenga al
    // menos un estilo". La galería sin filtro escondía entonces toda obra
    // aprobada sin estilos cargados.
    // Por uid y no por nombre: desde la migración
    // `20260824190000_styles_catalogo_por_categoria` un estilo existe UNA sola
    // vez en toda la plataforma, así que el uid que manda la galería es el
    // único que hay. Mientras el catálogo estuvo repetido por grupo hubo que
    // resolver el nombre primero, y ese rodeo ya no hace falta.

    return runWithoutTenant(() =>
      this.prisma.products.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        where: {
          isActive: true,
          status: 'APPROVED',
          hiddenAt: null,
          ...(styleId ? { styles: { some: { styleId } } } : {}),
          // Filtro por disciplina, para las vitrinas por categoria (`/music`).
          // Con spread condicional por la misma disciplina que el estilo: un
          // filtro opcional nunca deja pasar `undefined` hacia adentro.
          ...(categorySlug
            ? { group: { groupCategory: { slug: categorySlug } } }
            : {}),
        },
        select: {
          uid: true,
          name: true,
          madeAt: true,
          photos: {
            where: { isMain: true },
            select: {
              photo: {
                select: {
                  uid: true,
                  name: true,
                  url: true,
                },
              },
            },
          },
          // Autor y estilo son datos publicos: el portafolio `/artist/:uid` ya
          // los expone. No agregar aca nada que no lo sea --precio de reserva,
          // feedback del docente--: esta consulta es cross-tenant.
          authors: {
            select: {
              isAuthor: true,
              user: { select: { uid: true, name: true, lastName: true } },
            },
          },
          styles: {
            select: { style: { select: { uid: true, name: true } } },
          },
          group: {
            select: {
              groupCategory: {
                select: { mediaKinds: true, metadataSchema: true },
              },
            },
          },
          tracks: ProductService.TRACK_INCLUDE,
        },
      }),
    );
  }

  /**
   * Fase 6, tarea 6.3 — `GET /products/get/:uid` era público, SIN
   * `@UseGuards` y con `where: { uid }` a secas: con solo el uid devolvía la
   * fila entera —precio, `status` y el `feedback` del docente— de una obra
   * en cualquier estado. Se parte en dos, mismo precedente que `getGroup` →
   * `GET /products/group/:uid` el 2026-08-24
   * (documentacion/errors/products/2026-08-24-la-galeria-vacia-por-un-undefined.md):
   *
   * - `getByIdPublic`: `APPROVED` + `isActive` en el `where`, `select`
   *   explícito que NUNCA lista `feedback` ni `status` — a propósito no es
   *   `include`, que habría devuelto la fila completa igual que antes.
   * - `getByIdPrivate`: autoría en el `where` (404, no 403), cualquier
   *   estado, con `feedback` — para que el dueño pueda corregir lo
   *   rechazado. Ver `ShowImage.tsx` (pública) vs `UpdatePicture.tsx`
   *   (privada) en el plan.
   */
  private static readonly PRODUCT_PUBLIC_SELECT = {
    uid: true,
    name: true,
    description: true,
    price: true,
    madeAt: true,
    videoUrl: true,
    metadata: true,
    releaseType: true,
    authors: {
      select: {
        isAuthor: true,
        userId: true,
      },
    },
    photos: {
      select: {
        photo: {
          select: {
            uid: true,
            name: true,
            url: true,
          },
        },
        isMain: true,
      },
    },
    styles: {
      select: {
        styleId: true,
      },
    },
    group: {
      select: {
        groupCategory: { select: { mediaKinds: true, metadataSchema: true } },
      },
    },
    tracks: ProductService.TRACK_INCLUDE,
  } as const;

  // Público: alimenta la ficha de detalle sin sesión, ver Product.controller.ts.
  async getByIdPublic(uid: string) {
    const product = await runWithoutTenant(() =>
      this.prisma.products.findFirst({
        where: { uid, status: 'APPROVED', isActive: true, hiddenAt: null },
        select: ProductService.PRODUCT_PUBLIC_SELECT,
      }),
    );

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return product;
  }

  /** Lo que ven el dueño (`getByIdPrivate`) y el revisor (`getByIdForReview`):
   *  la obra entera, en cualquier estado. */
  private static readonly PRODUCT_PRIVATE_INCLUDE = {
    authors: {
      select: {
        isAuthor: true,
        userId: true,
      },
    },
    photos: {
      select: {
        photo: {
          select: {
            uid: true,
            name: true,
            url: true,
          },
        },
        isMain: true,
      },
    },
    styles: {
      select: {
        styleId: true,
      },
    },
    group: {
      select: {
        groupCategory: {
          select: { mediaKinds: true, metadataSchema: true },
        },
      },
    },
    tracks: ProductService.TRACK_INCLUDE,
  } as const;

  /**
   * Privada — `GET /products/mine/:uid`. Cualquier estado, con `feedback` y
   * `status`: es lo que necesita el dueño para corregir una obra rechazada.
   * Autoría en el `where`, no en un `if` posterior: 404, no 403 — mismo
   * criterio que `updateProductUseCase`.
   */
  async getByIdPrivate(uid: string, userId: string) {
    const product = await this.prisma.products.findFirst({
      where: { uid, authors: { some: { userId } } },
      include: ProductService.PRODUCT_PRIVATE_INCLUDE,
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return product;
  }

  /**
   * Revisión — `GET /products/review/:uid`. Lo mismo que ve el dueño, para que
   * el revisor escuche y lea la obra antes de aprobarla. Sin filtro de autoría:
   * el rol lo exige el controller y la institución la inyecta la extensión.
   * Un DRAFT no se revisa todavía: 404, igual que en el listado del grupo.
   */
  async getByIdForReview(uid: string, reviewer: ActorContext) {
    const product = await this.prisma.products.findFirst({
      where: {
        uid,
        status: { not: 'DRAFT' },
        ...ProductService.reviewScope(reviewer),
      },
      include: ProductService.PRODUCT_PRIVATE_INCLUDE,
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return product;
  }

  /** Lo que espera revisión de `reviewer`: nunca sus propias obras. */
  private static reviewQueueWhere(reviewer: ActorContext): Prisma.ProductsWhereInput {
    return {
      status: ProductStatus.PENDING,
      isActive: true,
      authors: { none: { userId: reviewer.uid } },
      ...ProductService.reviewScope(reviewer),
    };
  }

  /**
   * Contador del sidebar (`GET /pending-counts`): la cola de revisión sin
   * traer obras. Mismo alcance que `getReviewQueue`.
   */
  async countReviewQueue(reviewer: ActorContext) {
    const grouped = await this.prisma.products.groupBy({
      by: ['groupId'],
      where: ProductService.reviewQueueWhere(reviewer),
      _count: { _all: true },
    });
    const byGroup: Record<string, number> = {};
    let count = 0;
    for (const g of grouped) {
      byGroup[g.groupId] = g._count._all;
      count += g._count._all;
    }
    return { count, byGroup };
  }

  /**
   * Cola de revisión del inicio — `GET /products/review-queue`. Una sola
   * consulta en vez de una por grupo. El alcance es el de `reviewScope`
   * (docente: sus grupos; `products.review.all`: todo su tenant) y nunca
   * incluye obras propias. Sin `institutionId` en el where: lo inyecta la
   * extensión. `total` y `byGroup` ignoran `groupId` y `limit`.
   */
  async getReviewQueue(
    reviewer: ActorContext,
    query: ReviewQueueQueryDto = {},
  ): Promise<ReviewQueue> {
    const { limit = 20, groupId } = query;
    const where = ProductService.reviewQueueWhere(reviewer);

    const [grouped, items] = await Promise.all([
      this.prisma.products.groupBy({
        by: ['groupId'],
        where,
        _count: { _all: true },
      }),
      this.prisma.products.findMany({
        where: { ...where, ...(groupId ? { groupId } : {}) },
        orderBy: [
          { submittedAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        take: limit,
        select: REVIEW_QUEUE_SELECT,
      }),
    ]);

    const groups = grouped.length
      ? await this.prisma.groups.findMany({
          where: { uid: { in: grouped.map((g) => g.groupId) } },
          select: { uid: true, name: true },
        })
      : [];
    const names = new Map(groups.map((g) => [g.uid, g.name]));

    const byGroup = grouped
      .map((g) => ({
        groupId: g.groupId,
        groupName: names.get(g.groupId) ?? '',
        count: g._count._all,
      }))
      .sort((a, b) => b.count - a.count);

    return {
      total: byGroup.reduce((sum, g) => sum + g.count, 0),
      byGroup,
      items,
    };
  }

  /**
   * Últimas obras publicadas de la institución activa — `GET
   * /products/recent`. Sin `runWithoutTenant`: la galería pública es
   * cross-tenant, esta no. No hay `approvedAt`: editar una APPROVED la manda
   * a PENDING, así que `updatedAt` aproxima la fecha de aprobación.
   */
  async getRecent(
    query: RecentProductsQueryDto = {},
  ): Promise<RecentProduct[]> {
    return this.prisma.products.findMany({
      where: {
        status: ProductStatus.APPROVED,
        isActive: true,
        hiddenAt: null,
        group: { isActive: true },
      },
      orderBy: { updatedAt: 'desc' },
      take: query.limit ?? 12,
      select: RECENT_PRODUCT_SELECT,
    });
  }

  /**
   * Las obras de un grupo, en todos sus estados, para el dashboard.
   *
   * Reemplazó a la lectura pública `getAllByGroup`, borrada el 2026-08-24: era
   * el mismo `where: { groupId }` pero envuelto en `runWithoutTenant()` y sin
   * guards en el controller, así que publicaba las obras PENDING y REJECTED de
   * cualquier grupo a quien tuviera el uid.
   *
   * La diferencia es TODA la diferencia: sin `runWithoutTenant()`, la
   * extensión inyecta el institutionId y un groupId de otra institución
   * devuelve vacío. La pública existe para la galería, que no tiene tenant
   * resuelto — ver el spec 2026-08-12-pantalla-del-grupo-design § 5.
   */
  async getAllByGroupPrivate(
    groupId: string,
    viewer: ActorContext,
    options: GetProductsDto = {},
  ) {
    const { page = 1, limit = 10 } = options;

    return this.prisma.products.findMany({
      // Fase 7, tarea 7.1 — un DRAFT ajeno no es asunto del grupo: es un
      // borrador a medio subir, todavía sin pasar por `submit`. Solo su
      // propio autor lo ve, en `GET /products/mine`. Excluido explícito
      // (`not: 'DRAFT'`), no "solo PENDING/APPROVED/REJECTED" a mano: así
      // un estado nuevo el día de mañana entra por default, no se olvida.
      // La cola de `ReviewArtWorks` y la ficha del grupo. Pendientes y
      // rechazadas (con el feedback del docente) solo las ve quien revisa ese
      // grupo o modera la institución; el resto, lo publicado.
      where: {
        groupId,
        status: { not: 'DRAFT' },
        // Una obra dada de baja por moderación ya no es del grupo; su autor
        // la sigue viendo en `GET /products/mine`.
        isActive: true,
        ...(!can(viewer.contextRole, 'products.review.all') &&
          !can(viewer.contextRole, 'products.moderate') && {
            OR: [
              { group: { profesorId: viewer.uid } },
              { status: 'APPROVED', isActive: true, hiddenAt: null },
            ],
          }),
      },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        photos: {
          select: {
            photo: {
              select: {
                uid: true,
                name: true,
                url: true,
              },
            },
            isMain: true,
          },
        },
        authors: {
          select: {
            isAuthor: true,
            userId: true,
          },
        },
        group: {
          select: {
            groupCategory: {
              select: { mediaKinds: true, metadataSchema: true },
            },
          },
        },
        tracks: ProductService.TRACK_INCLUDE,
      },
    });
  }

  // Público: alimenta el portafolio del autor sin sesión, ver
  // Product.controller.ts. La galería pública SOLO muestra obras APPROVED +
  // isActive de grupos activos — sin este where se publicaban PENDING/
  // REJECTED con el feedback del docente adentro (bug de privacidad).
  async getAllByAuthor(authorId: string, options: GetProductsDto = {}) {
    const { page = 1, limit = 10 } = options;

    return runWithoutTenant(() =>
      this.prisma.products.findMany({
        where: {
          // Una cuenta desactivada por su dueño no muestra obras.
          authors: {
            some: { userId: authorId, user: { isActive: true } },
          },
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
          group: { isActive: true },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { madeAt: 'desc' },
        include: {
          photos: {
            where: { isMain: true },
            select: {
              photo: {
                select: {
                  uid: true,
                  name: true,
                  url: true,
                },
              },
            },
          },
          authors: {
            select: {
              isAuthor: true,
              userId: true,
            },
          },
          styles: {
            select: {
              style: {
                select: { name: true },
              },
            },
          },
          group: {
            select: { uid: true, name: true },
          },
          tracks: ProductService.TRACK_INCLUDE,
        },
      }),
    );
  }

  /**
   * Bandeja de trabajo del propio usuario: todos los estados (PENDING,
   * REJECTED, APPROVED), acotada a la institución activa.
   *
   * Sin `runWithoutTenant()` a propósito — `Products` está en SCOPED_MODELS,
   * así que la extensión de tenant inyecta el institutionId sola. Distinta de
   * `getAllByAuthor` (pública, solo APPROVED, cualquier uid de la URL): ver
   * documentacion/Modulos/Products.md § "Dos rutas por groupId, no una", mismo
   * patrón aplicado acá.
   */
  async getMine(userId: string, options: GetProductsDto = {}) {
    const { page = 1, limit = 10, groupId } = options;

    return this.prisma.products.findMany({
      where: {
        authors: { some: { userId } },
        // El grupo activo del sidebar. Es opcional a propósito: sin él la
        // bandeja mezclaba las obras de MÚSICA con las de ARTES, porque la
        // extensión de tenant acota a la institución, no al grupo.
        ...(groupId && { groupId }),
      },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        photos: {
          select: {
            isMain: true,
            photo: {
              select: {
                uid: true,
                name: true,
                url: true,
              },
            },
          },
        },
        authors: {
          select: {
            isAuthor: true,
            userId: true,
          },
        },
        styles: {
          select: {
            styleId: true,
          },
        },
        tracks: ProductService.TRACK_INCLUDE,
      },
    });
  }

  /* =========================
   * UPDATE
   * ========================= */
  async updateProductUseCase(data: UpdateProductUseCase) {
    const { productId, userId, data: updateData, images, styles } = data;

    // El chequeo de autoría vive en el `where`, no en un `if` posterior: así no
    // hay forma de leer la obra ajena antes de rechazarla, y la respuesta es la
    // misma --404-- para "no existe" y para "no es tuya". Un 403 acá confirma
    // que la obra existe, que es el mismo criterio de `assertCanViewGroup`.
    //
    // Antes era un `findUnique` por uid a secas: la extensión de tenant impedía
    // cruzar instituciones, pero dentro de una cualquier rol con permiso de
    // edición podía sobrescribir la obra de otra persona.
    // `findFirst` y no `findUnique` porque `findUnique` no acepta filtros de
    // relación. Aprobar y rechazar siguen por su propio endpoint, con su rol.
    const product = await this.prisma.products.findFirst({
      where: { uid: productId, authors: { some: { userId } } },
      include: {
        photos: {
          select: {
            uid: true,
            photoId: true,
            isMain: true,
            photo: {
              select: { uid: true, url: true },
            },
          },
        },
      },
    });

    if (!product) throw new NotFoundException('Product not found');

    // Misma validación que en create: los estilos tienen que ser de la
    // categoría del grupo de la obra.
    if (styles?.length) {
      await this.assertStylesMatchCategory(
        styles,
        await this.assertGroupInTenant(product.groupId),
      );
    }

    // Mismo criterio que en create, pero solo si el cliente lo manda: no
    // exigirlo en cada edición de una obra que ya lo tiene puesto.
    if (updateData.releaseType !== undefined) {
      await this.assertReleaseType(
        await this.assertGroupInTenant(product.groupId),
        updateData.releaseType,
      );
    }

    // Guarda G8 — la ficha se valida contra el esquema de la categoría **del
    // producto** (resuelta desde su propio `groupId`), nunca contra una que
    // mande el cliente.
    if (updateData.metadata !== undefined) {
      await this.assertMetadataValid(
        await this.assertGroupInTenant(product.groupId),
        updateData.metadata,
      );
    }

    /**
     * FASE 1️⃣ — Guardar archivos nuevos en disco (fuera de transacción)
     * Si la transacción falla, se eliminan estos archivos.
     */
    const savedFiles: {
      fileName: string;
      url: string;
      folder: string;
      isMain: boolean;
    }[] = [];

    if (images && images.length > 0) {
      for (const img of images.filter((i) => !i.isExisting)) {
        // Mismo decodificador que `PhotosService`: tipo por los bytes y nombre
        // generado por el servidor.
        const { buffer, extension } = decodeImageBase64(img.base64!);
        const fileName = buildFileName(extension);
        const folder = img.folder ?? 'products';

        const fileResult = await photoManagement.save({
          fileBuffer: buffer,
          fileName,
          folderPath: folder,
        });

        savedFiles.push({
          fileName,
          url: fileResult.url,
          folder,
          isMain: img.isMain,
        });
      }
    }

    /* Convierte el precio de number a Decimal si está definido */
    const parsedData = {
      ...updateData,
      price:
        updateData.price !== undefined
          ? new Decimal(updateData.price)
          : undefined,
      metadata: toJsonInput(updateData.metadata),
    };

    /**
     * FASE 2️⃣ — Transacción atómica (TODO en BD se revierte si algo falla)
     */
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // 1️⃣ Update producto
        await tx.products.update({
          where: { uid: productId },
          data: {
            ...parsedData,
            // Fase 7, tarea 7.1 — un DRAFT que se edita sigue DRAFT: recién
            // `submit` lo manda a revisión. Todo lo demás (PENDING, APPROVED,
            // REJECTED) vuelve a PENDING, como ya hacía esto.
            ...this.statusDataAfterEdit(product.status),
            feedback: null,
          },
        });

        // 2️⃣ Sincronizar imágenes
        if (images && images.length > 0) {
          const incomingExistingUids = images
            .filter((img) => img.isExisting && img.uid)
            .map((img) => img.uid!);

          // Eliminar relaciones ProductPhoto de fotos removidas
          const toDelete = product.photos.filter(
            (p) => !incomingExistingUids.includes(p.photo.uid),
          );

          if (toDelete.length) {
            await tx.productPhoto.deleteMany({
              where: {
                productId,
                photoId: { in: toDelete.map((p) => p.photoId) },
              },
            });

            // Eliminar registros Photos de las fotos removidas
            await tx.photos.deleteMany({
              where: { uid: { in: toDelete.map((p) => p.photoId) } },
            });
          }

          // Resetear isMain de fotos que permanecen
          await tx.productPhoto.updateMany({
            where: { productId },
            data: { isMain: false },
          });

          // Crear registros Photos + ProductPhoto para fotos nuevas
          for (const file of savedFiles) {
            const newPhoto = await tx.photos.create({
              data: { name: file.fileName, url: file.url },
            });

            await tx.productPhoto.create({
              data: {
                productId,
                photoId: newPhoto.uid,
                isMain: file.isMain,
              },
            });
          }

          // Establecer isMain en foto existente seleccionada
          const mainImage = images.find((img) => img.isMain && img.isExisting);
          if (mainImage?.uid) {
            await tx.productPhoto.updateMany({
              where: {
                productId,
                photo: { uid: mainImage.uid },
              },
              data: { isMain: true },
            });
          }
        }

        // 3️⃣ Estilos
        if (styles) {
          await tx.productStyle.deleteMany({ where: { productId } });

          if (styles.length) {
            await tx.productStyle.createMany({
              data: styles.map((styleId) => ({ productId, styleId })),
              skipDuplicates: true,
            });
          }
        }

        return { uid: productId };
      });

      // Transacción exitosa → eliminar archivos viejos del disco
      if (images && images.length > 0) {
        const incomingExistingUids = images
          .filter((img) => img.isExisting && img.uid)
          .map((img) => img.uid!);

        const toDeleteFromDisk = product.photos.filter(
          (p) => !incomingExistingUids.includes(p.photo.uid),
        );

        for (const photo of toDeleteFromDisk) {
          try {
            const { folderPath, fileName } = parsePublicUrl(photo.photo.url);
            await photoManagement.remove(fileName, folderPath);
          } catch {
            // Archivo ya no existe, no es crítico
          }
        }
      }

      return result;
    } catch (error) {
      // Transacción falló → eliminar archivos nuevos del disco (rollback)
      for (const file of savedFiles) {
        try {
          await photoManagement.remove(file.fileName, file.folder);
        } catch {
          // Best-effort cleanup
        }
      }
      throw error;
    }
  }
  /**
   * Solo se revisan obras `PENDING` de otro autor. Antes el `update` aceptaba
   * cualquier estado: un docente aprobaba su propia obra o el borrador que un
   * estudiante todavía no había enviado.
   */
  async updateStatus(data: UpdateStatusUseCase) {
    const scope = ProductService.reviewScope({
      uid: data.reviewerUid,
      contextRole: data.contextRole,
    });
    const { count } = await this.prisma.products.updateMany({
      where: {
        uid: data.uid,
        status: ProductStatus.PENDING,
        authors: { none: { userId: data.reviewerUid } },
        ...scope,
      },
      data: {
        status: data.status,
        feedback: data.feedback ?? null,
        submittedAt: null,
      },
    });

    if (count === 0) {
      // Fuera de los grupos del docente es 404, igual que de otra institución.
      const exists = await this.prisma.products.findFirst({
        where: { uid: data.uid, ...scope },
        select: { uid: true },
      });
      if (!exists) throw new NotFoundException('Product not found');
      throw new BadRequestException(
        'Solo se revisan obras pendientes de otro autor',
      );
    }

    if (data.status === ProductStatus.APPROVED) {
      domainEvents.emit('product.approved', { productIds: [data.uid], actorId: data.reviewerUid });
    } else if (data.status === ProductStatus.REJECTED) {
      domainEvents.emit('product.rejected', {
        productIds: [data.uid],
        actorId: data.reviewerUid,
        feedback: data.feedback,
      });
    }

    return this.prisma.products.findUnique({ where: { uid: data.uid } });
  }

  async approveMany(productIds: string[], reviewer: ActorContext) {
    // Se leen antes de aprobar para saber a qué autores avisar: `updateMany`
    // solo devuelve la cuenta.
    const eligible = await this.prisma.products.findMany({
      where: {
        uid: { in: productIds },
        status: ProductStatus.PENDING,
        authors: { none: { userId: reviewer.uid } },
        ...ProductService.reviewScope(reviewer),
      },
      select: { uid: true },
    });
    const ids = eligible.map((p) => p.uid);
    if (!ids.length) return { count: 0 };

    const result = await this.prisma.products.updateMany({
      where: { uid: { in: ids }, status: ProductStatus.PENDING },
      data: { status: ProductStatus.APPROVED, submittedAt: null },
    });
    // Una notificación por autor, no una por obra (catálogo, `perAuthor`).
    domainEvents.emit('product.approved', { productIds: ids, actorId: reviewer.uid });
    return result;
  }

  /* =========================
   * MODERACIÓN — el director oculta o da de baja una obra publicada
   * de su institución; el Curador, las de la plataforma. Ocultar no toca el
   * estado de revisión: mostrarla de nuevo no obliga a recordar de dónde
   * venía. Dar de baja es `isActive: false`, que respetan todos los filtros
   * públicos; el autor no pierde sus archivos.
   * ========================= */
  async setVisibility(uid: string, hidden: boolean, moderatorUid: string) {
    const { count } = await this.prisma.products.updateMany({
      where: { uid, status: ProductStatus.APPROVED, isActive: true },
      data: hidden
        ? { hiddenAt: new Date(), hiddenBy: moderatorUid }
        : { hiddenAt: null, hiddenBy: null },
    });
    if (count === 0) throw new NotFoundException('Product not found');
    if (hidden) domainEvents.emit('product.hidden', { productId: uid, actorId: moderatorUid });
    return this.prisma.products.findUnique({
      where: { uid },
      select: { uid: true, status: true, hiddenAt: true },
    });
  }

  async moderateRemove(uid: string, moderatorUid: string) {
    const { count } = await this.prisma.products.updateMany({
      where: { uid, status: ProductStatus.APPROVED, isActive: true },
      data: { isActive: false },
    });
    if (count === 0) throw new NotFoundException('Product not found');
    domainEvents.emit('product.removed', { productId: uid, actorId: moderatorUid });
    return { uid };
  }

  /* =========================
   * VIDEO — PUT/DELETE /products/:uid/video (Fase 6, tarea 6.1)
   *
   * Una sola columna, dos caminos: el prefijo de `videoUrl` distingue link
   * externo (`https://…`) de archivo propio (`/video/…`, VIDEO_ROOT). El
   * DELETE solo borra del disco lo que es nuestro — un link externo no es un
   * archivo que este servidor posea.
   * ========================= */

  /** `true` si la URL es un archivo propio, servido desde VIDEO_ROOT. */
  private isOwnVideoFile(url: string): boolean {
    return url.startsWith(`${VIDEO_ROOT.urlPrefix}/`);
  }

  /** Borra el video viejo del disco, solo si era propio, y descuenta sus
   *  bytes de la cuota (Fase 8, tarea 8.1). Best-effort: un archivo que ya
   *  no está no es un error, y tampoco hay bytes que descontar. */
  private async removeOwnVideoIfLocal(
    url: string | null,
    institutionId: string,
  ): Promise<void> {
    if (!url || !this.isOwnVideoFile(url)) return;
    try {
      const { folderPath, fileName } = parsePublicUrl(url, VIDEO_ROOT);
      const freedBytes = await ownFileSizeBytes(fileName, folderPath, VIDEO_ROOT);
      await photoManagement.remove(fileName, folderPath, VIDEO_ROOT);
      await this.addStorageUsage(institutionId, -freedBytes);
    } catch {
      // Archivo ya no existe, no es crítico.
    }
  }

  async setVideo(data: SetVideoUseCase) {
    const { productId, userId, videoUrl, video, storageQuota } = data;

    // G3 — `fileFilter` descarta un MIME no permitido con `cb(null, false)`,
    // que NO es un error: el handler recibe `video === undefined`. Cubre a
    // la vez "MIME no permitido" y "no mandaron ni link ni archivo" — 400
    // explícito, nunca un TypeError al leer `video.path`.
    if (!video && !videoUrl) {
      throw new BadRequestException(
        'Mandá un link de video válido o un archivo en un formato permitido',
      );
    }

    // Magic bytes DESPUÉS de escribir — se auto-limpia y lanza si no matchea.
    if (video) {
      await verifyUploadedFile(video.path, 'video');
    }

    // El resto del trabajo puede fallar por autoría, categoría o la propia
    // base — si eso pasa con el archivo YA validado y escrito, queda
    // huérfano en disco para siempre si no se limpia acá.
    try {
      const product = await this.prisma.products.findFirst({
        where: { uid: productId, authors: { some: { userId } } },
        select: { uid: true, groupId: true, videoUrl: true, status: true },
      });
      if (!product) throw new NotFoundException('Product not found');

      const categoryId = await this.assertGroupInTenant(product.groupId);
      await this.assertCategoryAccepts(categoryId, MediaKind.VIDEO);

      // Fase 8, tarea 8.1 — corta ANTES de escribir en la base si el
      // archivo excede lo que le queda al plan. Un link externo no ocupa
      // disco propio, así que no consume cuota.
      if (video) {
        this.assertStorageQuota(storageQuota, video.size);
      }

      // El archivo tiene prioridad si llegaran los dos: no hay ambigüedad
      // real de negocio, y así el servicio nunca queda con un link a medio
      // validar mientras el archivo ya está escrito.
      const newVideoUrl = video
        ? `${VIDEO_ROOT.urlPrefix}/products/${video.filename}`
        : (videoUrl as string);

      await this.prisma.products.update({
        where: { uid: productId },
        data: {
          videoUrl: newVideoUrl,
          // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`.
          ...this.statusDataAfterEdit(product.status),
          feedback: null,
        },
      });

      if (video) {
        await this.addStorageUsage(storageQuota.institutionId, BigInt(video.size));
      }

      await this.removeOwnVideoIfLocal(product.videoUrl, storageQuota.institutionId);

      return { videoUrl: newVideoUrl };
    } catch (err) {
      if (video) await safeUnlink(video.path);
      throw err;
    }
  }

  /** Borra el audio de una pista del disco, best-effort, y descuenta sus
   *  bytes de la cuota. Mismo trío que ya usa `TrackService.deleteTrack`
   *  (`ownFileSizeBytes` + `photoManagement.remove` + `addStorageUsage`),
   *  para AUDIO_ROOT en vez de VIDEO_ROOT — ver `removeOwnVideoIfLocal`. */
  private async removeTrackAudio(url: string, institutionId: string): Promise<void> {
    try {
      const { folderPath, fileName } = parsePublicUrl(url, AUDIO_ROOT);
      const freedBytes = await ownFileSizeBytes(fileName, folderPath, AUDIO_ROOT);
      await photoManagement.remove(fileName, folderPath, AUDIO_ROOT);
      await this.addStorageUsage(institutionId, -freedBytes);
    } catch {
      // Archivo ya no existe, no es crítico.
    }
  }

  async deleteVideo(productId: string, userId: string, institutionId: string) {
    const product = await this.prisma.products.findFirst({
      where: { uid: productId, authors: { some: { userId } } },
      select: { uid: true, videoUrl: true, status: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    if (!product.videoUrl) {
      return { success: true };
    }

    await this.prisma.products.update({
      where: { uid: productId },
      data: {
        videoUrl: null,
        // Fase 7, tarea 7.1 — un DRAFT sigue DRAFT hasta `submit`.
        ...this.statusDataAfterEdit(product.status),
        feedback: null,
      },
    });

    await this.removeOwnVideoIfLocal(product.videoUrl, institutionId);

    return { success: true };
  }

  /* =========================
   * DELETE — DELETE /products/:uid (Tarea 0.5)
   *
   * Solo borra un DRAFT propio: una obra ya enviada a revisión (o
   * aprobada, o rechazada) no se borra por acá. Autoría en el `where`,
   * no en un `if` posterior — 404 para "no existe" y para "no es tuya",
   * mismo criterio que `updateProductUseCase`/`submitProductUseCase`.
   *
   * `Products`, `Track`, `ProductPhoto`, `ProductStyle` y `UserProduct`
   * llevan `ON DELETE RESTRICT`: hay que vaciar las filas puente y las
   * pistas ANTES de borrar la fila de `Products`, o Postgres corta con
   * una violación de FK. El `deleteProduct` viejo (un `products.delete`
   * a secas, comentado acá abajo) nunca hacía esto y jamás habría
   * funcionado para un producto con autores o fotos.
   * ========================= */
  async deleteProduct(
    productId: string,
    userId: string,
    institutionId: string,
  ) {
    const product = await this.prisma.products.findFirst({
      where: { uid: productId, authors: { some: { userId } } },
      select: {
        uid: true,
        name: true,
        status: true,
        videoUrl: true,
        photos: {
          select: { photoId: true, photo: { select: { url: true } } },
        },
        tracks: { select: { uid: true, audioUrl: true } },
      },
    });
    if (product) setAuditTarget({ type: 'product', id: product.uid, label: product.name });
    if (!product) throw new NotFoundException('Product not found');

    if (product.status !== ProductStatus.DRAFT) {
      throw new BadRequestException(
        'Solo se puede borrar una obra en borrador (DRAFT)',
      );
    }

    const trackUids = product.tracks.map((t) => t.uid);

    await this.prisma.$transaction(async (tx) => {
      if (trackUids.length) {
        await tx.trackAuthor.deleteMany({
          where: { trackId: { in: trackUids } },
        });
        await tx.track.deleteMany({ where: { uid: { in: trackUids } } });
      }
      await tx.productPhoto.deleteMany({ where: { productId } });
      await tx.productStyle.deleteMany({ where: { productId } });
      await tx.userProduct.deleteMany({ where: { productId } });
      if (product.photos.length) {
        await tx.photos.deleteMany({
          where: { uid: { in: product.photos.map((p) => p.photoId) } },
        });
      }
      await tx.products.delete({ where: { uid: productId } });
    });

    // Fila ya borrada → limpiar disco y descontar cuota. Best-effort: un
    // `unlink` que falla nunca puede tumbar un borrado que ya pasó.
    for (const track of product.tracks) {
      await this.removeTrackAudio(track.audioUrl, institutionId);
    }
    await this.removeOwnVideoIfLocal(product.videoUrl, institutionId);
    for (const photo of product.photos) {
      try {
        const { folderPath, fileName } = parsePublicUrl(photo.photo.url);
        await photoManagement.remove(fileName, folderPath);
      } catch {
        // Archivo ya no existe, no es crítico.
      }
    }

    return { success: true };
  }
}
