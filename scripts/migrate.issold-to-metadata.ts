import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as path from 'path';
import * as dotenv from 'dotenv';

// Vive en scripts/ y no en env/ como su precedente
// (migrate.category-to-groupcategory.ts): `/env` esta gitignoreado, asi que un
// script ahi solo entra al repo con `git add -f`, en la misma carpeta donde vive
// development.env con JWT_SECRET y la clave de Resend. scripts/ ya esta trackeado.

dotenv.config({ path: path.join(__dirname, '..', 'env', 'development.env') });

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) as any });

/**
 * Fase 7, tarea 7.3 — backfill `Products.isSold` → `metadata.isSold`.
 * obsidian/Raw/Planes/2026-09-14-productos-por-categoria.md
 *
 * Solo escribe cuando `isSold = true`: `false` es el default de
 * `metadata.isSold` (esquema `sonoro`/`visual`/`escenico`/`audiovisual`,
 * `Product.metadata.interface.ts`), así que un `false` explícito no suma
 * nada y solo ensucia el Json. `isSold` la columna SE QUEDA — la 7.4
 * (borrarla) no se hace.
 *
 * Idempotente: sobreescribe la misma clave del mismo objeto, nunca duplica.
 */
async function main() {
  console.log('🔄 Backfill isSold → metadata.isSold...');

  const sold = await prisma.products.findMany({
    where: { isSold: true },
    select: { uid: true, metadata: true },
  });

  console.log(`  Productos vendidos (isSold=true): ${sold.length}`);

  let updated = 0;
  for (const product of sold) {
    const metadata = (product.metadata as Record<string, unknown> | null) ?? {};
    await prisma.products.update({
      where: { uid: product.uid },
      data: { metadata: { ...metadata, isSold: true } },
    });
    updated++;
  }

  console.log(`  ✅ metadata.isSold escrito en ${updated} producto(s).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
