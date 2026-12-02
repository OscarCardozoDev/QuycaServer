import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from 'src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { config } from 'dotenv';
import { tenantStorage } from 'src/tenant/tenant-context';
import { applyTenantScope } from 'src/tenant/tenant.extension';
import { BookService, bookSlug } from '../Book.service';

// Test de integración: ejercita `BookService.updateIdentity` contra Postgres
// real. El harness (siembra, limpieza, helper de store) está copiado de
// `BookReview.isolation.spec.ts` — no reinventarlo.
config({ path: 'env/development.env' });

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const raw = new PrismaClient({ adapter: new PrismaPg(pool) });
const prisma = applyTenantScope(raw);
const service = new BookService(prisma);

const SUFFIX = Date.now().toString(36);

let institutionAId: string;
let institutionBId: string;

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
 * `BookReview.isolation.spec.ts`.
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

function asTenantA<T>(fn: () => Promise<T>): Promise<T> {
  return runInStore({ institutionId: institutionAId, bypass: false }, fn);
}

async function createInstitution(suffix: string): Promise<string> {
  const plan = await raw.subscriptionPlan.findUniqueOrThrow({ where: { slug: 'academia' } });
  const institution = await raw.institution.create({
    data: {
      name: `Identidad ${suffix}`,
      slug: `iso-identity-${suffix}`,
      status: 'ACTIVE',
      timezone: 'UTC',
      city: 'Tunja',
      subscriptionPlanId: plan.uid,
    },
    select: { uid: true },
  });
  return institution.uid;
}

async function createBook(institutionId: string, title: string, author: string) {
  return raw.book.create({
    data: {
      title,
      author,
      slug: bookSlug(title, author),
      institutionId,
    },
  });
}

beforeAll(async () => {
  institutionAId = await createInstitution(`a-${SUFFIX}`);
  institutionBId = await createInstitution(`b-${SUFFIX}`);
});

afterAll(async () => {
  const errors: string[] = [];
  const steps: Array<[string, () => Promise<unknown>]> = [
    ['book A', () => raw.book.deleteMany({ where: { institutionId: institutionAId } })],
    ['book B', () => raw.book.deleteMany({ where: { institutionId: institutionBId } })],
    ['institution A', () => raw.institution.deleteMany({ where: { uid: institutionAId } })],
    ['institution B', () => raw.institution.deleteMany({ where: { uid: institutionBId } })],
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

describe('BookService.updateIdentity', () => {
  it('corrige el título y recalcula el slug contra bookSlug (no un string a mano)', async () => {
    const book = await createBook(institutionAId, 'Cien anos de soledad', 'Garcia Marquez');

    const updated = await asTenantA(() =>
      service.updateIdentity(book.uid, { title: 'Cien años de soledad' }),
    );

    expect(updated.title).toBe('Cien años de soledad');
    expect(updated.slug).toBe(bookSlug('Cien años de soledad', 'Garcia Marquez'));
  });

  it('si solo viene author, el title se conserva y el slug refleja ambos', async () => {
    const book = await createBook(institutionAId, 'El tunel', 'Sabato');

    const updated = await asTenantA(() =>
      service.updateIdentity(book.uid, { author: 'Ernesto Sabato' }),
    );

    expect(updated.title).toBe('El tunel');
    expect(updated.author).toBe('Ernesto Sabato');
    expect(updated.slug).toBe(bookSlug('El tunel', 'Ernesto Sabato'));
  });

  it('un title en blanco no borra el valor existente', async () => {
    const book = await createBook(institutionAId, 'Rayuela', 'Cortazar');

    const updated = await asTenantA(() => service.updateIdentity(book.uid, { title: '   ' }));

    expect(updated.title).toBe('Rayuela');
    expect(updated.slug).toBe(bookSlug('Rayuela', 'Cortazar'));
  });

  it('si el slug nuevo choca con otro libro de la misma institución, tira ConflictException y no toca la fila', async () => {
    const target = await createBook(institutionAId, 'Ficciones', 'Borges');
    const other = await createBook(institutionAId, 'El aleph', 'Jorge Luis Borges');

    await expect(
      asTenantA(() =>
        service.updateIdentity(other.uid, { title: 'Ficciones', author: 'Borges' }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const untouched = await raw.book.findUniqueOrThrow({ where: { uid: other.uid } });
    expect(untouched.title).toBe('El aleph');
    expect(untouched.author).toBe('Jorge Luis Borges');

    // control: el libro contra el que chocó sigue existiendo tal cual
    const stillTarget = await raw.book.findUniqueOrThrow({ where: { uid: target.uid } });
    expect(stillTarget.title).toBe('Ficciones');
  });

  it('un uid inexistente tira NotFoundException', async () => {
    await expect(
      asTenantA(() =>
        service.updateIdentity('00000000-0000-0000-0000-000000000000', { title: 'x' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un libro de OTRA institución tira NotFoundException (la extensión de tenant lo filtra)', async () => {
    const bookB = await createBook(institutionBId, 'Libro de B', 'Autor de B');

    await expect(
      asTenantA(() => service.updateIdentity(bookB.uid, { title: 'Robado' })),
    ).rejects.toBeInstanceOf(NotFoundException);

    const untouched = await raw.book.findUniqueOrThrow({ where: { uid: bookB.uid } });
    expect(untouched.title).toBe('Libro de B');
  });
});
