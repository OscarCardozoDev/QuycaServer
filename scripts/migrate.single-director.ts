/**
 * Deja un solo `director` por institución: la membresía activa con `joinedAt`
 * más antiguo, que es quien la registró. Las demás membresías `director`,
 * activas o no, pasan a `subdirector`. Plan:
 * documentacion/Raw/Planes/2026-12-16-trazabilidad-de-cambios.md § 5.5.
 *
 *   NODE_ENV=<entorno> bun run prisma:migrate:data:single-director
 *
 * Corre en una transacción y falla, sin cambiar nada, si una institución con
 * algún director termina sin un director activo. Repetirlo no cambia nada.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createPrismaClient } from 'src/prisma/prisma.service';
import { DIRECTOR_ROLE, SUBDIRECTOR_ROLE } from 'src/permissions/permissions';

const envFile = path.join(__dirname, '..', 'env', `${process.env.NODE_ENV ?? 'development'}.env`);
if (fs.existsSync(envFile)) dotenv.config({ path: envFile });

async function main() {
  const prisma = createPrismaClient({ get: (k: string) => process.env[k] } as never);
  try {
    const demoted = await prisma.$transaction(async (tx) => {
      const rows = await tx.userInstitution.findMany({
        where: { contextRole: DIRECTOR_ROLE },
        select: { uid: true, institutionId: true, isActive: true },
        orderBy: [{ joinedAt: 'asc' }, { uid: 'asc' }],
      });
      const keep = new Map<string, string>();
      for (const r of rows) if (r.isActive && !keep.has(r.institutionId)) keep.set(r.institutionId, r.uid);

      const orphans = [...new Set(rows.map((r) => r.institutionId))].filter((id) => !keep.has(id));
      if (orphans.length) throw new Error(`Instituciones sin director activo: ${orphans.join(', ')}`);

      const toDemote = rows.filter((r) => keep.get(r.institutionId) !== r.uid).map((r) => r.uid);
      await tx.userInstitution.updateMany({
        where: { uid: { in: toDemote } },
        data: { contextRole: SUBDIRECTOR_ROLE },
      });
      return { institutions: keep.size, demoted: toDemote.length };
    });
    console.log(`✅ ${demoted.institutions} instituciones con un director; ${demoted.demoted} membresías pasan a subdirector`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: Error) => {
  console.error(`❌ ${e.message}`);
  process.exit(1);
});
