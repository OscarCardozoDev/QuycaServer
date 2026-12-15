/**
 * Datos de prueba de Inicio y navegación (INI), solo para el stack de test.
 * Siembra lo que describe documentacion/03-Modulos/INI/pruebas.md § Datos de prueba:
 * dos instituciones, cinco cuentas, tres grupos, obras, clases de hoy y un evento.
 *
 * Idempotente: cada corrida deja el dataset en su estado de partida (reinicia
 * estados, fechas y clases de hoy). Se niega a correr si el entorno no es el de
 * test: exige NODE_ENV=test, la base `quyca_test` y la API en el puerto 3001.
 *
 * Desde la raíz del repo, con `docker-compose.test.yml` arriba, migrado y sembrado
 * (`prisma:seed:static` y, con NODE_ENV=test, `prisma:seed:dev`):
 *   cd QuycaServer && NODE_ENV=test bun run scripts/ini-test-data.ts
 *
 * Las instituciones y las cuentas se crean por la API (POST /institutions y
 * POST /auth/register); lo demás, directo en la base, porque no hay otro modo de
 * fijar `submittedAt` de hace tres días ni una clase en curso.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deflateSync } from 'zlib';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

const API = process.env.INI_API_URL ?? 'http://localhost:3001';
const DB_URL =
  process.env.INI_DB_URL ?? 'postgresql://prisma_test:test_password_123@localhost:5433/quyca_test';
const CONTAINER = 'backend_test';
const PASSWORD = 'Clave-Prueba-1';
const TZ = 'America/Bogota';

// ID_PROFESSOR e ID_USER de env/development.env: UserTypes de identidad global.
const TYPE_PROFESSOR = '00000000-0000-4000-8000-000000000003';
const TYPE_USER = '00000000-0000-4000-8000-000000000004';

function assertTestEnv() {
  const db = new URL(DB_URL);
  const api = new URL(API);
  const problems: string[] = [];
  if (process.env.NODE_ENV !== 'test') problems.push(`NODE_ENV="${process.env.NODE_ENV ?? ''}" (debe ser test)`);
  if (db.pathname !== '/quyca_test') problems.push(`base "${db.pathname.slice(1)}" (debe ser quyca_test)`);
  if (db.port !== '5433') problems.push(`puerto de base ${db.port} (debe ser 5433)`);
  if (api.port !== '3001') problems.push(`puerto de API ${api.port} (debe ser 3001)`);
  if (problems.length) {
    console.error(`ini-test-data se niega a correr: ${problems.join('; ')}.`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- datos

interface Person { mail: string; name: string; lastName: string; username: string }
const P = {
  director: { mail: 'delivered+ini-director@resend.dev', name: 'Diana', lastName: 'Rojas', username: 'ini-director' },
  directorB: { mail: 'delivered+ini-director-b@resend.dev', name: 'Daniel', lastName: 'Ramos', username: 'ini-director-b' },
  docente: { mail: 'delivered+ini-docente@resend.dev', name: 'Dora', lastName: 'Salazar', username: 'ini-docente' },
  docenteB: { mail: 'delivered+ini-docente-b@resend.dev', name: 'Dario', lastName: 'Bernal', username: 'ini-docente-b' },
  estudiante: { mail: 'delivered+ini-estudiante@resend.dev', name: 'Elena', lastName: 'Torres', username: 'ini-estudiante' },
  solo: { mail: 'delivered+ini-solo@resend.dev', name: 'Sofia', lastName: 'Luna', username: 'ini-solo' },
} satisfies Record<string, Person>;

const DAY = 24 * 3600 * 1000;

// ---------------------------------------------------------------- helpers

async function api(pathname: string, body: unknown) {
  const res = await fetch(`${API}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${pathname} -> ${res.status} ${await res.text()}`);
}

/** Hora y fecha locales de la institución (`HH:mm` y año/mes/día). */
function localNow(d = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  return { y: +parts.year, m: +parts.month, d: +parts.day, minutes: +parts.hour * 60 + +parts.minute };
}
const hhmm = (min: number) => {
  const c = Math.max(0, Math.min(23 * 60 + 59, min));
  return `${String(Math.floor(c / 60)).padStart(2, '0')}:${String(c % 60).padStart(2, '0')}`;
};

/** PNG sólido con degradado vertical, sin dependencias (zlib + CRC a mano). */
function png(r: number, g: number, b: number, w = 480, h = 360): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const f = 0.55 + 0.45 * (y / h);
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      raw[o + 1 + x * 3] = Math.round(r * f);
      raw[o + 2 + x * 3] = Math.round(g * f);
      raw[o + 3 + x * 3] = Math.round(b * f);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- main

async function main(prisma: PrismaClient) {
  const plan = await prisma.subscriptionPlan.findFirst({ select: { uid: true } });
  if (!plan) throw new Error('Faltan los catálogos: correr prisma:seed:static');

  // 1. Instituciones y directores, por la API.
  for (const [slug, director] of [['ini-prueba', P.director], ['ini-prueba-b', P.directorB]] as const) {
    if (await prisma.institution.findUnique({ where: { slug } })) continue;
    await api('/institutions', {
      name: slug, slug, type: 'EDUCATIONAL', timezone: TZ,
      representativeName: director.name, representativeLastName: director.lastName,
      email: director.mail, password: PASSWORD,
    });
    console.log(`  institución ${slug} creada`);
  }
  const inst = await prisma.institution.findUniqueOrThrow({ where: { slug: 'ini-prueba' } });
  const instB = await prisma.institution.findUniqueOrThrow({ where: { slug: 'ini-prueba-b' } });
  // El director no pasa por el onboarding de plan: se marca decidido.
  await prisma.institution.updateMany({ where: { uid: { in: [inst.uid, instB.uid] } }, data: { planChosenAt: new Date() } });

  // 2. Cuentas por la API; verificación y perfil directo en la base.
  const uid: Record<string, string> = {};
  for (const [key, p] of Object.entries(P) as [keyof typeof P, Person][]) {
    let cred = await prisma.credentials.findUnique({ where: { mail: p.mail }, select: { uid: true } });
    if (!cred) {
      await api('/auth/register', { mail: p.mail, password: PASSWORD });
      cred = await prisma.credentials.findUniqueOrThrow({ where: { mail: p.mail }, select: { uid: true } });
      console.log(`  cuenta ${p.mail} registrada`);
    }
    uid[key] = cred.uid;
    await prisma.credentials.update({ where: { uid: cred.uid }, data: { isEmailVerified: true } });
    const profile = {
      name: p.name, lastName: p.lastName, username: p.username, gender: 'F', telNumber: '3000000000',
      userTypeId: key.startsWith('docente') ? TYPE_PROFESSOR : TYPE_USER,
    };
    await prisma.users.upsert({ where: { uid: cred.uid }, update: profile, create: { uid: cred.uid, ...profile } });
  }
  // Los directores nacen con userType institution: solo se completa el perfil.
  for (const k of ['director', 'directorB'] as const) {
    await prisma.users.update({ where: { uid: uid[k] }, data: { gender: 'F', telNumber: '3000000000' } });
  }

  // 3. Membresías.
  const members: [string, string, string][] = [
    [uid.docente, inst.uid, 'institutional'],
    [uid.docenteB, instB.uid, 'institutional'],
    [uid.estudiante, inst.uid, 'student'],
    [uid.estudiante, instB.uid, 'student'],
    [uid.solo, inst.uid, 'student'],
  ];
  for (const [userId, institutionId, contextRole] of members) {
    await prisma.userInstitution.upsert({
      where: { userId_institutionId: { userId, institutionId } },
      update: { contextRole, isActive: true, leftAt: null },
      create: { userId, institutionId, contextRole },
    });
  }

  // 4. Grupos.
  const cat = async (slug: string) => (await prisma.groupCategory.findUniqueOrThrow({ where: { slug } })).uid;
  const [catArtes, catMusica] = [await cat('artes'), await cat('musica')];
  const group = async (name: string, institutionId: string, categoryId: string, profesorId: string, students: string[]) => {
    let g = await prisma.groups.findFirst({ where: { name, institutionId }, select: { uid: true } });
    g ??= await prisma.groups.create({ data: { name, institutionId, categoryId, profesorId }, select: { uid: true } });
    for (const userId of [profesorId, ...students]) {
      await prisma.usersGroups.upsert({
        where: { userId_groupId: { userId, groupId: g.uid } }, update: {}, create: { userId, groupId: g.uid },
      });
    }
    return g.uid;
  };
  const gArtes = await group('INI Artes', inst.uid, catArtes, uid.docente, [uid.estudiante]);
  const gMusica = await group('INI Música', inst.uid, catMusica, uid.docente, [uid.solo]);
  const gArtesB = await group('INI-B Artes', instB.uid, catArtes, uid.docenteB, [uid.estudiante]);

  // Todos los no directores pertenecen a un grupo de quyca-platform: sin él el
  // onboarding los manda a elegir disciplina (`choose-platform-group`).
  const platform = await prisma.institution.findUniqueOrThrow({ where: { slug: 'quyca-platform' } });
  const platformGroup = await prisma.groups.findFirstOrThrow({ where: { institutionId: platform.uid }, select: { uid: true } });
  for (const k of ['docente', 'docenteB', 'estudiante', 'solo'] as const) {
    await prisma.usersGroups.upsert({
      where: { userId_groupId: { userId: uid[k], groupId: platformGroup.uid } },
      update: {}, create: { userId: uid[k], groupId: platformGroup.uid },
    });
  }

  // 5. Obras. Una foto distinta por obra, copiada al contenedor de test.
  const now = Date.now();
  const imgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ini-img-'));
  const works: {
    name: string; institutionId: string; groupId: string; author: string;
    status: 'PENDING' | 'APPROVED'; submittedAt: Date | null; rgb: [number, number, number];
  }[] = [
    { name: 'Paisaje al óleo', institutionId: inst.uid, groupId: gArtes, author: uid.estudiante, status: 'PENDING', submittedAt: new Date(now - 3 * DAY), rgb: [201, 120, 60] },
    { name: 'Retrato en carboncillo', institutionId: inst.uid, groupId: gArtes, author: uid.estudiante, status: 'PENDING', submittedAt: new Date(now - 1 * DAY), rgb: [90, 110, 150] },
    { name: 'Acuarela del río', institutionId: inst.uid, groupId: gArtes, author: uid.estudiante, status: 'PENDING', submittedAt: new Date(now - 2 * 3600 * 1000), rgb: [70, 150, 140] },
    { name: 'Bodegón de frutas', institutionId: inst.uid, groupId: gArtes, author: uid.estudiante, status: 'APPROVED', submittedAt: null, rgb: [190, 150, 40] },
    { name: 'Autorretrato', institutionId: inst.uid, groupId: gArtes, author: uid.estudiante, status: 'APPROVED', submittedAt: null, rgb: [140, 80, 110] },
    { name: 'Partitura en rojo', institutionId: inst.uid, groupId: gMusica, author: uid.solo, status: 'PENDING', submittedAt: new Date(now - 6 * 3600 * 1000), rgb: [170, 60, 60] },
    { name: 'Mural de la plaza', institutionId: instB.uid, groupId: gArtesB, author: uid.estudiante, status: 'PENDING', submittedAt: new Date(now - 4 * 3600 * 1000), rgb: [80, 120, 70] },
  ];
  execFileSync('docker', ['exec', CONTAINER, 'mkdir', '-p', '/app/public/images/products']);
  for (const [i, w] of works.entries()) {
    const data = {
      status: w.status, submittedAt: w.submittedAt, hiddenAt: null, hiddenBy: null, feedback: null, isActive: true,
      description: `Obra de prueba de ${w.name}.`, madeAt: new Date(now - 30 * DAY),
    };
    let p = await prisma.products.findFirst({ where: { name: w.name, institutionId: w.institutionId }, select: { uid: true } });
    if (p) await prisma.products.update({ where: { uid: p.uid }, data });
    else p = await prisma.products.create({ data: { name: w.name, institutionId: w.institutionId, groupId: w.groupId, ...data }, select: { uid: true } });
    await prisma.userProduct.upsert({
      where: { userId_productId: { userId: w.author, productId: p.uid } },
      update: { isAuthor: true }, create: { userId: w.author, productId: p.uid, isAuthor: true },
    });
    if (!(await prisma.productPhoto.findFirst({ where: { productId: p.uid } }))) {
      const file = `ini-obra-${i + 1}.png`;
      fs.writeFileSync(path.join(imgDir, file), png(...w.rgb));
      execFileSync('docker', ['cp', path.join(imgDir, file), `${CONTAINER}:/app/public/images/products/${file}`]);
      const photo = await prisma.photos.create({ data: { name: file, url: `/images/products/${file}` }, select: { uid: true } });
      await prisma.productPhoto.create({ data: { productId: p.uid, photoId: photo.uid, isMain: true } });
    }
  }
  fs.rmSync(imgDir, { recursive: true, force: true });

  // 6. Clases: se rehacen en cada corrida porque "hoy" cambia.
  await prisma.attendance.deleteMany({ where: { class: { groupId: { in: [gArtes, gMusica] } } } });
  await prisma.classes.deleteMany({ where: { groupId: { in: [gArtes, gMusica] }, scheduleId: null } });
  const t = localNow();
  const today = new Date(Date.UTC(t.y, t.m - 1, t.d));
  const tomorrow = new Date(today.getTime() + DAY);
  // ponytail: cerca de la medianoche local la clase terminada se recorta a 00:00; correr de día.
  const classes = [
    { groupId: gArtes, date: today, startTime: hhmm(t.minutes - 45), endTime: hhmm(t.minutes + 60), topic: 'Perspectiva (en curso)' },
    { groupId: gArtes, date: today, startTime: hhmm(t.minutes - 180), endTime: hhmm(t.minutes - 90), topic: 'Color (terminada)' },
    { groupId: gArtes, date: tomorrow, startTime: '10:00', endTime: '12:00', topic: 'Sombras (mañana)' },
    { groupId: gMusica, date: tomorrow, startTime: '14:00', endTime: '15:30', topic: 'Ritmo (mañana)' },
  ];
  await prisma.classes.createMany({ data: classes.map((c) => ({ ...c, institutionId: inst.uid })) });

  // 7. Evento pendiente con invitación sin responder para INI Música.
  let ev = await prisma.events.findFirst({ where: { name: 'INI Muestra', institutionId: inst.uid }, select: { uid: true } });
  const evData = {
    status: 'PENDING' as const, feedback: null, isActive: true, createdById: uid.docente,
    description: 'Muestra de fin de ciclo de los grupos de la institución.',
    startDate: new Date(now + 7 * DAY), endDate: new Date(now + 7 * DAY + 3 * 3600 * 1000),
  };
  if (ev) await prisma.events.update({ where: { uid: ev.uid }, data: evData });
  else ev = await prisma.events.create({ data: { name: 'INI Muestra', institutionId: inst.uid, ...evData }, select: { uid: true } });
  await prisma.eventInvitation.upsert({
    where: { eventId_groupId: { eventId: ev.uid, groupId: gMusica } },
    update: { status: 'PENDING', respondedAt: null, sentAt: new Date() },
    create: { eventId: ev.uid, groupId: gMusica, institutionId: inst.uid },
  });

  console.log('ini-test-data: listo');
}

assertTestEnv();
const pool = new Pool({ connectionString: DB_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) as never });
main(prisma)
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
