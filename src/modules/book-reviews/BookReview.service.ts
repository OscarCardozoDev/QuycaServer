import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import type { Prisma, $Enums } from 'src/generated/prisma/client';
import type { ReviewBlock } from './BookReview.interface';

export type CreateBookReviewInput = {
  bookId: string;
  authorId: string;
  institutionId: string;
  rating?: number;
  startedAt?: Date;
  finishedAt?: Date;
  blocks?: ReviewBlock[];
};

export type UpdateBookReviewInput = {
  status?: $Enums.ReviewStatus;
  rating?: number;
  startedAt?: Date;
  finishedAt?: Date;
  blocks?: ReviewBlock[];
};

/** Lo que toda lectura de reseña trae consigo: la ficha del libro que la grilla
 *  y el lector necesitan para pintarse sin una petición por tarjeta.
 *  `coverPhoto` es opcional (`coverPhotoId` es nullable) — el `select`
 *  anidado devuelve `null` cuando el libro no tiene portada, nunca falla. */
const BOOK_REVIEW_INCLUDE = {
  book: {
    select: {
      uid: true,
      title: true,
      author: true,
      genre: true,
      publishedAt: true,
      pages: true,
      coverPhoto: { select: { uid: true, url: true } },
    },
  },
} as const;

@Injectable()
export class BookReviewService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * El ÚNICO lugar del servicio que LEE `bookReview`.
   *
   * La extensión de tenant inyecta `institutionId`; `authorId` no lo conoce
   * nadie más que esta línea. Agregar una segunda consulta de lectura afuera
   * de acá es lo que `BookReview.isolation.spec.ts` rompe a propósito.
   *
   * `findMany` y no `findFirst`/`findUnique`: así `list` y `getOne` comparten
   * la MISMA puerta en vez de que cada una arme su propio `where`.
   */
  private mine(userId: string, where: Prisma.BookReviewWhereInput = {}) {
    return this.prisma.bookReview.findMany({
      // `authorId`/`isActive` van DESPUÉS del spread: si van antes, un
      // `where` del llamador que traiga esas mismas claves (p. ej.
      // `{ authorId: 'uid-de-otro' }`) las pisa y desactiva la guarda en
      // silencio. Mismo criterio que `buildScopedArgs` en
      // `src/tenant/tenant.extension.ts` con `institutionId`.
      where: { ...where, authorId: userId, isActive: true },
      orderBy: { updatedAt: 'desc' },
      include: BOOK_REVIEW_INCLUDE,
    });
  }

  /** Las reseñas del usuario, opcionalmente filtradas por estado. */
  list(userId: string, status?: $Enums.ReviewStatus) {
    return this.mine(userId, status ? { status } : {});
  }

  /**
   * Una reseña puntual, filtrada por `uid` DENTRO de `mine`. Nunca
   * `findUnique({ where: { uid } })`: esa consulta solo puede filtrar por la
   * clave única, así que devolvería la fila de cualquier autor y comparar el
   * autor después ya cargó en memoria el contenido ajeno.
   */
  async getOne(uid: string, userId: string) {
    const [review] = await this.mine(userId, { uid });
    if (!review) throw new NotFoundException('La reseña no existe');
    return review;
  }

  /**
   * `authorId` e `institutionId` salen del request (JWT + header), nunca del
   * body: aceptarlos del cliente permitiría crear una reseña a nombre de
   * otro. El libro tiene que existir en la institución activa: `Book` es
   * scoped, así que este `findFirst` ya sale filtrado por la extensión — un
   * libro de otra institución vuelve `null`.
   */
  async create(input: CreateBookReviewInput) {
    const book = await this.prisma.book.findFirst({ where: { uid: input.bookId } });
    if (!book) throw new BadRequestException('El libro no existe en esta institución');

    return this.prisma.bookReview.create({
      data: {
        bookId: input.bookId,
        authorId: input.authorId,
        status: 'DRAFT',
        rating: input.rating,
        startedAt: input.startedAt,
        finishedAt: input.finishedAt,
        blocks: (input.blocks ?? []) as Prisma.InputJsonValue,
      } as Prisma.BookReviewUncheckedCreateInput,
      include: BOOK_REVIEW_INCLUDE,
    });
  }

  /**
   * `authorId` va en el `where` de la escritura, no en un `if` posterior: si
   * la reseña es de otro autor, `updateMany` simplemente no toca ninguna
   * fila — no hace falta haberla leído antes para saber que no es tuya.
   */
  async update(uid: string, userId: string, data: UpdateBookReviewInput) {
    const result = await this.prisma.bookReview.updateMany({
      where: { uid, authorId: userId },
      data: {
        status: data.status,
        rating: data.rating,
        startedAt: data.startedAt,
        finishedAt: data.finishedAt,
        blocks: data.blocks as Prisma.InputJsonValue | undefined,
      },
    });
    if (result.count === 0) throw new NotFoundException('La reseña no existe');
    return this.getOne(uid, userId);
  }

  /** Soft delete. Mismo criterio de `where` que `update`. */
  async remove(uid: string, userId: string) {
    const result = await this.prisma.bookReview.updateMany({
      where: { uid, authorId: userId },
      data: { isActive: false },
    });
    if (result.count === 0) throw new NotFoundException('La reseña no existe');
  }
}
