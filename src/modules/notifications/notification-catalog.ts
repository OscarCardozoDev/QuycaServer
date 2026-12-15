import type { PrismaService } from 'src/prisma/prisma.service';
import type { DomainEventMap, DomainEventName } from 'src/events/domain-events';
import { dateKey, utcToWallTime } from 'src/utils/institutionTime';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import type { NotificationRecipients } from './notification-recipients';

/**
 * Catálogo de notificaciones: qué tipos existen, a quién llegan, qué guardan
 * en `data` y cuándo salen por correo. Contrato con el frontend: cada tipo
 * tiene su texto en `QuycaClient/src/lib/notifications/catalog.ts`.
 * Casos y prioridades: documentacion/Raw/Planes/2026-11-13-notificaciones.md § 4.
 */

export const NOTIFICATION_CATEGORIES = [
  'obras',
  'eventos',
  'clases',
  'grupos',
  'lecciones',
  'cuenta',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Categorías cuyo correo no se puede apagar: de ellas depende el acceso. */
export const LOCKED_CATEGORIES: readonly NotificationCategory[] = ['cuenta'];

/**
 * `always`: correo al crearla. `if-unread`: a los N minutos, y se omite si
 * ya se leyó en la app. `never`: solo en la app.
 */
export type EmailPolicy = 'always' | 'if-unread' | 'never';

/** Un grupo de destinatarios que recibe la misma `data`. */
export interface Delivery {
  userIds: string[];
  data: Record<string, string | number | boolean | null>;
  entityId?: string | null;
}

export interface BuildContext {
  prisma: PrismaService;
  r: NotificationRecipients;
  institutionId: string | null;
}

interface CatalogEntry<P> {
  category: NotificationCategory;
  /** Una función cuando la política depende de la entrega (p. ej. el docente nuevo). */
  email: EmailPolicy | ((data: Delivery['data']) => EmailPolicy);
  entityType: 'product' | 'event' | 'class' | 'group' | 'institution' | 'lesson' | 'venue_booking';
  /**
   * `account`: el destinatario puede no ser miembro activo de la institución
   * del aviso (el invitado, el desactivado, el equipo de Quyca). Solo se exige
   * la cuenta activa.
   */
  audience?: 'account';
  /** Resuelve destinatarios y arma la foto del momento. */
  build(payload: P, ctx: BuildContext): Promise<Delivery[]>;
  /** Asunto y frase del correo. Sin esto, sale el correo genérico. */
  mail?(data: Delivery['data']): { subject: string; line: string };
}

type Catalog = { [K in DomainEventName]: CatalogEntry<DomainEventMap[K]> };

async function personName(prisma: PrismaService, uid: string) {
  const u = await prisma.users.findUnique({
    where: { uid },
    select: { name: true, lastName: true },
  });
  return u ? `${u.name} ${u.lastName}`.trim() : null;
}

/** Obras con sus autores. `Products` es scoped: solo las del tenant. */
async function productsWithAuthors(prisma: PrismaService, productIds: string[]) {
  return prisma.products.findMany({
    where: { uid: { in: productIds } },
    select: { uid: true, name: true, authors: { select: { userId: true } } },
  });
}

/** Una notificación por autor, con cuántas obras suyas entraron. */
async function perAuthor(
  ctx: BuildContext,
  productIds: string[],
  extra: Delivery['data'] = {},
): Promise<Delivery[]> {
  const products = await productsWithAuthors(ctx.prisma, productIds);
  const byAuthor = new Map<string, { uid: string; name: string }[]>();
  for (const p of products) {
    for (const a of p.authors) {
      byAuthor.set(a.userId, [...(byAuthor.get(a.userId) ?? []), p]);
    }
  }
  return [...byAuthor].map(([userId, mine]) => ({
    userIds: [userId],
    entityId: mine.length === 1 ? mine[0].uid : null,
    data: { productName: mine[0].name, count: mine.length, ...extra },
  }));
}

/**
 * El evento puede ser de otra institución que la del aviso (una invitación entre
 * instituciones: el docente invitado y el organizador viven en tenants distintos).
 * Se lee sin filtro de tenant, por uid, solo para armar el aviso: el emisor es el
 * servidor, nunca una petición del cliente.
 */
async function eventSnapshot(prisma: PrismaService, eventId: string) {
  return runWithoutTenant(() =>
    prisma.events.findUnique({
      where: { uid: eventId },
      select: { uid: true, name: true, createdById: true, institution: { select: { name: true } } },
    }),
  );
}

async function groupName(prisma: PrismaService, groupId: string) {
  const g = await prisma.groups.findUnique({
    where: { uid: groupId },
    select: { name: true },
  });
  return g?.name ?? null;
}

/** Clase con su grupo y los estudiantes que la reciben. */
async function classDelivery(
  ctx: BuildContext,
  classId: string,
  extra: Delivery['data'] = {},
): Promise<Delivery[]> {
  const cls = await ctx.prisma.classes.findUnique({
    where: { uid: classId },
    select: {
      uid: true,
      groupId: true,
      date: true,
      startTime: true,
      endTime: true,
      topic: true,
      rescheduledFrom: true,
      group: { select: { name: true } },
    },
  });
  if (!cls) return [];
  return [
    {
      userIds: await ctx.r.groupStudents([cls.groupId]),
      entityId: cls.uid,
      data: {
        groupName: cls.group.name,
        date: dateKey(cls.date),
        startTime: cls.startTime,
        endTime: cls.endTime,
        topic: cls.topic,
        fromDate: cls.rescheduledFrom ? dateKey(cls.rescheduledFrom) : null,
        ...extra,
      },
    },
  ];
}

/** Una entrega por obra a sus autores (moderación). */
async function productAuthors(ctx: BuildContext, productId: string): Promise<Delivery[]> {
  const [p] = await productsWithAuthors(ctx.prisma, [productId]);
  return p
    ? [{ userIds: p.authors.map((a) => a.userId), entityId: p.uid, data: { productName: p.name } }]
    : [];
}

async function institutionName(prisma: PrismaService, uid: string | null) {
  if (!uid) return null;
  const i = await prisma.institution.findUnique({ where: { uid }, select: { name: true } });
  return i?.name ?? null;
}

async function lessonSnapshot(prisma: PrismaService, lessonId: string) {
  return prisma.lessons.findUnique({
    where: { uid: lessonId },
    select: { uid: true, title: true, authorId: true },
  });
}

/**
 * La solicitud y su espacio, sin filtro de tenant: quien la pidió y quien gestiona
 * el espacio viven en tenants distintos. Solo para armar el aviso (lo emite el servidor).
 */
async function bookingSnapshot(prisma: PrismaService, bookingId: string) {
  const b = await runWithoutTenant(() =>
    prisma.venueBooking.findUnique({
      where: { uid: bookingId },
      select: {
        uid: true,
        requesterId: true,
        title: true,
        startsAt: true,
        responseNote: true,
        cancelReason: true,
        isLate: true,
        venue: {
          select: { name: true, institutionId: true, institution: { select: { timezone: true } } },
        },
      },
    }),
  );
  if (!b) return null;
  return {
    uid: b.uid,
    requesterId: b.requesterId,
    institutionId: b.venue.institutionId,
    data: {
      venueName: b.venue.name,
      title: b.title,
      startsAt: utcToWallTime(b.startsAt, b.venue.institution.timezone),
      note: b.responseNote ?? b.cancelReason,
      isLate: b.isLate,
    },
  };
}

const when = (d: Delivery['data']) => `${String(d.date)} a las ${String(d.startTime)}`;

export const CATALOG: Catalog = {
  // ─── Obras ────────────────────────────────────────────────────────────────
  'product.submitted': {
    category: 'obras',
    email: 'never',
    entityType: 'product',
    async build({ productId, actorId }, ctx) {
      const p = await ctx.prisma.products.findUnique({
        where: { uid: productId },
        select: { uid: true, name: true, groupId: true, group: { select: { name: true } } },
      });
      if (!p) return [];
      // El docente del grupo; sin docente (grupos de la plataforma), el Curador.
      let userIds = await ctx.r.groupTeacher(p.groupId);
      if (!userIds.length && ctx.institutionId) {
        userIds = await ctx.r.usersWithPermission(ctx.institutionId, 'products.review.all');
      }
      return [
        {
          userIds,
          entityId: p.uid,
          data: {
            productName: p.name,
            groupName: p.group.name,
            authorName: await personName(ctx.prisma, actorId),
          },
        },
      ];
    },
  },
  'product.approved': {
    category: 'obras',
    email: 'never',
    entityType: 'product',
    build: ({ productIds }, ctx) => perAuthor(ctx, productIds),
  },
  'product.rejected': {
    category: 'obras',
    email: 'if-unread',
    entityType: 'product',
    build: ({ productIds, feedback }, ctx) =>
      perAuthor(ctx, productIds, { feedback: feedback ?? null }),
    mail: (d) => ({
      subject: `Tu obra «${String(d.productName)}» necesita cambios`,
      line: d.feedback
        ? `Quien la revisó escribió: «${String(d.feedback)}».`
        : 'Revisa la obra y vuelve a enviarla.',
    }),
  },

  // ─── Eventos ──────────────────────────────────────────────────────────────
  'event.proposed': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, actorId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e || !ctx.institutionId) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(ctx.institutionId, 'events.review'),
          entityId: e.uid,
          data: { eventName: e.name, actorName: await personName(ctx.prisma, actorId) },
        },
      ];
    },
  },
  'event.approved': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      return e ? [{ userIds: [e.createdById], entityId: e.uid, data: { eventName: e.name } }] : [];
    },
  },
  'event.rejected': {
    category: 'eventos',
    email: 'if-unread',
    entityType: 'event',
    async build({ eventId, feedback }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      return e
        ? [
            {
              userIds: [e.createdById],
              entityId: e.uid,
              data: { eventName: e.name, feedback: feedback ?? null },
            },
          ]
        : [];
    },
    mail: (d) => ({
      subject: `Tu evento «${String(d.eventName)}» necesita cambios`,
      line: d.feedback ? `La revisión dice: «${String(d.feedback)}».` : 'Revisa el evento.',
    }),
  },
  'event.group_invited': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return [
        {
          userIds: await ctx.r.groupTeacher(groupId),
          entityId: e.uid,
          data: { eventName: e.name, groupName: await groupName(ctx.prisma, groupId) },
        },
      ];
    },
  },
  'event.invitation_answered': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupId, accepted }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return [
        {
          userIds: [e.createdById],
          entityId: e.uid,
          data: {
            eventName: e.name,
            groupName: await groupName(ctx.prisma, groupId),
            accepted,
          },
        },
      ];
    },
  },
  'event.group_joined_external': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      const group = await ctx.prisma.groups.findUnique({
        where: { uid: groupId },
        select: { name: true, institutionId: true },
      });
      if (!group) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(group.institutionId, 'events.review'),
          entityId: e.uid,
          data: {
            eventName: e.name,
            groupName: group.name,
            institutionName: e.institution?.name ?? null,
          },
        },
      ];
    },
  },
  'event.invitation_reminded': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return [
        {
          userIds: await ctx.r.groupTeacher(groupId),
          entityId: e.uid,
          data: { eventName: e.name, groupName: await groupName(ctx.prisma, groupId) },
        },
      ];
    },
  },
  'event.group_joined': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupIds }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return Promise.all(
        groupIds.map(async (groupId) => ({
          userIds: await ctx.r.groupStudents([groupId]),
          entityId: e.uid,
          data: { eventName: e.name, groupName: await groupName(ctx.prisma, groupId) },
        })),
      );
    },
  },
  'event.cancelled': {
    category: 'eventos',
    email: 'if-unread',
    entityType: 'event',
    async build({ eventId, feedback }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return [
        {
          userIds: await ctx.r.eventParticipants(eventId),
          entityId: e.uid,
          data: { eventName: e.name, feedback: feedback ?? null },
        },
      ];
    },
    mail: (d) => ({
      subject: `Se canceló el evento «${String(d.eventName)}»`,
      line: d.feedback ? `Motivo: «${String(d.feedback)}».` : 'El evento ya no se realizará.',
    }),
  },

  // ─── Clases ───────────────────────────────────────────────────────────────
  'class.cancelled': {
    category: 'clases',
    email: 'if-unread',
    entityType: 'class',
    build: ({ classId, reason }, ctx) => classDelivery(ctx, classId, { reason }),
    mail: (d) => ({
      subject: `Se canceló la clase de ${String(d.groupName)}`,
      line: `La clase del ${when(d)} no se dicta. Motivo: «${String(d.reason)}».`,
    }),
  },
  'class.cancelled_range': {
    category: 'clases',
    email: 'if-unread',
    entityType: 'group',
    async build({ groupId, from, to, count, reason }, ctx) {
      if (!count) return [];
      return [
        {
          userIds: await ctx.r.groupStudents([groupId]),
          entityId: groupId,
          data: { groupName: await groupName(ctx.prisma, groupId), from, to, count, reason },
        },
      ];
    },
    mail: (d) => ({
      subject: `Se cancelaron clases de ${String(d.groupName)}`,
      line: `Se cancelaron ${String(d.count)} clases entre el ${String(d.from)} y el ${String(d.to)}. Motivo: «${String(d.reason)}».`,
    }),
  },
  'class.rescheduled': {
    category: 'clases',
    email: 'if-unread',
    entityType: 'class',
    build: ({ classId }, ctx) => classDelivery(ctx, classId),
    mail: (d) => ({
      subject: `Cambió la fecha de una clase de ${String(d.groupName)}`,
      line: `La clase ahora es el ${when(d)}.`,
    }),
  },
  'class.restored': {
    category: 'clases',
    email: 'if-unread',
    entityType: 'class',
    build: ({ classId }, ctx) => classDelivery(ctx, classId),
    mail: (d) => ({
      subject: `La clase de ${String(d.groupName)} vuelve a dictarse`,
      line: `La clase del ${when(d)} ya no está cancelada.`,
    }),
  },
  'class.special_created': {
    category: 'clases',
    email: 'never',
    entityType: 'class',
    build: ({ classId }, ctx) => classDelivery(ctx, classId),
  },

  // ─── P2: obras ────────────────────────────────────────────────────────────
  'product.hidden': {
    category: 'obras',
    email: 'if-unread',
    entityType: 'product',
    build: ({ productId }, ctx) => productAuthors(ctx, productId),
    mail: (d) => ({
      subject: `Tu obra «${String(d.productName)}» se ocultó de la galería`,
      line: 'La moderación de tu institución la ocultó. Sigue en tus obras.',
    }),
  },
  'product.removed': {
    category: 'obras',
    email: 'if-unread',
    entityType: 'product',
    build: ({ productId }, ctx) => productAuthors(ctx, productId),
    mail: (d) => ({
      subject: `Tu obra «${String(d.productName)}» se retiró de la galería`,
      line: 'La moderación de tu institución la dio de baja. Tus archivos no se borraron.',
    }),
  },

  // ─── P2: eventos ──────────────────────────────────────────────────────────
  'event.updated': {
    category: 'eventos',
    // Solo un cambio de fecha merece correo: cambia si la persona puede ir.
    email: (d) => (d.dateChanged ? 'if-unread' : 'never'),
    entityType: 'event',
    async build({ eventId, dateChanged }, ctx) {
      const e = await ctx.prisma.events.findUnique({
        where: { uid: eventId },
        select: { uid: true, name: true, startDate: true },
      });
      if (!e) return [];
      return [
        {
          userIds: await ctx.r.eventParticipants(eventId),
          entityId: e.uid,
          data: { eventName: e.name, dateChanged, startDate: e.startDate?.toISOString() ?? null },
        },
      ];
    },
    mail: (d) => ({
      subject: `Cambió la fecha del evento «${String(d.eventName)}»`,
      line: 'Revisa la nueva fecha en tu calendario.',
    }),
  },
  'event.group_removed': {
    category: 'eventos',
    email: 'never',
    entityType: 'event',
    async build({ eventId, groupId }, ctx) {
      const e = await eventSnapshot(ctx.prisma, eventId);
      if (!e) return [];
      return [
        {
          userIds: [
            ...(await ctx.r.groupTeacher(groupId)),
            ...(await ctx.r.groupStudents([groupId])),
          ],
          entityId: e.uid,
          data: { eventName: e.name, groupName: await groupName(ctx.prisma, groupId) },
        },
      ];
    },
  },

  // ─── P2: horarios y grupos ────────────────────────────────────────────────
  'schedule.changed': {
    category: 'clases',
    email: 'if-unread',
    entityType: 'group',
    async build({ groupId, change }, ctx) {
      return [
        {
          userIds: await ctx.r.groupStudents([groupId]),
          entityId: groupId,
          data: { groupName: await groupName(ctx.prisma, groupId), change },
        },
      ];
    },
    mail: (d) => ({
      subject: `Cambió el horario de ${String(d.groupName)}`,
      line: 'Revisa tus próximas clases en el calendario.',
    }),
  },
  'group.member_added': {
    category: 'grupos',
    email: 'never',
    entityType: 'group',
    async build({ userId, groupIds }, ctx) {
      return Promise.all(
        groupIds.map(async (groupId) => ({
          userIds: [userId],
          entityId: groupId,
          data: { groupName: await groupName(ctx.prisma, groupId) },
        })),
      );
    },
  },
  'group.member_joined': {
    category: 'grupos',
    email: 'never',
    entityType: 'group',
    async build({ userId, groupIds }, ctx) {
      const name = await personName(ctx.prisma, userId);
      return Promise.all(
        groupIds.map(async (groupId) => ({
          userIds: await ctx.r.groupTeacher(groupId),
          entityId: groupId,
          data: { groupName: await groupName(ctx.prisma, groupId), memberName: name },
        })),
      );
    },
  },
  'group.member_removed': {
    category: 'grupos',
    email: 'never',
    entityType: 'group',
    // La fila de `UsersGroups` ya no existe: los destinatarios vienen en el payload.
    async build({ userIds, groupId }, ctx) {
      return [
        {
          userIds,
          entityId: groupId,
          data: { groupName: await groupName(ctx.prisma, groupId) },
        },
      ];
    },
  },
  'group.teacher_changed': {
    category: 'grupos',
    // Al docente nuevo le cambia el trabajo; a los demás, solo el nombre.
    email: (d) => (d.role === 'new' ? 'if-unread' : 'never'),
    entityType: 'group',
    async build({ groupId, newProfesorId, oldProfesorId }, ctx): Promise<Delivery[]> {
      const [name, teacher] = await Promise.all([
        groupName(ctx.prisma, groupId),
        personName(ctx.prisma, newProfesorId),
      ]);
      const others = (await ctx.r.groupStudents([groupId])).filter((u) => u !== newProfesorId);
      return [
        { userIds: [newProfesorId], entityId: groupId, data: { groupName: name, role: 'new', teacherName: teacher } },
        ...(oldProfesorId
          ? [{ userIds: [oldProfesorId], entityId: groupId, data: { groupName: name, role: 'old', teacherName: teacher } }]
          : []),
        { userIds: others, entityId: groupId, data: { groupName: name, role: 'student', teacherName: teacher } },
      ];
    },
    mail: (d) => ({
      subject: `Quedaste a cargo de ${String(d.groupName)}`,
      line: 'Ya puedes ver sus clases, estudiantes y obras por revisar.',
    }),
  },

  // ─── P2: instituciones y membresías ───────────────────────────────────────
  'institution.invited': {
    category: 'cuenta',
    // La invitación ya manda su correo, con el link.
    email: 'never',
    entityType: 'institution',
    audience: 'account',
    async build({ toEmail }, ctx) {
      return [
        {
          userIds: await ctx.r.accountByEmail(toEmail),
          entityId: ctx.institutionId,
          data: { institutionName: await institutionName(ctx.prisma, ctx.institutionId) },
        },
      ];
    },
  },
  'institution.invitation_answered': {
    category: 'cuenta',
    email: 'never',
    entityType: 'institution',
    // La invitación no guarda quién invitó: avisa a quien ve las invitaciones.
    async build({ accepted, actorId }, ctx) {
      if (!ctx.institutionId) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(ctx.institutionId, 'members.invitations.view'),
          entityId: ctx.institutionId,
          data: { memberName: await personName(ctx.prisma, actorId), accepted },
        },
      ];
    },
  },
  'institution.registered': {
    category: 'cuenta',
    email: 'never',
    entityType: 'institution',
    audience: 'account',
    async build(_p, ctx) {
      return [
        {
          userIds: await ctx.r.usersWithPlatformPermission('platform.institutions.review'),
          entityId: ctx.institutionId,
          data: { institutionName: await institutionName(ctx.prisma, ctx.institutionId) },
        },
      ];
    },
  },
  'institution.reviewed': {
    category: 'cuenta',
    email: 'always',
    entityType: 'institution',
    async build({ status }, ctx) {
      if (!ctx.institutionId) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(ctx.institutionId, 'institution.edit'),
          entityId: ctx.institutionId,
          data: { institutionName: await institutionName(ctx.prisma, ctx.institutionId), status },
        },
      ];
    },
    mail: (d) =>
      d.status === 'APPROVED'
        ? { subject: `${String(d.institutionName)} quedó activa en Quyca`, line: 'El equipo de Quyca revisó la institución.' }
        : {
            subject: `${String(d.institutionName)} quedó suspendida en Quyca`,
            line: 'El equipo de Quyca suspendió la institución. Escríbenos si crees que es un error.',
          },
  },
  'membership.deactivated': {
    category: 'cuenta',
    email: 'always',
    entityType: 'institution',
    // Ya no es miembro activo: es justo lo que se le avisa.
    audience: 'account',
    async build({ userId }, ctx) {
      return [
        {
          userIds: [userId],
          entityId: ctx.institutionId,
          data: { institutionName: await institutionName(ctx.prisma, ctx.institutionId) },
        },
      ];
    },
    mail: (d) => ({
      subject: `Tu acceso a ${String(d.institutionName)} quedó desactivado`,
      line: 'La dirección de la institución desactivó tu membresía. Tus otras instituciones no cambian.',
    }),
  },
  'membership.reactivated': {
    category: 'cuenta',
    email: 'always',
    entityType: 'institution',
    async build({ userId }, ctx) {
      return [
        {
          userIds: [userId],
          entityId: ctx.institutionId,
          data: { institutionName: await institutionName(ctx.prisma, ctx.institutionId) },
        },
      ];
    },
    mail: (d) => ({
      subject: `Volviste a tener acceso a ${String(d.institutionName)}`,
      line: 'La dirección de la institución reactivó tu membresía.',
    }),
  },

  // ─── Espacios ─────────────────────────────────────────────────────────────
  // `audience: 'account'`: quien pide el espacio no es miembro de la institución dueña.
  'venue.booking_requested': {
    category: 'eventos',
    email: 'if-unread',
    entityType: 'venue_booking',
    audience: 'account',
    mail: (d) => ({
      subject: `Nueva solicitud para ${String(d.venueName)}`,
      line: `Piden «${String(d.title)}» el ${String(d.startsAt).replace('T', ' a las ')}. Responde en Quyca.`,
    }),
    async build({ bookingId }, ctx) {
      const b = await bookingSnapshot(ctx.prisma, bookingId);
      if (!b) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(b.institutionId, 'venues.bookings.review'),
          entityId: b.uid,
          data: b.data,
        },
      ];
    },
  },
  'venue.booking_accepted': {
    category: 'eventos',
    email: 'if-unread',
    entityType: 'venue_booking',
    audience: 'account',
    mail: (d) => ({
      subject: `${String(d.venueName)} aceptó tu solicitud`,
      line: `«${String(d.title)}» quedó confirmada para el ${String(d.startsAt).replace('T', ' a las ')}.`,
    }),
    async build({ bookingId }, ctx) {
      const b = await bookingSnapshot(ctx.prisma, bookingId);
      return b ? [{ userIds: [b.requesterId], entityId: b.uid, data: b.data }] : [];
    },
  },
  'venue.booking_rejected': {
    category: 'eventos',
    email: 'never',
    entityType: 'venue_booking',
    audience: 'account',
    async build({ bookingId }, ctx) {
      const b = await bookingSnapshot(ctx.prisma, bookingId);
      return b ? [{ userIds: [b.requesterId], entityId: b.uid, data: b.data }] : [];
    },
  },
  'venue.booking_expired': {
    category: 'eventos',
    email: 'never',
    entityType: 'venue_booking',
    audience: 'account',
    async build({ bookingId }, ctx) {
      const b = await bookingSnapshot(ctx.prisma, bookingId);
      return b ? [{ userIds: [b.requesterId], entityId: b.uid, data: b.data }] : [];
    },
  },
  'venue.booking_cancelled': {
    category: 'eventos',
    email: 'never',
    entityType: 'venue_booking',
    audience: 'account',
    async build({ bookingId, by }, ctx) {
      const b = await bookingSnapshot(ctx.prisma, bookingId);
      if (!b) return [];
      const userIds =
        by === 'requester'
          ? await ctx.r.usersWithPermission(b.institutionId, 'venues.bookings.review')
          : [b.requesterId];
      return [{ userIds, entityId: b.uid, data: { ...b.data, by } }];
    },
  },

  // ─── P2: lecciones ────────────────────────────────────────────────────────
  'lesson.submitted': {
    category: 'lecciones',
    email: 'never',
    entityType: 'lesson',
    async build({ lessonId, actorId }, ctx) {
      const l = await lessonSnapshot(ctx.prisma, lessonId);
      if (!l || !ctx.institutionId) return [];
      return [
        {
          userIds: await ctx.r.usersWithPermission(ctx.institutionId, 'lessons.review'),
          entityId: l.uid,
          data: { lessonTitle: l.title, authorName: await personName(ctx.prisma, actorId) },
        },
      ];
    },
  },
  'lesson.reviewed': {
    category: 'lecciones',
    email: 'never',
    entityType: 'lesson',
    async build({ lessonId, approved, feedback }, ctx) {
      const l = await lessonSnapshot(ctx.prisma, lessonId);
      return l
        ? [{ userIds: [l.authorId], entityId: l.uid, data: { lessonTitle: l.title, approved, feedback: feedback ?? null } }]
        : [];
    },
  },
};

/** La política de correo de una entrega concreta. */
export function emailPolicyFor(
  entry: { email: CatalogEntry<never>['email'] },
  data: Delivery['data'],
): EmailPolicy {
  return typeof entry.email === 'function' ? entry.email(data) : entry.email;
}

export const NOTIFICATION_TYPES = Object.keys(CATALOG) as DomainEventName[];

export function isNotificationType(type: string): type is DomainEventName {
  return Object.prototype.hasOwnProperty.call(CATALOG, type);
}
