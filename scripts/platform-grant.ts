/**
 * Da un rol del equipo de Quyca a una cuenta existente (AB#62). Es el arranque:
 * el primer `quyca_admin` no tiene a nadie que se lo asigne desde la pantalla.
 *
 *   bun run platform:grant -- <correo> <quyca_admin|quyca_manager|quyca_curator>
 *
 * Falla si la cuenta no existe, no verificó el correo o no tiene perfil. No crea
 * credenciales. Mismo camino que `POST /platform/team`.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { createPrismaClient } from 'src/prisma/prisma.service';
import { PlatformService } from 'src/modules/platform/Platform.service';
import { PLATFORM_ROLES, type PlatformRole } from 'src/permissions/permissions';

const envFile = path.join(
  __dirname,
  '..',
  'env',
  `${process.env.NODE_ENV ?? 'development'}.env`,
);
if (fs.existsSync(envFile)) dotenv.config({ path: envFile });

async function main() {
  const [mail, role] = process.argv.slice(2);
  if (!mail || !PLATFORM_ROLES.includes(role as PlatformRole)) {
    throw new Error(
      `Uso: platform:grant -- <correo> <${PLATFORM_ROLES.join('|')}>`,
    );
  }
  const prisma = createPrismaClient({
    get: (k: string) => process.env[k],
  } as never);
  try {
    const m = await new PlatformService(prisma).grant(
      mail,
      role as PlatformRole,
    );
    console.log(
      `✅ ${m.user.name} ${m.user.lastName} (@${m.user.username}) es ${m.contextRole} en quyca-platform`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: Error) => {
  console.error(`❌ ${e.message}`);
  process.exit(1);
});
