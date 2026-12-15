import { NotFoundException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from 'src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { tenantStorage } from 'src/tenant/tenant-context';
import { applyTenantScope } from 'src/tenant/tenant.extension';
import { BookReviewService } from '../BookReview.service';

// Test de integración: ejercita el servicio real contra Postgres real, con
// dos estudiantes DE LA MISMA institución. `tenant-isolation.spec.ts` ya
// prueba que la extensión aísla por institución — acá lo que se prueba es lo
// que la extensión NO sabe hacer: aislar por autor dentro de la misma
// institución. Ese filtro lo escribe `BookReview.service.ts` a mano, y este
// es el test que demuestra que efectivamente lo escribe.
config({ path: 'env/development.env' });

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const raw = new PrismaClient({ adapter: new PrismaPg(pool) });
const prisma = applyTenantScope(raw);
const service = new BookReviewService(prisma);

const SUFFIX = Date.now().toString(36);

let institutionId: string;
let userAId: string;
let userBId: string;
let bookId: string;
let reviewUidDeA: string;

/**
 * Ejecuta `fn` bajo el store de tenant dado.
 *
 * `tenantStorage.run(store, callback)` solo mantiene el store activo durante
 * la ejecución SÍNCRONA de `callback`. Los métodos de Prisma devuelven un
 * thenable lazy ("PrismaPromise") que no dispara la extensión hasta que
 * alguien llama `.then()` sobre él. Si el callback se limita a devolver ese
 * thenable sin tocarlo, el `.then()` real ocurre en el `await` de quien
 * llama —ya fuera de `run()`— y la extensión no filtra nada.
 *
 * Se reproduce acá el mismo fix que ya usa `runWithoutTenant` en
 * tenant-context.ts: encadenar `.then()` sobre el resultado de `fn()`
 * TODAVÍA dentro del callback síncrono de `run()`, para que la extensión
 * dispare mientras el store sigue activo. Copiado de
 * `src/tenant/tenant-isolation.spec.ts`.
 */
function runInStore<T>(
  store: { institutionId: string | null; bypass: boolean },
  fn: () => Promise<T>,
): Promise<T> {
  return tenantStorage.run(store, () => {
    const result = fn();
    return new Promise<T>((resolve, reject) => result.then(resolve, reject));
  });
}

function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInStore({ institutionId, bypass: false }, fn);
}

beforeAll(async () => {
  const plan = await raw.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'academia' } });
  const userType = await raw.userTypes.findFirstOrThrow();

  const institution = await raw.institution.create({
    data: {
      name: `Reseñas ${SUFFIX}`,
      slug: `iso-reviews-${SUFFIX}`,
      status: 'ACTIVE',
      timezone: 'UTC',
      city: 'Tunja',
      subscriptionPlanId: plan.uid,
    },
    select: { uid: true },
  });
  institutionId = institution.uid;

  const userA = await raw.users.create({
    data: {
      uid: randomUUID(),
      name: 'Estudiante',
      lastName: 'A',
      username: `iso-review-a-${SUFFIX}`,
      gender: 'NA',
      telNumber: '3000000000',
      userTypeId: userType.uid,
    },
    select: { uid: true },
  });
  userAId = userA.uid;

  const userB = await raw.users.create({
    data: {
      uid: randomUUID(),
      name: 'Estudiante',
      lastName: 'B',
      username: `iso-review-b-${SUFFIX}`,
      gender: 'NA',
      telNumber: '3000000000',
      userTypeId: userType.uid,
    },
    select: { uid: true },
  });
  userBId = userB.uid;

  const book = await raw.book.create({
    data: {
      title: `Libro ${SUFFIX}`,
      author: 'Autor de prueba',
      slug: `libro-${SUFFIX}`,
      institutionId,
    },
    select: { uid: true },
  });
  bookId = book.uid;

  // La reseña de A se crea a través del servicio (no de `raw`) para que el
  // resto del test ejercite el mismo camino que produce la app real.
  const review = await asTenant(() =>
    service.create({
      bookId,
      authorId: userAId,
      institutionId,
      rating: 5,
      blocks: [],
    }),
  );
  reviewUidDeA = review.uid;
});

afterAll(async () => {
  const errors: string[] = [];
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['bookReview', () => raw.bookReview.deleteMany({ where: { institutionId } })],
    ['book', () => raw.book.deleteMany({ where: { institutionId } })],
    ['users', () => raw.users.deleteMany({ where: { uid: { in: [userAId, userBId] } } })],
    ['institution', () => raw.institution.deleteMany({ where: { uid: institutionId } })],
  ];

  for (const [name, step] of steps) {
    try {
      await step();
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  await raw.$disconnect();
  await pool.end();

  if (errors.length > 0) {
    throw new Error(`afterAll cleanup had ${errors.length} failure(s):\n${errors.join('\n')}`);
  }
});

describe('aislamiento por autor dentro de la MISMA institución', () => {
  it('getOne de la reseña de A, pedida por B, tira NotFoundException (no 403, no el contenido)', async () => {
    await expect(asTenant(() => service.getOne(reviewUidDeA, userBId))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('list(B) no incluye la reseña de A', async () => {
    const reviews = await asTenant(() => service.list(userBId));
    expect(reviews.some((r) => r.uid === reviewUidDeA)).toBe(false);
  });

  it('update de la reseña de A, intentado por B, tira y no toca la fila', async () => {
    await expect(
      asTenant(() => service.update(reviewUidDeA, userBId, { rating: 1 })),
    ).rejects.toBeInstanceOf(NotFoundException);

    const stillA = await asTenant(() => service.getOne(reviewUidDeA, userAId));
    expect(stillA.rating).toBe(5);
  });

  it('remove de la reseña de A, intentado por B, tira y la reseña sigue activa', async () => {
    await expect(asTenant(() => service.remove(reviewUidDeA, userBId))).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const untouched = await raw.bookReview.findUniqueOrThrow({ where: { uid: reviewUidDeA } });
    expect(untouched.isActive).toBe(true);
  });

  it('control positivo: getOne de la propia reseña SÍ la devuelve', async () => {
    const own = await asTenant(() => service.getOne(reviewUidDeA, userAId));
    expect(own.uid).toBe(reviewUidDeA);
    expect(own.authorId).toBe(userAId);
  });

  it('getOne trae la ficha del libro incluida (BOOK_REVIEW_INCLUDE puesto de verdad)', async () => {
    const own = await asTenant(() => service.getOne(reviewUidDeA, userAId));
    expect(own.book.title).toBe(`Libro ${SUFFIX}`);
    expect(own.book.author).toBe('Autor de prueba');
  });

  it('mine no deja que el `where` del llamador pise authorId', async () => {
    // `mine` es privado — se accede igual, a propósito: es la superficie
    // exacta que la guarda G1 protege, y hoy ningún llamador público arma un
    // `where` malicioso, así que es la única forma de probar el ORDEN del
    // spread (y no solo el comportamiento de hoy) sin esperar a que exista
    // un caller real que lo haga.
    const serviceWithMine = service as unknown as {
      mine: (
        userId: string,
        where?: Record<string, unknown>,
      ) => Promise<Array<{ uid: string }>>;
    };

    // B intenta pisar el filtro pasando el authorId de A en el `where`. Si
    // `mine` pusiera `authorId: userId` ANTES del spread, este `where` lo
    // sobrescribiría y devolvería la reseña de A.
    const reviews = await asTenant(() =>
      serviceWithMine.mine(userBId, { authorId: userAId }),
    );
    expect(reviews.some((r) => r.uid === reviewUidDeA)).toBe(false);
  });
});

/**
 * Test estructural: lee el servicio como texto y falla si aparece una
 * consulta a `this.prisma.bookReview` sin `authorId` en su misma expresión.
 *
 * Por qué existe: la extensión de tenant filtra por institución sola,
 * `authorId` lo escribe cada consulta a mano en el servicio. El test de
 * integración de arriba prueba el comportamiento de HOY; este prueba que
 * mañana no se rompa en silencio — agregar una consulta nueva a
 * `bookReview` sin `authorId` (por ejemplo, un `findMany` de "todas las
 * reseñas de la institución" para un futuro panel) pone este test en rojo
 * antes de que llegue a producción, sin depender de que alguien escriba el
 * caso de integración correcto para esa consulta nueva.
 */
describe('BookReview.service — estructura de acceso (texto del archivo)', () => {
  const source = readFileSync(join(__dirname, '..', 'BookReview.service.ts'), 'utf-8');

  // mine (la única lectura), create, update, remove.
  const EXPECTED_OCCURRENCES = 4;

  function occurrenceIndexes(): number[] {
    const regex = /this\.prisma\.bookReview/g;
    const indexes: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(source)) !== null) {
      indexes.push(match.index);
    }
    return indexes;
  }

  /** Extrae la llamada completa `this.prisma.bookReview.metodo(...)` contando paréntesis balanceados. */
  function extractCall(fromIndex: number): string {
    const openParen = source.indexOf('(', fromIndex);
    let depth = 0;
    for (let i = openParen; i < source.length; i++) {
      if (source[i] === '(') depth++;
      if (source[i] === ')') {
        depth--;
        if (depth === 0) return source.slice(fromIndex, i + 1);
      }
    }
    throw new Error('Paréntesis sin cerrar leyendo BookReview.service.ts');
  }

  it(`this.prisma.bookReview aparece exactamente ${EXPECTED_OCCURRENCES} veces`, () => {
    expect(occurrenceIndexes().length).toBe(EXPECTED_OCCURRENCES);
  });

  it('cada consulta a this.prisma.bookReview incluye authorId en su propia expresión', () => {
    for (const index of occurrenceIndexes()) {
      expect(extractCall(index)).toContain('authorId');
    }
  });

  it('la única lectura (find*) de bookReview vive dentro del método privado `mine`', () => {
    const mineStart = source.indexOf('private mine(');
    expect(mineStart).toBeGreaterThan(-1);
    const mineEnd = source.indexOf('\n  }', mineStart);

    const findIndexes = [...source.matchAll(/this\.prisma\.bookReview\.find\w*/g)].map(
      (m) => m.index,
    );
    expect(findIndexes.length).toBe(1);
    for (const index of findIndexes) {
      expect(index).toBeGreaterThanOrEqual(mineStart);
      expect(index).toBeLessThan(mineEnd);
    }
  });
});
