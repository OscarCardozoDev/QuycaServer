import { PrismaClient, MediaKind } from '../src/generated/prisma/client';
import { FEATURE_LABELS } from '../src/modules/institutions/plan-features';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, 'development.env') });

export const USER_TYPE_IDS = {
  super_admin: '00000000-0000-4000-8000-000000000001',
  institution: '00000000-0000-4000-8000-000000000002',
  professor:   '00000000-0000-4000-8000-000000000003',
  user:        '00000000-0000-4000-8000-000000000004',
} as const;

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) as any });

async function main() {
  console.log('🌱 Seeding static data...');

  // 1. UserTypes
  for (const [name, uid] of Object.entries(USER_TYPE_IDS)) {
    await prisma.userTypes.upsert({
      where: { uid },
      update: { name },
      create: { uid, name },
    });
    console.log(`  ✅ UserType "${name}" — uid: ${uid}`);
  }

  // 2. Roles
  const roles = [
    { name: 'Estudiante',              slug: 'student' },
    { name: 'Autodidacta',             slug: 'self-taught' },
    { name: 'Docente institucional',   slug: 'institutional' },
    { name: 'Docente independiente',   slug: 'independent' },
    { name: 'Director',                slug: 'director' },
    { name: 'Subdirector',             slug: 'subdirector' },
    { name: 'Gerente de espacio',      slug: 'venue_manager' },
    // Equipo de Quyca: contextRole en quyca-platform.
    { name: 'Curador',                 slug: 'quyca_curator' },
    { name: 'Gestor cultural',         slug: 'quyca_manager' },
    { name: 'Superadministrador',      slug: 'quyca_admin' },
  ];

  for (const role of roles) {
    await prisma.roles.upsert({
      where: { slug: role.slug },
      update: { name: role.name },
      create: role,
    });
    console.log(`  ✅ Role "${role.slug}"`);
  }

  // 3. SubscriptionPlans
  //
  // Los tres planes tienen que diferenciarse de verdad. La guía es el límite
  // de usuarios/grupos que ya estaba en la base:
  //   - empirico     → artista suelto. Gratis, solo vitrina: ni crea ni gestiona.
  //   - independiente→ docente por su cuenta. 50 usuarios / 5 grupos, da clases
  //                    y arma eventos, PERO sin las funciones de gestión
  //                    institucional (certificados, estadísticas, solicitudes).
  //   - academia     → institución. Sin límites y con todo lo de gestión.
  //
  // ⚠️ Los strings de `features` son slugs de autorización, no texto de UI:
  // FeatureGuard los compara contra @RequireFeature(). Las etiquetas legibles
  // viven en src/modules/institutions/plan-features.ts y el chequeo de abajo
  // falla si acá se siembra un slug que ese catálogo no conoce.
  //
  // maxStorageMb — Fase 8, tarea 8.1. Ningún plan queda en `null` (sin
  // límite): a diferencia de maxGroups/maxUsers, el costo de una subida sin
  // tope es disco real en una VM de 29 GB compartida con la base de datos,
  // no una fila más. Los números son un punto de partida, no una promesa
  // comercial cerrada.
  const plans = [
    {
      name: 'Empírico',
      slug: 'empirico',
      features: ['profile', 'public_gallery', 'portfolio', 'events_view', 'venues'],
      maxUsers: null,
      maxGroups: null,
      maxStorageMb: 512,
      priceUsd: 0,
    },
    {
      name: 'Independiente',
      slug: 'independiente',
      features: [
        'profile', 'public_gallery', 'portfolio',
        'groups_join', 'groups_create', 'products_submit',
        'events_view', 'events_create', 'classes_attend', 'schedule_view',
        'lessons', 'library', 'venues',
      ],
      maxUsers: 50,
      maxGroups: 5,
      maxStorageMb: 2048,
      priceUsd: 19,
    },
    {
      name: 'Academia',
      slug: 'academia',
      features: [
        'profile', 'public_gallery', 'portfolio',
        'groups_join', 'groups_create', 'products_submit',
        'events_view', 'events_create', 'classes_attend',
        'schedule_view', 'certificates_receive', 'analytics', 'content_requests',
        'lessons', 'library', 'venues',
      ],
      maxUsers: null,
      maxGroups: null,
      maxStorageMb: 10240,
      priceUsd: 49,
    },
    {
      // Establecimiento cultural (InstitutionType.VENUE): solo presta su
      // espacio. Gratuito; el pago de las reservas va por fuera de Quyca
      // (plan 2026-12-01-espacios-culturales, filas 9 y 12).
      name: 'Espacio',
      slug: 'espacio',
      features: ['profile', 'public_gallery', 'events_view', 'events_create', 'venues'],
      maxUsers: null,
      maxGroups: null,
      maxStorageMb: 512,
      priceUsd: 0,
    },
  ];

  const unknownFeatures = plans
    .flatMap((plan) => plan.features)
    .filter((slug) => !(slug in FEATURE_LABELS));
  if (unknownFeatures.length) {
    throw new Error(
      `Features sin etiqueta en plan-features.ts: ${[...new Set(unknownFeatures)].join(', ')}`,
    );
  }

  // upsert, no "crear si no existe": el seed corre muchas veces sobre la misma
  // base y antes cambiar las features de un plan ya sembrado no tenía ningún
  // efecto. Se actualizan solo los campos de contenido — isActive y
  // stripePriceId quedan fuera del `update` para no pisar lo que se haya
  // configurado a mano (dar de baja un plan, atar un precio de Stripe).
  let empiricoUid = '';
  for (const plan of plans) {
    const saved = await prisma.subscriptionPlan.upsert({
      where: { slug: plan.slug },
      update: {
        name: plan.name,
        features: plan.features,
        maxUsers: plan.maxUsers,
        maxGroups: plan.maxGroups,
        maxStorageMb: plan.maxStorageMb,
        priceUsd: plan.priceUsd,
      },
      create: plan,
      select: { uid: true },
    });
    if (plan.slug === 'empirico') empiricoUid = saved.uid;
    console.log(`  ✅ Plan "${plan.slug}" upserted`);
  }

  // 4. GroupCategories
  //
  // mediaKinds/metadataSchema agregados el 2026-09-14 (plan
  // productos-por-categoria): declaran qué acepta cada categoría como dato,
  // no como un `if` de slug en el código. `literatura` no lleva
  // metadataSchema: tiene su propio módulo (Book/BookReview).
  const categories = [
    { name: 'Artes Plásticas', slug: 'artes', iconSlug: 'palette', mediaKinds: [MediaKind.IMAGE, MediaKind.VIDEO], metadataSchema: 'visual' },
    { name: 'Teatro', slug: 'teatro', iconSlug: 'theater', mediaKinds: [MediaKind.VIDEO, MediaKind.IMAGE], metadataSchema: 'escenico' },
    { name: 'Danzas', slug: 'danzas', iconSlug: 'dance', mediaKinds: [MediaKind.VIDEO, MediaKind.IMAGE], metadataSchema: 'escenico' },
    { name: 'Música', slug: 'musica', iconSlug: 'music-note', mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE, MediaKind.VIDEO], metadataSchema: 'sonoro' },
    { name: 'Canto', slug: 'canto', iconSlug: 'microphone', mediaKinds: [MediaKind.AUDIO, MediaKind.IMAGE, MediaKind.VIDEO], metadataSchema: 'sonoro' },
    // Agregadas el 2026-09-13. Aditivas: ninguna de las cinco de arriba se
    // renombró ni se fusionó, así que los grupos, lecciones, estilos y
    // solicitudes que ya cuelgan de ellas quedan intactos.
    //
    // `literatura` no es decorativa: es el slug que el sidebar compara para
    // mostrar la Biblioteca de reseñas (`MENU.biblioteca.categorySlug` en
    // QuycaClient/src/lib/menu.ts). Cambiarlo acá apaga esa entrada.
    { name: 'Literatura', slug: 'literatura', iconSlug: 'book-open', mediaKinds: [MediaKind.TEXT, MediaKind.IMAGE], metadataSchema: null },
    { name: 'Cine', slug: 'cine', iconSlug: 'film', mediaKinds: [MediaKind.VIDEO, MediaKind.IMAGE], metadataSchema: 'audiovisual' },
  ];

  // upsert, no "crear si no existe": las 7 categorías ya existen en toda base
  // sembrada antes de esta fecha, y un `create` condicionado a `!existing`
  // nunca les habría aplicado mediaKinds/metadataSchema.
  for (const cat of categories) {
    await prisma.groupCategory.upsert({
      where: { slug: cat.slug },
      update: { mediaKinds: cat.mediaKinds, metadataSchema: cat.metadataSchema },
      create: cat,
    });
    console.log(`  ✅ GroupCategory "${cat.slug}" upserted`);
  }

  // 5. Institution: quyca-platform
  if (!empiricoUid) {
    throw new Error('Empírico plan uid not found — run plans seed first');
  }

  const existing = await prisma.institution.findUnique({ where: { slug: 'quyca-platform' } });
  if (!existing) {
    await prisma.institution.create({
      data: {
        name: 'Quyca Platform',
        slug: 'quyca-platform',
        type: 'EDUCATIONAL',
        timezone: 'UTC', // plataforma: no dicta clases, la zona no se usa
        city: '',
        status: 'ACTIVE',
        reviewStatus: 'APPROVED',
        subscriptionPlanId: empiricoUid,
        // quyca-platform no es una institución cliente: su plan lo fija el
        // seed, no lo elige nadie. Sin este sello, `resolveOnboardingSteps`
        // ve `planChosenAt == null` y traba a cualquier director suyo en el paso
        // 'choose-plan'.
        planChosenAt: new Date(),
      },
    });
    console.log('  ✅ Institution "quyca-platform" created');
  } else if (existing.planChosenAt == null) {
    // Bases sembradas antes de que existiera el sello: se marca una sola vez.
    await prisma.institution.update({
      where: { uid: existing.uid },
      data: { planChosenAt: new Date() },
    });
    console.log('  ✅ Institution "quyca-platform" — planChosenAt sellado');
  } else {
    console.log('  ⏭  Institution "quyca-platform" already exists');
  }

  // 6. Grupos de plataforma: uno por GroupCategory, dentro de quyca-platform.
  // Son buckets de publicación para artistas independientes: sin profesor,
  // sin horarios y sin clases. Ver el spec de onboarding multi-institución.
  const platform = await prisma.institution.findUnique({
    where: { slug: 'quyca-platform' },
    select: { uid: true },
  });
  if (!platform) {
    throw new Error('Institution "quyca-platform" not found — no se puede sembrar sus grupos');
  }

  const allCategories = await prisma.groupCategory.findMany({
    select: { uid: true, name: true },
  });

  for (const cat of allCategories) {
    const existing = await prisma.groups.findFirst({
      where: { institutionId: platform.uid, name: cat.name },
      select: { uid: true },
    });
    if (!existing) {
      await prisma.groups.create({
        data: {
          name: cat.name,
          institutionId: platform.uid,
          categoryId: cat.uid,
          profesorId: null,
        },
      });
      console.log(`  ✅ Grupo de plataforma "${cat.name}" created`);
    } else {
      console.log(`  ⏭  Grupo de plataforma "${cat.name}" already exists`);
    }
  }

  // La cuenta admin de desarrollo vive en `env/seed.dev.ts`, no acá: este seed
  // se corre en producción y sembraba un superadministrador con contraseña
  // versionada en el repo.

  console.log('\n🎉 Seed complete.');
}

if (require.main === module) {
  main()
    .catch((e) => { console.error(e); process.exit(1); })
    .finally(() => prisma.$disconnect());
}
