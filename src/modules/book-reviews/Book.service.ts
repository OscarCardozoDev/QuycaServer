import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import type { Prisma } from 'src/generated/prisma/client';

const SLUG_MAX_LENGTH = 360; // espeja Book.slug @db.VarChar(360)
const SEARCH_TAKE = 20; // es un autocompletado, no un listado completo

/**
 * Normaliza título + autor a una clave de deduplicación.
 *
 * OJO: `normalize('NFD')` descompone la ñ en `n` + tilde combinante, así que
 * "Muñoz" y "Munoz" terminan en el mismo slug. Para una clave de
 * deduplicación es exactamente lo que se quiere — no "arreglar" esto después.
 */
export function bookSlug(title: string, author: string): string {
  const slug = `${title} ${author}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // marcas combinantes (tildes, diéresis)
    .replace(/[^\p{L}\p{N}\s]/gu, '') // puntuación fuera, letras/números/espacios adentro
    .trim()
    .replace(/\s+/g, '-');

  return slug.slice(0, SLUG_MAX_LENGTH);
}

export type GetOrCreateBookInput = {
  title: string;
  author: string;
  genre?: string;
  publishedAt?: number;
  pages?: number;
  institutionId: string;
};

@Injectable()
export class BookService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Registrar un libro o reutilizar el que ya existe con el mismo slug.
   *
   * Dos estudiantes registrando el mismo libro a la vez es el caso normal, no
   * un conflicto: nunca tira 409. El `upsert` resuelve la carrera de forma
   * atómica — `update: {}` es un no-op a propósito, así el segundo caller
   * nunca pisa `title`/`author` del primero (el slug ya los dedujo iguales).
   *
   * Después del upsert se completan genre/publishedAt/pages SOLO si están en
   * null: es información que suma sin pisar lo que el primer estudiante ya
   * cargó. Ventana de carrera aceptada acá: si dos completados concurrentes
   * llegan al mismo campo null, gana el último — no es un dato crítico.
   *
   * `institutionId` no se escribe en el `create`: la extensión de tenant lo
   * inyecta sola (Book está en SCOPED_MODELS). El `institutionId` del `where`
   * SÍ hay que declararlo porque es parte del valor del índice compuesto
   * `institutionId_slug`, no un filtro manual — sin él Prisma no puede armar
   * la clave única.
   */
  async getOrCreate(input: GetOrCreateBookInput) {
    const slug = bookSlug(input.title, input.author);

    const book = await this.prisma.book.upsert({
      where: {
        institutionId_slug: { institutionId: input.institutionId, slug },
      },
      create: {
        title: input.title,
        author: input.author,
        slug,
        genre: input.genre,
        publishedAt: input.publishedAt,
        pages: input.pages,
      } as Prisma.BookUncheckedCreateInput,
      update: {},
    });

    const fill: Prisma.BookUpdateInput = {};
    if (book.genre === null && input.genre) fill.genre = input.genre;
    if (book.publishedAt === null && input.publishedAt !== undefined) {
      fill.publishedAt = input.publishedAt;
    }
    if (book.pages === null && input.pages !== undefined) {
      fill.pages = input.pages;
    }

    if (Object.keys(fill).length === 0) return book;

    return this.prisma.book.update({ where: { uid: book.uid }, data: fill });
  }

  /** Autocompletado por título o autor. */
  search(q: string) {
    return this.prisma.book.findMany({
      where: {
        isActive: true,
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { author: { contains: q, mode: 'insensitive' } },
        ],
      },
      take: SEARCH_TAKE,
    });
  }

  /** Completar género/año/páginas de un libro ya registrado. */
  updateOne(
    uid: string,
    data: {
      genre?: string;
      publishedAt?: number;
      pages?: number;
      coverPhotoId?: string;
    },
  ) {
    // `where: { uid }` a secas: la extensión de tenant le mezcla el
    // `institutionId` activo, así que un uid de otra institución no matchea.
    return this.prisma.book.update({ where: { uid }, data });
  }
}
