/**
 * Seed SOLO de desarrollo y pruebas: la cuenta admin@gmail.com, tipo
 * `super_admin` y `quyca_admin` de quyca-platform, más curador@gmail.com
 * (`quyca_curator`) y gestor@gmail.com (`quyca_manager`), todas con la misma
 * contraseña de prueba cuyo hash está en el repo. Vivía en seed.static.ts, que se corre en producción
 * (AB#549). Se niega a correr fuera de `development` o `test`.
 *
 * `Credentials` y `Users` son tablas separadas que comparten el MISMO uid: el
 * de `Credentials` manda, y la fila de `Users` se crea con ese uid a mano. El
 * hash va literal para que el seed no dependa de bcrypt y sea determinista.
 *
 * Correr después de seed.static.ts: `NODE_ENV=development bun run prisma:seed:dev`.
 */
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as path from 'path';
import * as dotenv from 'dotenv';

// Antes de `dotenv`: `development.env` define NODE_ENV=development, y cargarlo
// primero haría pasar la guarda en cualquier máquina que tenga ese archivo.
// Por eso tampoco se importa seed.static.ts, que lo carga al importarse.
const ENTORNOS = ['development', 'test'];
const entorno = process.env.NODE_ENV ?? '';

/** Mismo uid fijo que el tipo super_admin de seed.static.ts. */
const SUPER_ADMIN_TYPE_ID = '00000000-0000-4000-8000-000000000001';

async function main(prisma: PrismaClient) {
  const platform = await prisma.institution.findUnique({
    where: { slug: 'quyca-platform' },
    select: { uid: true },
  });
  if (!platform) throw new Error('Falta quyca-platform: correr antes prisma:seed:static');

  // Las instituciones anteriores a E3 quedan con ciudad vacía; en desarrollo, Tunja.
  await prisma.institution.updateMany({ where: { city: '' }, data: { city: 'Tunja' } });

  const ADMIN_MAIL = 'admin@gmail.com';
  const ADMIN_PASSWORD_HASH =
    '$2a$12$ez0MVVzCF8lbiQm/n6OQTOyAKrQs2uiqlOgbPinfR9xBwKymr85Ta';

  const adminCredential = await prisma.credentials.upsert({
    where: { mail: ADMIN_MAIL },
    // `isEmailVerified: true` no es cosmético: el login resuelve los pasos de
    // onboarding con ese flag, y sin él la cuenta queda trabada pidiendo el
    // código de verificación que en desarrollo no llega.
    update: { password: ADMIN_PASSWORD_HASH, isEmailVerified: true },
    create: {
      mail: ADMIN_MAIL,
      password: ADMIN_PASSWORD_HASH,
      isEmailVerified: true,
    },
    select: { uid: true },
  });

  await prisma.users.upsert({
    where: { uid: adminCredential.uid },
    update: { userTypeId: SUPER_ADMIN_TYPE_ID, isActive: true },
    create: {
      uid: adminCredential.uid,
      name: 'Admin',
      lastName: 'Quyca',
      username: 'admin',
      gender: 'M',
      telNumber: '3000000000',
      userTypeId: SUPER_ADMIN_TYPE_ID,
    },
  });
  console.log(`  ✅ Usuario admin "${ADMIN_MAIL}" — uid: ${adminCredential.uid}`);

  // Membresía en quyca-platform.
  //
  // `UserTypes.super_admin` es identidad global y alcanza para los endpoints
  // marcados con @AllowCrossTenant(), pero NO para el resto: `TenantGuard`
  // resuelve el slug del header y exige membresía activa, así que sin esta fila
  // el admin recibe 403 en todo el dashboard. `contextRole` es lo que autoriza
  // (nunca el userType), y va en minúscula: es el slug de `Roles`.
  await prisma.userInstitution.upsert({
    where: {
      userId_institutionId: {
        userId: adminCredential.uid,
        institutionId: platform.uid,
      },
    },
    update: { contextRole: 'quyca_admin', isActive: true },
    create: {
      userId: adminCredential.uid,
      institutionId: platform.uid,
      contextRole: 'quyca_admin',
      isActive: true,
    },
  });
  console.log('  ✅ Admin con membresía "quyca_admin" en quyca-platform');

  // El resto del equipo de Quyca, para probar sus inicios y sus permisos sin
  // pasar por el registro: en desarrollo el código de verificación no llega.
  // Misma contraseña de prueba que el admin.
  for (const member of TEAM_MEMBERS) {
    await seedTeamMember(prisma, platform.uid, ADMIN_PASSWORD_HASH, member);
  }
}

/** Mismo uid fijo que el tipo `user` de seed.static.ts. */
const USER_TYPE_ID = '00000000-0000-4000-8000-000000000004';

interface TeamMember {
  mail: string;
  name: string;
  lastName: string;
  username: string;
  /** Slug de `Roles` en minúscula: es el `contextRole` de quyca-platform. */
  contextRole: 'quyca_curator' | 'quyca_manager';
}

const TEAM_MEMBERS: TeamMember[] = [
  { mail: 'curador@gmail.com', name: 'Curador', lastName: 'Quyca', username: 'curador', contextRole: 'quyca_curator' },
  { mail: 'gestor@gmail.com', name: 'Gestor', lastName: 'Quyca', username: 'gestor', contextRole: 'quyca_manager' },
];

async function seedTeamMember(
  prisma: PrismaClient,
  platformUid: string,
  passwordHash: string,
  member: TeamMember,
) {
  const credential = await prisma.credentials.upsert({
    where: { mail: member.mail },
    update: { password: passwordHash, isEmailVerified: true },
    create: { mail: member.mail, password: passwordHash, isEmailVerified: true },
    select: { uid: true },
  });

  await prisma.users.upsert({
    where: { uid: credential.uid },
    update: { isActive: true },
    create: {
      uid: credential.uid,
      name: member.name,
      lastName: member.lastName,
      username: member.username,
      userTypeId: USER_TYPE_ID,
    },
  });

  await prisma.userInstitution.upsert({
    where: { userId_institutionId: { userId: credential.uid, institutionId: platformUid } },
    update: { contextRole: member.contextRole, isActive: true },
    create: {
      userId: credential.uid,
      institutionId: platformUid,
      contextRole: member.contextRole,
      isActive: true,
    },
  });
  console.log(`  ✅ "${member.mail}" con membresía "${member.contextRole}" en quyca-platform`);
}

if (require.main === module) {
  if (!ENTORNOS.includes(entorno)) {
    console.error(
      `seed.dev.ts se niega a correr con NODE_ENV="${entorno}": ` +
        'siembra una cuenta con contraseña conocida. Solo development o test.',
    );
    process.exit(1);
  }
  dotenv.config({ path: path.join(__dirname, 'development.env') });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) as any });
  main(prisma)
    .catch((e) => { console.error(e); process.exit(1); })
    .finally(() => prisma.$disconnect());
}
