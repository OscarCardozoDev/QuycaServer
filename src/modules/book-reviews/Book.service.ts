import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import type { GetOrCreateBookUseCase } from './BookReview.interface';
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
  async getOrCreate(input: GetOrCreateBookUseCase) {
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
        coverPhotoId: input.coverPhotoId,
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
    // La portada solo se completa si el libro no tenia ninguna: dos estudiantes
    // registrando el mismo libro es el caso normal, y el segundo no pisa la
    // portada que puso el primero.
    if (book.coverPhotoId === null && input.coverPhotoId) {
      fill.coverPhoto = { connect: { uid: input.coverPhotoId } };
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

  /**
   * Corregir el título o el autor de un libro. Solo docentes e institución.
   *
   * Va en un método —y en una ruta— aparte de `updateOne` a propósito. El
   * título y el autor son la IDENTIDAD de un libro que comparten todos los
   * que lo reseñaron, mientras que género, año y páginas son datos que
   * cualquier estudiante puede completar. Separarlos deja la autorización en
   * el decorador de la ruta, que es donde vive en este repo, en vez de en un
   * `if` de rol adentro del servicio.
   *
   * Cambiar título o autor **recalcula el `slug`**, que es la clave de
   * deduplicación. Si el slug nuevo ya es de otro libro de la institución, la
   * corrección estaba convirtiendo este libro en un duplicado de aquél: se
   * responde 409 en vez de dejar que Postgres tire un P2002 crudo. Fusionar
   * los dos libros (y mover sus reseñas) es otra operación, no ésta.
   */
  async updateIdentity(
    uid: string,
    data: { title?: string; author?: string },
  ) {
    const book = await this.prisma.book.findFirst({ where: { uid } });
    if (!book) throw new NotFoundException('El libro no existe');

    const title = data.title?.trim() || book.title;
    const author = data.author?.trim() || book.author;
    const slug = bookSlug(title, author);

    try {
      return await this.prisma.book.update({
        where: { uid },
        data: { title, author, slug },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          `Ya existe otro libro registrado como "${title}" de ${author}. ` +
            'Corregí el título o el autor para que no coincidan, o usá el libro que ya está.',
        );
      }
      throw error;
    }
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

/**
 * `true` si el error es una violación de índice único (P2002).
 *
 * Se mira el `code` y no `instanceof PrismaClientKnownRequestError`: el
 * cliente generado vive en `src/generated/prisma`, y un `instanceof` contra
 * una clase de ahí falla si el error viaja desde otra instancia del módulo.
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
