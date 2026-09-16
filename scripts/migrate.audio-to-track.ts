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
 * Fase 7, tarea 7.2 — backfill `Products.audioUrl` → `Track` (guarda G6).
 * obsidian/Raw/Planes/2026-09-14-productos-por-categoria.md
 *
 * Por cada `Products` con `audioUrl != null`: crea UNA `Track` con
 * `trackNo = 1`, `title = product.name`, y pone `releaseType = SINGLE` en el
 * producto (un lanzamiento con una sola pista es un sencillo). `audioUrl`
 * e `isSold` se QUEDAN — la 7.4 (borrarlas) no se hace hasta que el
 * frontend lea `tracks`.
 *
 * Corre FUERA del ciclo de request, con un PrismaClient crudo (sin
 * `applyTenantScope`): sin tenant resuelto, la extensión no filtra nada acá
 * — el caso "seeds y scripts" que CLAUDE.md marca como no cubierto. Por eso
 * `institutionId` se copia del producto, fila por fila, explícito.
 *
 * Idempotente: si el producto ya tiene una pista, se salta — correrlo dos
 * veces no duplica.
 */
async function main() {
  console.log('🔄 Backfill audioUrl → Track...');

  const products = await prisma.products.findMany({
    where: { audioUrl: { not: null } },
    select: {
      uid: true,
      name: true,
      audioUrl: true,
      institutionId: true,
    },
  });

  console.log(`  Productos con audioUrl: ${products.length}`);

  let created = 0;
  let skipped = 0;

  for (const product of products) {
    const existing = await prisma.track.count({
      where: { productId: product.uid },
    });
    if (existing > 0) {
      skipped++;
      continue;
    }

    await prisma.$transaction([
      prisma.track.create({
        data: {
          title: product.name,
          trackNo: 1,
          audioUrl: product.audioUrl as string,
          productId: product.uid,
          institutionId: product.institutionId,
        },
      }),
      prisma.products.update({
        where: { uid: product.uid },
        data: { releaseType: 'SINGLE' },
      }),
    ]);
    created++;
  }

  console.log(
    `  ✅ Tracks creados: ${created}. Saltados (ya tenían pista): ${skipped}.`,
  );

  const totalTracks = await prisma.track.count();
  console.log(`  Total de Track en la base ahora: ${totalTracks}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
