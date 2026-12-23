import { setAuditTarget } from 'src/decorators/audit-target';
import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { runAsTenant, runWithoutTenant } from 'src/tenant/tenant-context';
import { todayIn } from 'src/utils/institutionTime';
import {
  CreateEventUseCase,
  UpdateEventUseCase,
  UpdateEventStatusUseCase,
  UpdateEventProductsUseCase,
  AddEventPhotoUseCase,
  RespondEventInvitationUseCase,
  SearchGroupsUseCase,
  EventCalendarQuery,
  MineEventsQuery,
  EventStatus,
  EventPhotoType,
  InvitationStatus,
  LocationKind,
  type Tx,
  type VenueBookingRef,
  type VenueDecision,
} from './Event.interface';
import { fitsSchedule, hasVenueConflict, isOverlapViolation } from 'src/modules/venues/venue-rules';
import { GetEventsDto } from './Event.dto';
import { toIcs, icsFileName } from './event-ics';
import type { Prisma } from 'src/generated/prisma/client';
import type { ActorContext } from 'src/interface/jwtPayload';
import { assertTransition, missingForSubmit, substantiveChanged } from './event-rules';
import { domainEvents } from 'src/events/domain-events';
import { can } from 'src/permissions/permissions';

/** Grupos por evento al crearlo; la misma cota del DTO. */
const MAX_GROUPS = 20;
const GROUP_SEARCH_PAGE_SIZE = 20;
const COPY_SUFFIX = ' (copia)';
const NAME_MAX = 100;
const HOUR_MS = 3_600_000;

const GROUP_SEARCH_SELECT = {
  uid: true,
  name: true,
  groupCategory: { select: { uid: true, name: true, slug: true } },
  institution: { select: { name: true, slug: true, city: true } },
  _count: {
    select: {
      products: { where: { status: 'APPROVED', isActive: true, hiddenAt: null } },
    },
  },
} as const;

const CALENDAR_EVENT_SELECT = {
  uid: true,
  name: true,
  eventType: true,
  startDate: true,
  endDate: true,
  locationKind: true,
  placeName: true,
  address: true,
  locationUrl: true,
  institution: { select: { timezone: true } },
} as const;

const PUBLIC_CALENDAR_EVENT_SELECT = {
  ...CALENDAR_EVENT_SELECT,
  institutionId: true,
  institution: { select: { name: true, timezone: true } },
} as const;

const ICS_EVENT_SELECT = {
  uid: true,
  name: true,
  description: true,
  startDate: true,
  endDate: true,
  placeName: true,
  address: true,
  locationUrl: true,
} as const;

const VENUE_REF_SELECT = {
  uid: true,
  name: true,
  slug: true,
  city: true,
  address: true,
  // Las mismas que ya publica la ficha del espacio: el mapa de "Ver el evento".
  latitude: true,
  longitude: true,
  institution: { select: { name: true, slug: true } },
} as const;

type VenueRef = Omit<Prisma.VenueGetPayload<{ select: typeof VENUE_REF_SELECT }>, 'institution'> & {
  institutionName: string;
  institutionSlug: string;
};

type CalendarEvent = Prisma.EventsGetPayload<{
  select: typeof CALENDAR_EVENT_SELECT;
}>;
type PublicCalendarEvent = Omit<
  Prisma.EventsGetPayload<{ select: typeof PUBLIC_CALENDAR_EVENT_SELECT }>,
  'institutionId'
> & { participatingGroups: string[] };

const MINE_EVENT_SELECT = {
  uid: true,
  name: true,
  eventType: true,
  status: true,
  startDate: true,
  endDate: true,
  locationKind: true,
  placeName: true,
  address: true,
  createdById: true,
  venueId: true,
  institution: { select: { name: true, timezone: true } },
  groups: { select: { group: { select: { uid: true, name: true } } } },
  photos: {
    where: { photoType: EventPhotoType.HERO },
    select: { photo: { select: { uid: true, url: true } } },
    take: 1,
  },
} as const;

/** Detalle del evento. `publicView` oculta las obras dadas de baja o escondidas por moderación. */
const detailInclude = (publicView: boolean) =>
  ({
    institution: { select: { timezone: true } },
    groups: {
      select: {
        group: { select: { uid: true, name: true, categoryId: true } },
      },
    },
    products: {
      ...(publicView && {
        where: { product: { isActive: true, hiddenAt: null } },
      }),
      select: {
        product: {
          select: {
            uid: true,
            name: true,
            description: true,
            photos: {
              where: { isMain: true },
              select: {
                photo: { select: { uid: true, url: true } },
              },
              take: 1,
            },
          },
        },
      },
    },
    photos: {
      select: {
        photoType: true,
        photo: { select: { uid: true, url: true } },
      },
    },
    createdBy: {
      select: { uid: true, name: true, lastName: true },
    },
  }) satisfies Prisma.EventsInclude;

/* =========================
 * TIPOS AUXILIARES
 * ========================= */

/**
 * Forma mínima que necesita lazyComplete para operar.
 * Al usar un genérico que extiende esto garantizamos que
 * el objeto de entrada siempre tenga los tres campos
 * sin recurrir a `any`.
 */
type LazyCompleteBase = {
  uid: string;
  institutionId: string;
  status: string;
  startDate: Date | null;
};

@Injectable()
export class EventService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly photosService: PhotosService,
  ) {}

  /* =========================
   * HELPERS PRIVADOS
   * ========================= */

  /**
   * Si el evento está APPROVED y su fecha ya pasó, lo actualiza a
   * COMPLETED en la BD y devuelve el objeto con el status corregido.
   *
   * El cast `as T` es seguro porque solo modificamos la propiedad
   * `status`, que ya existe en T (heredada del constraint LazyCompleteBase).
   */
  private async lazyComplete<T extends LazyCompleteBase>(event: T): Promise<T> {
    if (
      event.status !== EventStatus.APPROVED ||
      !event.startDate ||
      event.startDate >= new Date()
    ) {
      return event;
    }
    // Escribe en el tenant del evento, no en el de la sesión (la lectura pública no tiene).
    await runAsTenant(event.institutionId, () =>
      this.prisma.$transaction(async (tx) => {
        const { count } = await tx.events.updateMany({
          where: { uid: event.uid, status: EventStatus.APPROVED },
          data: { status: EventStatus.COMPLETED },
        });
        if (count === 1) {
          await tx.eventStatusChange.create({
            data: {
              eventId: event.uid,
              institutionId: event.institutionId,
              from: EventStatus.APPROVED,
              to: EventStatus.COMPLETED,
              byUserId: null,
              reason: 'date.passed',
            },
          });
        }
      }),
    );
    return { ...event, status: EventStatus.COMPLETED } as T;
  }

  /**
   * Parte los grupos pedidos en directos e invitados (interpretación 1 del plan E3):
   *   - directos: los que el organizador tiene a cargo (`profesorId`) en la institución
   *     activa, leídos con la extensión;
   *   - invitados: cualquier otro, de su institución o de otra. Se leen con
   *     `runWithoutTenant` (solo lectura) y solo si son de la institución activa o
   *     aceptan invitaciones externas.
   * Un grupo que no aparece en ninguno es 400: no se crea nada.
   */
  private async resolveGroups(groupIds: string[], institutionId: string, uid: string) {
    const unique = [...new Set(groupIds)];
    if (unique.length > MAX_GROUPS) {
      throw new BadRequestException(`An event admits at most ${MAX_GROUPS} groups`);
    }
    if (!unique.length) return { direct: [] as string[], invited: [] };

    const mine = await this.prisma.groups.findMany({
      where: { uid: { in: unique }, isActive: true, profesorId: uid },
      select: { uid: true },
    });
    const direct = mine.map((g) => g.uid);
    const rest = unique.filter((id) => !direct.includes(id));
    if (!rest.length) return { direct, invited: [] };

    const invited = await runWithoutTenant(() =>
      this.prisma.groups.findMany({
        where: {
          uid: { in: rest },
          isActive: true,
          OR: [{ institutionId }, { acceptsExternalInvites: true }],
        },
        select: { uid: true, institutionId: true },
      }),
    );
    if (invited.length !== rest.length) {
      throw new BadRequestException(
        'Some groups do not exist or do not accept invitations from other institutions',
      );
    }
    return { direct, invited };
  }

  /** Grupos del evento sin invitación: los que el organizador metió directo. */
  private async directGroupIds(eventId: string): Promise<string[]> {
    const [joined, invitations] = await Promise.all([
      this.prisma.groupEvent.findMany({ where: { eventId }, select: { groupId: true } }),
      runWithoutTenant(() =>
        this.prisma.eventInvitation.findMany({ where: { eventId }, select: { groupId: true } }),
      ),
    ]);
    const invited = new Set(invitations.map((i) => i.groupId));
    return joined.map((j) => j.groupId).filter((id) => !invited.has(id));
  }

  /** Emite un aviso en el tenant de quien lo recibe: ahí se leen grupos, docentes y estudiantes. */
  private emitInTenant(institutionId: string, emit: () => void) {
    runAsTenant(institutionId, emit);
  }

  /**
   * Agrega `venue` a cada fila con `venueId`, en UNA consulta por lote. El espacio es
   * scoped y puede ser de otra institución: lectura sin tenant, filtro explícito por uid.
   */
  private async attachVenues<T extends { venueId?: string | null }>(
    rows: T[],
  ): Promise<(T & { venue: VenueRef | null })[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.venueId ? [r.venueId] : [])))];
    const found = ids.length
      ? await runWithoutTenant(() =>
          this.prisma.venue.findMany({ where: { uid: { in: ids } }, select: VENUE_REF_SELECT }),
        )
      : [];
    const byId = new Map(
      found.map(({ institution, ...v }) => [
        v.uid,
        { ...v, institutionName: institution.name, institutionSlug: institution.slug },
      ]),
    );
    return rows.map((r) => ({ ...r, venue: (r.venueId && byId.get(r.venueId)) || null }));
  }

  /**
   * El espacio de un evento: publicado, que recibe solicitudes y activo (si no, 400) y,
   * con la franja completa, que quepa en su horario. El cruce se mira al aprobar.
   * Lectura sin tenant con filtro explícito: el espacio suele ser de otra institución.
   */
  private async usableVenue(venueId: string, startsAt?: Date | null, endsAt?: Date | null) {
    const venue = await runWithoutTenant(() =>
      this.prisma.venue.findFirst({
        where: { uid: venueId, isPublished: true, isBookable: true, isActive: true },
        select: {
          uid: true,
          institutionId: true,
          institution: { select: { timezone: true } },
          schedule: { select: { dayOfWeek: true, opensMin: true, closesMin: true } },
        },
      }),
    );
    if (!venue) throw new BadRequestException('El espacio no recibe solicitudes');
    if (startsAt && endsAt) {
      if (!(startsAt < endsAt)) throw new BadRequestException('startDate debe ser anterior a endDate');
      if (!fitsSchedule(venue.schedule, startsAt, endsAt, venue.institution.timezone)) {
        throw new BadRequestException('La franja debe caber en un horario de atención del espacio');
      }
    }
    return venue;
  }

  /**
   * Cancela la solicitud viva del evento (`PENDING` o `ACCEPTED`) en la misma transacción
   * que el cambio del evento. La fila es del tenant del espacio: se escribe con `runAsTenant`.
   * Devuelve el aviso a emitir después del commit, o `null` si no había solicitud.
   */
  private async cancelLiveBooking(
    tx: Tx,
    eventId: string,
    actorId: string,
    reason: string,
  ): Promise<(() => void) | null> {
    const b = await runWithoutTenant(() =>
      tx.venueBooking.findFirst({
        where: { eventId, status: { in: ['PENDING', 'ACCEPTED'] } },
        select: { uid: true, institutionId: true, status: true, startsAt: true },
      }),
    );
    if (!b) return null;
    const now = new Date();
    const { count } = await runAsTenant(b.institutionId, () =>
      tx.venueBooking.updateMany({
        where: { uid: b.uid, status: b.status },
        data: {
          status: 'CANCELLED',
          cancelledBy: actorId,
          cancelReason: reason.slice(0, 500),
          cancelledAt: now,
          isLate: b.status === 'ACCEPTED' && b.startsAt.getTime() - now.getTime() < 48 * HOUR_MS,
        },
      }),
    );
    if (!count) throw new ConflictException('The venue request changed; reload it');
    return () =>
      domainEvents.emit(
        'venue.booking_cancelled',
        { bookingId: b.uid, actorId, by: 'requester' },
        b.institutionId,
      );
  }

  /**
   * El evento se mueve cuando el espacio responde o la solicitud vence (operación 3 del
   * diseño de datos). Lo llama el módulo de espacios DENTRO de su transacción: este servicio
   * escribe el evento y su historial con el tenant del evento; la solicitud la escribe quien
   * llama, salvo en `ACCEPT` con el evento ya movido, donde queda `CANCELLED` aquí.
   * Devuelve `applied` (¿se movió el evento?) y los avisos para después del commit.
   */
  async resolveVenueDecision(
    tx: Tx,
    booking: VenueBookingRef,
    decision: VenueDecision,
    actorId: string | null,
    note?: string,
  ): Promise<{ applied: boolean; after: Array<() => void> }> {
    const after: Array<() => void> = [];
    const eventId = booking.eventId;
    if (!eventId) return { applied: false, after };
    const ev = await runWithoutTenant(() =>
      tx.events.findFirst({ where: { uid: eventId }, select: { institutionId: true } }),
    );
    if (!ev) return { applied: false, after };

    const S = EventStatus;
    const table: Record<VenueDecision, [EventStatus, EventStatus, string, string | null]> = {
      ACCEPT: [S.AWAITING_VENUE, S.APPROVED, 'venue.accepted', null],
      REJECT: [S.AWAITING_VENUE, S.PENDING, 'venue.rejected', note ?? null],
      EXPIRE: [S.AWAITING_VENUE, S.PENDING, 'venue.expired', 'El espacio no respondió a tiempo'],
      CANCEL: [S.APPROVED, S.PENDING, 'venue.cancelled', note ?? null],
    };
    const [from, to, reason, feedback] = table[decision];

    const { count } = await runAsTenant(ev.institutionId, async () => {
      const r = await tx.events.updateMany({
        where: { uid: eventId, status: from },
        data: { status: to, feedback },
      });
      if (r.count) {
        await tx.eventStatusChange.create({
          data: {
            eventId,
            institutionId: ev.institutionId,
            from,
            to,
            byUserId: decision === 'EXPIRE' ? null : actorId,
            reason,
            note: feedback,
          },
        });
      }
      return r;
    });

    if (count && decision === 'ACCEPT') {
      after.push(() =>
        this.emitInTenant(ev.institutionId, () =>
          domainEvents.emit('event.approved', { eventId, actorId: actorId ?? '' }),
        ),
      );
    }
    if (!count && decision === 'ACCEPT') {
      // El evento ya no espera el espacio: la aceptación se pierde y la franja sigue libre.
      await runAsTenant(booking.institutionId, () =>
        tx.venueBooking.updateMany({
          where: { uid: booking.uid, status: 'PENDING' },
          data: {
            status: 'CANCELLED',
            cancelledBy: actorId,
            cancelReason: 'El evento ya no espera el espacio',
            cancelledAt: new Date(),
          },
        }),
      );
      after.push(() =>
        domainEvents.emit(
          'venue.booking_cancelled',
          { bookingId: booking.uid, actorId: actorId ?? '', by: 'requester' },
          booking.institutionId,
        ),
      );
    }
    return { applied: count > 0, after };
  }

  /* =========================
   * CREATE
   * ========================= */

  /**
   * Crea el evento, su historial, los grupos directos, las obras, la portada y las
   * invitaciones de los demás grupos en UNA transacción. Cada invitación se escribe
   * con `runAsTenant(group.institutionId)` (diseño de datos § 6, operación 4): la
   * extensión sobrescribe `institutionId` al crear, y la invitación vive en el tenant
   * del grupo. Nunca un `create` anidado de un modelo scoped.
   */
  async createEventUseCase(data: CreateEventUseCase): Promise<{ uid: string }> {
    const { event, groupIds, productIds, coverPhoto, draft = false } = data;

    if (event.locationKind === LocationKind.VENUE) {
      if (!draft && (!event.startDate || !event.endDate)) {
        throw new BadRequestException('startDate and endDate are required for a venue');
      }
      await this.usableVenue(event.venueId!, event.startDate, event.endDate);
    }

    // FASE 0️⃣ — Resolver grupos y validar obras antes de escribir nada.
    const { direct, invited } = await this.resolveGroups(
      groupIds ?? [],
      event.institutionId,
      event.createdById,
    );

    if (productIds?.length) {
      const validProducts = await this.prisma.products.findMany({
        where: {
          uid: { in: productIds },
          groupId: { in: direct },
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
        },
        select: { uid: true },
      });
      if (validProducts.length !== new Set(productIds).size) {
        throw new BadRequestException(
          'Some products are not APPROVED or are not from the groups you lead',
        );
      }
    }

    // FASE 1️⃣ — Subir foto de portada (fuera de transacción)
    let coverPhotoId: string | null = null;

    if (coverPhoto) {
      const photo = await this.photosService.createPhotoUseCase({
        base64: coverPhoto.base64,
        name: coverPhoto.name,
        folder: coverPhoto.folder,
      });
      coverPhotoId = photo.uid;
    }

    // FASE 2️⃣ — Transacción DB
    const status = draft ? EventStatus.DRAFT : EventStatus.PENDING;
    let created: { uid: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const createdEvent = await tx.events.create({
          data: { ...event, status },
          select: { uid: true, name: true },
        });
        setAuditTarget({ type: 'event', id: createdEvent.uid, label: createdEvent.name });

        await tx.eventStatusChange.create({
          data: {
            eventId: createdEvent.uid,
            institutionId: event.institutionId,
            from: null,
            to: status,
            byUserId: event.createdById,
            reason: 'created',
          },
        });

        // Grupos a cargo del creador: entran directo.
        if (direct.length) {
          await tx.groupEvent.createMany({
            data: direct.map((groupId) => ({ groupId, eventId: createdEvent.uid })),
            skipDuplicates: true,
          });
        }

        // Obras de esos grupos (las de un grupo invitado las elige su docente al aceptar).
        if (productIds?.length) {
          await tx.eventProduct.createMany({
            data: productIds.map((productId) => ({ productId, eventId: createdEvent.uid })),
            skipDuplicates: true,
          });
        }

        if (coverPhotoId) {
          await tx.eventPhoto.create({
            data: {
              eventId: createdEvent.uid,
              photoId: coverPhotoId,
              photoType: EventPhotoType.HERO,
            },
          });
        }

        // Los demás grupos: una invitación en el tenant de cada uno.
        for (const group of invited) {
          await runAsTenant(group.institutionId, () =>
            tx.eventInvitation.create({
              data: {
                eventId: createdEvent.uid,
                groupId: group.uid,
                institutionId: group.institutionId,
              },
            }),
          );
        }

        return { uid: createdEvent.uid };
      });
    } catch (error) {
      // La portada se guardó antes de la transacción: sin evento, queda huérfana.
      if (coverPhotoId) {
        try {
          await this.photosService.deletePhotoUseCase(coverPhotoId);
        } catch {
          /* la limpieza no tapa el error original */
        }
      }
      throw error;
    }

    // Después del commit: el listener lee el evento ya creado.
    const actorId = event.createdById;
    if (!draft) domainEvents.emit('event.proposed', { eventId: created.uid, actorId });
    if (direct.length && !draft) {
      domainEvents.emit('event.group_joined', { eventId: created.uid, groupIds: direct, actorId });
    }
    // Un borrador no avisa a nadie: las invitaciones salen cuando se envía (submitDraft).
    for (const group of draft ? [] : invited) {
      this.emitInTenant(group.institutionId, () =>
        domainEvents.emit('event.group_invited', {
          eventId: created.uid,
          groupId: group.uid,
          actorId,
        }),
      );
    }
    return created;
  }

  /**
   * Envía un borrador a revisión. Solo el creador; falta fecha, descripción o lugar → 400
   * con la lista de lo que falta.
   */
  async submitDraft(eventId: string, actor: ActorContext): Promise<{ uid: string; status: EventStatus }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    if (event.status !== EventStatus.DRAFT) {
      throw new ConflictException('Only a draft can be submitted');
    }
    const missing = missingForSubmit(event);
    if (missing.length) {
      throw new BadRequestException({ message: 'The draft is incomplete', missing });
    }
    assertTransition(EventStatus.DRAFT, EventStatus.PENDING, 'organizer');
    if (event.locationKind === LocationKind.VENUE) {
      await this.usableVenue(event.venueId!, event.startDate, event.endDate);
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.events.updateMany({
        where: { uid: eventId, status: EventStatus.DRAFT },
        data: { status: EventStatus.PENDING, feedback: null },
      });
      if (count === 0) {
        throw new ConflictException('The event changed its status; reload it');
      }
      await tx.eventStatusChange.create({
        data: {
          eventId,
          institutionId: event.institutionId,
          from: EventStatus.DRAFT,
          to: EventStatus.PENDING,
          byUserId: actor.uid,
          reason: 'submitted',
        },
      });
    });

    // Quien revisa no se avisa a sí mismo: su envío se aprueba abajo.
    const selfReview = can(actor.contextRole, 'events.review');
    if (!selfReview) {
      domainEvents.emit('event.proposed', { eventId, actorId: actor.uid });
    }
    // Los estudiantes de los grupos directos se enteran ahora, no al guardar el borrador.
    const direct = await this.directGroupIds(eventId);
    if (direct.length) {
      domainEvents.emit('event.group_joined', { eventId, groupIds: direct, actorId: actor.uid });
    }
    // Las invitaciones se crearon con el borrador y no avisaron: salen ahora.
    const pending = await runWithoutTenant(() =>
      this.prisma.eventInvitation.findMany({
        where: { eventId, status: InvitationStatus.PENDING },
        select: { groupId: true, institutionId: true },
      }),
    );
    for (const { groupId, institutionId } of pending) {
      this.emitInTenant(institutionId, () =>
        domainEvents.emit('event.group_invited', { eventId, groupId, actorId: actor.uid }),
      );
    }
    if (selfReview) {
      // Mismo camino que aprobar desde la revisión: con espacio de otra institución
      // queda AWAITING_VENUE y la solicitud sale al gestor del espacio.
      const approved = await this.updateStatus({
        uid: eventId,
        status: EventStatus.APPROVED,
        actorId: actor.uid,
      });
      return { uid: eventId, status: approved.status };
    }
    return { uid: eventId, status: EventStatus.PENDING };
  }

  /** El organizador cancela su evento desde PENDING, AWAITING_VENUE o APPROVED. */
  async cancelByOrganizer(
    eventId: string,
    reason: string,
    actor: ActorContext,
  ): Promise<{ uid: string; status: EventStatus }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    assertTransition(event.status, EventStatus.CANCELLED, 'organizer');

    const notice = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.events.updateMany({
        where: { uid: eventId, status: event.status },
        data: { status: EventStatus.CANCELLED },
      });
      if (count === 0) {
        throw new ConflictException('The event changed its status; reload it');
      }
      await tx.eventStatusChange.create({
        data: {
          eventId,
          institutionId: event.institutionId,
          from: event.status,
          to: EventStatus.CANCELLED,
          byUserId: actor.uid,
          reason: 'organizer.cancelled',
          note: reason,
        },
      });
      // AWAITING_VENUE y APPROVED con espacio: la solicitud sale en la misma transacción.
      return event.locationKind === LocationKind.VENUE
        ? this.cancelLiveBooking(tx, eventId, actor.uid, reason)
        : null;
    });

    notice?.();
    domainEvents.emit('event.cancelled', { eventId, actorId: actor.uid, feedback: reason });
    return { uid: eventId, status: EventStatus.CANCELLED };
  }

  /**
   * Copia nombre, tipo, descripción y los grupos directos a un borrador nuevo. Sin fecha,
   * lugar, fotos, obras ni invitaciones.
   */
  async duplicate(eventId: string, actor: ActorContext): Promise<{ uid: string }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    const direct = await this.directGroupIds(eventId);
    const name =
      event.name.length + COPY_SUFFIX.length <= NAME_MAX
        ? `${event.name}${COPY_SUFFIX}`
        : event.name;

    return this.prisma.$transaction(async (tx) => {
      const copy = await tx.events.create({
        data: {
          name,
          description: event.description,
          eventType: event.eventType,
          status: EventStatus.DRAFT,
          createdById: actor.uid,
          institutionId: event.institutionId,
        },
        select: { uid: true },
      });
      await tx.eventStatusChange.create({
        data: {
          eventId: copy.uid,
          institutionId: event.institutionId,
          from: null,
          to: EventStatus.DRAFT,
          byUserId: actor.uid,
          reason: 'duplicated',
        },
      });
      if (direct.length) {
        await tx.groupEvent.createMany({
          data: direct.map((groupId) => ({ groupId, eventId: copy.uid })),
          skipDuplicates: true,
        });
      }
      return { uid: copy.uid };
    });
  }

  /** Borrado lógico de un borrador o un rechazado. Solo el creador. */
  async remove(eventId: string, actor: ActorContext): Promise<{ deleted: true }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    if (!event.isActive) throw new NotFoundException('Event not found');
    if (event.status !== EventStatus.DRAFT && event.status !== EventStatus.REJECTED) {
      throw new ConflictException('Only a draft or a rejected event can be deleted');
    }
    const { count } = await this.prisma.events.updateMany({
      where: { uid: eventId, status: event.status },
      data: { isActive: false },
    });
    if (count === 0) {
      throw new ConflictException('The event changed its status; reload it');
    }
    return { deleted: true };
  }

  /* =========================
   * READ
   * ========================= */

  async getAll(options: GetEventsDto = {}) {
    const { page = 1, limit = 10, status, eventType } = options;

    const events = await this.prisma.events.findMany({
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { startDate: 'asc' },
      where: {
        // La revisión nunca ve un borrador: es privado de su creador. Con AND, pedir
        // `status=DRAFT` tampoco lo devuelve.
        AND: [
          { status: { not: EventStatus.DRAFT } },
          ...(status !== undefined ? [{ status }] : []),
        ],
        ...(eventType !== undefined && { eventType }),
      },
      include: {
        institution: { select: { timezone: true } },
        groups: {
          select: {
            group: { select: { uid: true, name: true, categoryId: true } },
          },
        },
        photos: {
          where: { photoType: EventPhotoType.HERO },
          select: {
            photoType: true,
            photo: { select: { uid: true, url: true } },
          },
          take: 1,
        },
        createdBy: {
          select: { uid: true, name: true, lastName: true },
        },
      },
    });

    // Lazy complete: marcar como COMPLETED los que ya pasaron
    return this.attachVenues(await Promise.all(events.map((e) => this.lazyComplete(e))));
  }

  // Calendario del dashboard. `own` = eventos de la institución activa (la
  // extensión de tenant filtra sola). `public` = APPROVED de otras galerías,
  // misma exposición que `getUpcoming`, que ya es cross-tenant y sin sesión.
  async getCalendar({ from, to, institutionId }: EventCalendarQuery): Promise<{
    own: CalendarEvent[];
    public: PublicCalendarEvent[];
  }> {
    // `startDate` es un instante real y `from`/`to` también (ISO del cliente, en su hora local): sin ajustes.
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const days = (toDate.getTime() - fromDate.getTime()) / 86_400_000;
    if (Number.isNaN(days) || days < 0 || days > 62) {
      throw new BadRequestException(
        'Invalid range: "to" must be >= "from" and span at most 62 days',
      );
    }

    const inRange = { isActive: true, startDate: { gte: fromDate, lte: toDate } };

    const own = await this.prisma.events.findMany({
      where: {
        ...inRange,
        status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
      },
      select: CALENDAR_EVENT_SELECT,
      orderBy: { startDate: 'asc' },
    });

    // Participación: invitaciones ACCEPTED de la institución activa (la extensión filtra
    // por la institución del grupo invitado).
    const accepted = await this.prisma.eventInvitation.findMany({
      where: { status: InvitationStatus.ACCEPTED },
      select: { eventId: true, group: { select: { name: true } } },
    });
    const groupsByEvent = new Map<string, string[]>();
    for (const a of accepted) {
      groupsByEvent.set(a.eventId, [...(groupsByEvent.get(a.eventId) ?? []), a.group.name]);
    }

    // Sin filtro de tenant a propósito; NO se escribe institutionId en el where
    // (regla 4). Los propios se descartan en memoria por el institutionId del select.
    // Un evento donde participa un grupo de la institución sale también ya COMPLETED;
    // AWAITING_VENUE nunca.
    const others = await runWithoutTenant(() =>
      this.prisma.events.findMany({
        where: {
          ...inRange,
          OR: [
            { status: EventStatus.APPROVED },
            { status: EventStatus.COMPLETED, uid: { in: [...groupsByEvent.keys()] } },
          ],
        },
        select: PUBLIC_CALENDAR_EVENT_SELECT,
        orderBy: { startDate: 'asc' },
      }),
    );

    return {
      own,
      public: others
        .filter((e) => e.institutionId !== institutionId)
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        .map(({ institutionId: _omit, ...rest }) => ({
          ...rest,
          participatingGroups: groupsByEvent.get(rest.uid) ?? [],
        })),
    };
  }

  /**
   * "Mis eventos": los que creó en la institución activa (cualquier estado) y aquellos
   * donde participa un grupo a su cargo, de cualquier institución, salvo borradores.
   * Si está en los dos, gana `organizer`.
   */
  async getMine({ uid, status, page, pageSize }: MineEventsQuery) {
    const myGroups = await this.prisma.groups.findMany({
      where: { profesorId: uid, isActive: true },
      select: { uid: true },
    });
    const myGroupIds = myGroups.map((g) => g.uid);

    const created = await this.prisma.events.findMany({
      where: { createdById: uid, isActive: true },
      select: MINE_EVENT_SELECT,
    });
    // Eventos de otras instituciones: el filtro es explícito (por mis grupos), no por tenant.
    const joined = myGroupIds.length
      ? await runWithoutTenant(() =>
          this.prisma.events.findMany({
            where: {
              isActive: true,
              status: { not: EventStatus.DRAFT },
              groups: { some: { groupId: { in: myGroupIds } } },
            },
            select: MINE_EVENT_SELECT,
          }),
        )
      : [];

    const toItem = (e: (typeof created)[number], role: 'organizer' | 'participant') => {
      const { createdById, groups, photos, ...rest } = e;
      return {
        ...rest,
        coverPhoto: photos[0]?.photo ?? null,
        role,
        participatingGroups: groups
          .filter((g) => myGroupIds.includes(g.group.uid))
          .map((g) => g.group.name),
        myGroupIds: groups.map((g) => g.group.uid).filter((id) => myGroupIds.includes(id)),
        // Solo al organizador: la lista de otros eventos no filtra quién los creó.
        ...(role === 'organizer' && { createdById }),
      };
    };
    const byUid = new Map<string, ReturnType<typeof toItem>>();
    for (const e of joined) byUid.set(e.uid, toItem(e, 'participant'));
    for (const e of created) byUid.set(e.uid, toItem(e, 'organizer'));
    const all = [...byUid.values()];

    const counts = Object.fromEntries(
      Object.values(EventStatus).map((s) => [s, 0]),
    ) as Record<EventStatus, number>;
    for (const e of all) counts[e.status] += 1;

    // Sin fecha primero (borradores), luego la más lejana.
    // ponytail: filtra y pagina en memoria; un docente tiene decenas de eventos. Techo: ~1 000 filas
    // por docente; pasado eso, paginar en la base con una consulta por conjunto.
    const rows = all
      .filter((e) => !status || e.status === status)
      .sort((a, b) =>
        a.startDate && b.startDate
          ? b.startDate.getTime() - a.startDate.getTime()
          : Number(!!a.startDate) - Number(!!b.startDate),
      );

    return {
      items: await this.attachVenues(rows.slice((page - 1) * pageSize, page * pageSize)),
      total: rows.length,
      page,
      pageSize,
      counts,
    };
  }

  /** Historial de estados del evento de la institución activa (404 si es de otra). */
  async getHistory(eventId: string) {
    const event = await this.prisma.events.findFirst({
      where: { uid: eventId },
      select: { uid: true },
    });
    if (!event) throw new NotFoundException('Event not found');

    const changes = await this.prisma.eventStatusChange.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    });
    const userIds = [...new Set(changes.flatMap((c) => (c.byUserId ? [c.byUserId] : [])))];
    const users = userIds.length
      ? await this.prisma.users.findMany({
          where: { uid: { in: userIds } },
          select: { uid: true, name: true, lastName: true },
        })
      : [];
    const byId = new Map(users.map((u) => [u.uid, { name: u.name, lastName: u.lastName }]));
    return changes.map((c) => ({
      from: c.from,
      to: c.to,
      reason: c.reason,
      note: c.note,
      createdAt: c.createdAt,
      by: c.byUserId ? (byId.get(c.byUserId) ?? null) : null,
    }));
  }

  /** Vista previa para el creador: la forma de `getById('public')` en cualquier estado. */
  async getPreview(eventId: string, actor: ActorContext) {
    const event = await this.prisma.events.findFirst({
      where: { uid: eventId, isActive: true },
      include: detailInclude(true),
    });
    if (!event) throw new NotFoundException('Event not found');
    if (event.createdById !== actor.uid) {
      throw new ForbiddenException('Only the creator previews this event');
    }
    return event;
  }

  /**
   * `.ics` de un evento. Sin `actor`: la ruta pública, solo publicados. Con `actor`: el
   * creador o el docente de un grupo participante, en cualquier estado.
   */
  async getIcs(eventId: string, actor?: ActorContext): Promise<{ fileName: string; body: string }> {
    const select = { ...ICS_EVENT_SELECT, createdById: true } as const;
    let event: Prisma.EventsGetPayload<{ select: typeof select }> | null;

    if (!actor) {
      event = await runWithoutTenant(() =>
        this.prisma.events.findFirst({
          where: {
            uid: eventId,
            isActive: true,
            status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
          },
          select,
        }),
      );
    } else {
      event = await this.prisma.events.findFirst({
        where: { uid: eventId, isActive: true },
        select,
      });
      if (event?.createdById !== actor.uid) {
        const mine = await this.prisma.groups.findMany({
          where: { profesorId: actor.uid },
          select: { uid: true },
        });
        const participates = mine.length
          ? await runWithoutTenant(() =>
              this.prisma.groupEvent.findFirst({
                where: { eventId, groupId: { in: mine.map((g) => g.uid) } },
                select: { eventId: true },
              }),
            )
          : null;
        if (!participates) {
          if (event) throw new ForbiddenException('Only the creator or a participant gets this file');
          event = null;
        } else if (!event) {
          event = await runWithoutTenant(() =>
            this.prisma.events.findFirst({ where: { uid: eventId, isActive: true }, select }),
          );
        }
      }
    }

    if (!event) throw new NotFoundException('Event not found');
    if (!event.startDate) throw new BadRequestException('The event has no date yet');
    return {
      fileName: icsFileName(event.name),
      body: toIcs({
        uid: event.uid,
        name: event.name,
        description: event.description,
        startDate: event.startDate,
        endDate: event.endDate,
        location:
          [event.placeName, event.address].filter(Boolean).join(', ') || event.locationUrl,
      }),
    };
  }

  // Público: alimenta la galería sin sesión, ver Event.controller.ts.
  async getUpcoming(options: GetEventsDto = {}) {
    const { page = 1, limit = 10, eventType } = options;

    return runWithoutTenant(() =>
      this.prisma.events.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startDate: 'asc' },
        where: {
          isActive: true,
          status: EventStatus.APPROVED,
          startDate: { gt: new Date() },
          ...(eventType !== undefined && { eventType }),
        },
        select: {
          uid: true,
          name: true,
          description: true,
          eventType: true,
          startDate: true,
          institution: { select: { timezone: true } },
          endDate: true,
          locationKind: true,
          placeName: true,
          address: true,
          groups: {
            select: {
              group: { select: { uid: true, name: true, categoryId: true } },
            },
          },
          photos: {
            where: { photoType: EventPhotoType.HERO },
            select: {
              photoType: true,
              photo: { select: { uid: true, url: true } },
            },
            take: 1,
          },
        },
      }),
    );
  }

  // Público: alimenta la galería sin sesión, ver Event.controller.ts.
  async getPast(options: GetEventsDto = {}) {
    const { page = 1, limit = 10, eventType } = options;

    return runWithoutTenant(() =>
      this.prisma.events.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startDate: 'desc' },
        where: {
          isActive: true,
          status: EventStatus.COMPLETED,
          ...(eventType !== undefined && { eventType }),
        },
        select: {
          uid: true,
          name: true,
          description: true,
          eventType: true,
          startDate: true,
          institution: { select: { timezone: true } },
          endDate: true,
          groups: {
            select: {
              group: { select: { uid: true, name: true, categoryId: true } },
            },
          },
          photos: {
            where: { photoType: EventPhotoType.HERO },
            select: {
              photoType: true,
              photo: { select: { uid: true, url: true } },
            },
            take: 1,
          },
        },
      }),
    );
  }

  /**
   * Para la página de inicio: id, nombre, fecha y foto HERO
   * de los próximos eventos APPROVED.
   * Público: alimenta la galería sin sesión, ver Event.controller.ts.
   */
  async getHome(options: GetEventsDto = {}) {
    const { page = 1, limit = 6 } = options;

    return runWithoutTenant(() =>
      this.prisma.events.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startDate: 'asc' },
        where: {
          isActive: true,
          status: EventStatus.APPROVED,
          startDate: { gt: new Date() },
        },
        select: {
          uid: true,
          name: true,
          eventType: true,
          startDate: true,
          institution: { select: { timezone: true } },
          photos: {
            where: { photoType: EventPhotoType.HERO },
            select: {
              photoType: true,
              photo: { select: { uid: true, url: true } },
            },
            take: 1,
          },
        },
      }),
    );
  }

  // Público: alimenta la galería sin sesión, ver Event.controller.ts.
  // El controlador de `get/:uid` no tiene AuthGuard hoy — la ruta ya era
  // alcanzable por cualquiera antes de la extensión de tenant; envolverla
  // aquí no amplía el acceso, solo evita que la extensión la bloquee con
  // 403. (Distinto de envolver una ruta autenticada, que sí sería un
  // defecto grave: esa ruta exige `AuthGuard`/`TenantGuard`, esta no exige
  // ninguno de los dos.)
  //
  // `invitations` fue removido del `include` (antes exponía el estado de
  // EventInvitation — status pendiente/aceptada/rechazada por grupo — que
  // es coordinación interna, no contenido de galería). Se verificó contra
  // el frontend (UstaGallery) que ningún consumidor de esta respuesta lee
  // `.invitations`; el único uso de "invitations" en el frontend son clases
  // CSS en Invitations.tsx, que llama a un endpoint distinto. El resto del
  // payload (`groups`, `products`, `photos`, `createdBy`) sí se consume
  // desde EventDetail.tsx/EditEvent.tsx y es contenido de galería (nombre
  // de grupos expositores, obras, fotos del evento, nombre del organizador
  // — sin datos de contacto).
  //
  // `scope` decide qué se puede leer:
  //   - 'public': sin sesión y entre instituciones. Solo eventos publicados
  //     (APPROVED o COMPLETED) y activos; antes devolvía también los
  //     pendientes y rechazados de cualquier institución.
  //   - 'manage': la edición del organizador. Sin bypass: la extensión de
  //     tenant acota a la institución activa, y ve cualquier estado, salvo el
  //     borrador de otro creador (404): el borrador es privado. Exige `viewerId`.
  async getById(uid: string, scope: 'public' | 'manage' = 'public', viewerId?: string) {
    if (scope === 'manage' && !viewerId) {
      throw new Error('getById(manage) needs the viewer: a draft is private to its creator');
    }
    // En 'public' envuelve el fetch Y el update condicional de lazyComplete
    // en un único runWithoutTenant: lazyComplete dispara su propio
    // `prisma.events.update` (modelo scoped) cuando el evento está APPROVED
    // y ya pasó su fecha, y ese update queda fuera del bypass si solo se
    // envuelve el fetch inicial.
    const read = async () => {
      const event = await this.prisma.events.findFirst({
        where:
          scope === 'public'
            ? {
                uid,
                isActive: true,
                status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
              }
            : {
                uid,
                OR: [{ status: { not: EventStatus.DRAFT } }, { createdById: viewerId }],
              },
        include: detailInclude(scope === 'public'),
      });

      if (!event) throw new NotFoundException('Event not found');

      // Variable separada para no reasignar `event` y mantener el tipo de Prisma intacto
      return (await this.attachVenues([await this.lazyComplete(event)]))[0];
    };
    return scope === 'public' ? runWithoutTenant(read) : read();
  }

  // Público: alimenta la galería sin sesión, ver Event.controller.ts.
  // `groups: { some: { groupId } }` es una condición anidada sobre GroupEvent/
  // Groups (modelos scoped) que la extensión de tenant NO reescribe — solo
  // intercepta la operación de nivel superior (`events.findMany`). Para este
  // endpoint eso es exactamente lo buscado: un visitante sin sesión debe poder
  // ver los eventos de cualquier grupo de cualquier institución.
  async getByGroup(groupId: string, options: GetEventsDto = {}) {
    const { page = 1, limit = 10 } = options;

    return runWithoutTenant(() =>
      this.prisma.events.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startDate: 'asc' },
        where: {
          isActive: true,
          status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
          groups: { some: { groupId } },
        },
        select: {
          uid: true,
          name: true,
          eventType: true,
          status: true,
          startDate: true,
          institution: { select: { timezone: true } },
          endDate: true,
          photos: {
            where: { photoType: EventPhotoType.HERO },
            select: {
              photoType: true,
              photo: { select: { uid: true, url: true } },
            },
            take: 1,
          },
        },
      }),
    );
  }

  // Público: alimenta el portafolio del artista sin sesión, ver Event.controller.ts.
  // "Participó" = tiene una obra propia expuesta (EventProduct → Products →
  // UserProduct.userId). Deliberadamente NO se usa EventInvitation ACCEPTED del
  // grupo: eso certifica que el grupo participó, no la persona (ver plan
  // 2026-08-22-portafolio-del-artista.md, Tarea 3).
  //
  // El `where`/`select` anidado sobre `products.product.authors` es una condición
  // sobre EventProduct/Products/UserProduct que la extensión de tenant NO reescribe
  // (solo intercepta `events.findMany` de nivel superior). Acá es lo buscado: es un
  // endpoint público y cross-tenant a propósito, por eso va envuelto en
  // runWithoutTenant().
  // Nota: sin anotación explícita de retorno a propósito — `eventType` viene
  // tipado por el enum generado de Prisma (src/generated/prisma), que no es
  // asignable de forma nominal al `EventType` de Event.interface.ts aunque
  // comparten los mismos valores de string. `AuthorEvent` (Event.interface.ts)
  // documenta la forma para el frontend/OpenAPI sin forzar ese choque de tipos.
  async getByAuthor(authorId: string) {
    const events = await runWithoutTenant(() =>
      this.prisma.events.findMany({
        where: {
          isActive: true,
          status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
          products: {
            some: {
              product: {
                authors: { some: { userId: authorId } },
                isActive: true,
                hiddenAt: null,
              },
            },
          },
        },
        orderBy: { startDate: 'desc' },
        select: {
          uid: true,
          name: true,
          eventType: true,
          startDate: true,
          institution: { select: { timezone: true } },
          endDate: true,
          locationKind: true,
          placeName: true,
          address: true,
          locationUrl: true,
          // Solo las obras DEL AUTOR, no todas las del evento.
          products: {
            where: {
              product: {
                authors: { some: { userId: authorId } },
                isActive: true,
                hiddenAt: null,
              },
            },
            select: { product: { select: { uid: true, name: true } } },
          },
        },
      }),
    );

    // worksCount cuenta las obras del autor (el select ya viene filtrado arriba),
    // no todas las del evento — un `_count` acá contaría las ajenas también.
    return events.map((e) => ({
      uid: e.uid,
      name: e.name,
      eventType: e.eventType,
      startDate: e.startDate,
      institution: e.institution,
      endDate: e.endDate,
      locationKind: e.locationKind,
      placeName: e.placeName,
      address: e.address,
      locationUrl: e.locationUrl,
      worksCount: e.products.length,
      works: e.products.map((p) => p.product),
    }));
  }

  /** La lectura de `getByGroup` para el dashboard, sin el bypass de tenant. */
  async getByGroupPrivate(groupId: string, options: GetEventsDto = {}) {
    const { page = 1, limit = 10 } = options;

    return this.prisma.events.findMany({
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { startDate: 'asc' },
      where: {
        isActive: true,
        status: { in: [EventStatus.APPROVED, EventStatus.COMPLETED] },
        groups: { some: { groupId } },
      },
      select: {
        uid: true,
        name: true,
        eventType: true,
        status: true,
        createdById: true, // la tarjeta decide "Editar" con el editor único
        startDate: true,
        institution: { select: { timezone: true } },
        endDate: true,
        photos: {
          where: { photoType: EventPhotoType.HERO },
          select: {
            photoType: true,
            photo: { select: { uid: true, url: true } },
          },
          take: 1,
        },
      },
    });
  }

  /**
   * Obras APPROVED del grupo disponibles para agregar a un evento.
   */
  async getAvailableProducts(groupId: string) {
    return this.prisma.products.findMany({
      where: { groupId, status: 'APPROVED', isActive: true, hiddenAt: null },
      select: {
        uid: true,
        name: true,
        description: true,
        photos: {
          where: { isMain: true },
          select: {
            photo: { select: { uid: true, url: true } },
          },
          take: 1,
        },
        authors: {
          select: {
            isAuthor: true,
            user: { select: { name: true, lastName: true } },
          },
        },
      },
    });
  }

  /* =========================
   * UPDATE
   * ========================= */

  /**
   * Editor único (plan hijo, fila 10): solo quien creó el evento lo edita; el
   * director aprueba, rechaza y cancela, no edita. Otra institución: 404.
   */
  async assertCanEditEvent(eventId: string, actor: ActorContext) {
    const event = await this.prisma.events.findFirst({ where: { uid: eventId } });
    if (!event) {
      // RF-EVE-17-C2: el docente de un grupo que participa desde otra institución ve 403;
      // quien no participa, 404 (no se revela que el evento existe).
      const mine = await this.prisma.groups.findMany({
        where: { profesorId: actor.uid },
        select: { uid: true },
      });
      const participates = mine.length
        ? await runWithoutTenant(() =>
            this.prisma.groupEvent.findFirst({
              where: { eventId, groupId: { in: mine.map((g) => g.uid) } },
              select: { eventId: true },
            }),
          )
        : null;
      if (participates) throw new ForbiddenException('Only the creator edits this event');
      throw new NotFoundException('Event not found');
    }
    if (event.createdById !== actor.uid) {
      throw new ForbiddenException('Only the creator edits this event');
    }
    // Toda escritura sobre un evento pasa por acá: el registro de auditoría lleva su nombre.
    setAuditTarget({ type: 'event', id: event.uid, label: event.name });
    return event;
  }

  async updateEventUseCase(data: UpdateEventUseCase, actor: ActorContext) {
    const { eventId, data: patch } = data;
    const event = await this.assertCanEditEvent(eventId, actor);
    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException('A cancelled event cannot be edited');
    }

    const substantive = substantiveChanged(event, patch);
    let next: EventStatus = event.status;
    let reason: string | null = null;
    if (event.status === EventStatus.REJECTED) {
      next = EventStatus.PENDING;
      reason = 'edit.resubmit';
    } else if (substantive && event.status === EventStatus.COMPLETED) {
      throw new ConflictException('A completed event cannot change its date or place');
    } else if (
      substantive &&
      (event.status === EventStatus.APPROVED ||
        event.status === EventStatus.AWAITING_VENUE)
    ) {
      next = EventStatus.PENDING;
      reason = 'edit.location';
    }

    // El DTO de edición admite un lugar a medias para el borrador; un evento
    // enviado que cambia de lugar tiene que quedar con el lugar completo.
    if (event.status !== EventStatus.DRAFT && patch.locationKind !== undefined) {
      const defined = Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== undefined),
      );
      const missing = missingForSubmit({ ...event, ...defined });
      if (missing.length) {
        throw new BadRequestException({ message: 'The event would be incomplete', missing });
      }
    }

    const kind = patch.locationKind ?? event.locationKind;
    if (substantive && kind === LocationKind.VENUE && (patch.venueId ?? event.venueId)) {
      await this.usableVenue(
        (patch.venueId ?? event.venueId)!,
        patch.startDate ?? event.startDate,
        patch.endDate ?? event.endDate,
      );
    }

    let notice: (() => void) | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (next === event.status) {
        await tx.events.update({ where: { uid: eventId }, data: patch });
      } else {
        assertTransition(event.status, next, 'organizer');
        const { count } = await tx.events.updateMany({
          where: { uid: eventId, status: event.status },
          data: { ...patch, status: next, feedback: null },
        });
        if (count === 0) {
          throw new ConflictException('The event changed its status; reload it');
        }
        await tx.eventStatusChange.create({
          data: {
            eventId,
            institutionId: event.institutionId,
            from: event.status,
            to: next,
            byUserId: actor.uid,
            reason,
          },
        });
        // Fecha, hora o lugar de un evento con espacio: la solicitud viva se cancela (flujo 10.3).
        if (reason === 'edit.location' && event.locationKind === LocationKind.VENUE) {
          notice = await this.cancelLiveBooking(
            tx,
            eventId,
            actor.uid,
            'El organizador cambió la fecha, la hora o el lugar del evento',
          );
        }
      }
      return tx.events.findUniqueOrThrow({
        where: { uid: eventId },
        include: { institution: { select: { timezone: true } } },
      });
    });

    (notice as (() => void) | null)?.();
    // Solo un evento ya publicado tiene participantes organizados con la fecha o el lugar de antes.
    if (event.status === EventStatus.APPROVED && substantive) {
      const dateChanged =
        (updated.startDate?.getTime() ?? null) !== (event.startDate?.getTime() ?? null) ||
        (updated.endDate?.getTime() ?? null) !== (event.endDate?.getTime() ?? null);
      domainEvents.emit('event.updated', { eventId, actorId: actor.uid, dateChanged });
    }
    return updated;
  }

  async updateStatus(data: UpdateEventStatusUseCase) {
    const event = await this.prisma.events.findFirst({
      where: { uid: data.uid },
      select: {
        uid: true,
        status: true,
        institutionId: true,
        locationKind: true,
        venueId: true,
        name: true,
        eventType: true,
        description: true,
        startDate: true,
        endDate: true,
        createdById: true,
      },
    });
    if (!event) throw new NotFoundException('Event not found');
    // AWAITING_VENUE lo pone solo la aprobación de un evento con espacio de otra institución.
    if (data.status === EventStatus.AWAITING_VENUE) {
      throw new ConflictException('AWAITING_VENUE is set by approving an event with a venue');
    }
    assertTransition(event.status, data.status, 'review');
    if (data.status === EventStatus.APPROVED && event.locationKind === LocationKind.VENUE) {
      return this.approveWithVenue({ ...event, venueId: event.venueId! }, data);
    }

    let notice: (() => void) | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.events.updateMany({
        where: { uid: data.uid, status: event.status },
        data: { status: data.status, feedback: data.feedback ?? null },
      });
      if (count === 0) {
        throw new ConflictException('The event changed its status; reload it');
      }
      await tx.eventStatusChange.create({
        data: {
          eventId: data.uid,
          institutionId: event.institutionId,
          from: event.status,
          to: data.status,
          byUserId: data.actorId,
          reason: `review.${data.status.toLowerCase()}`,
          note: data.feedback ?? null,
        },
      });
      if (data.status === EventStatus.CANCELLED && event.locationKind === LocationKind.VENUE) {
        notice = await this.cancelLiveBooking(
          tx,
          data.uid,
          data.actorId,
          data.feedback ?? 'La institución canceló el evento',
        );
      }
      return tx.events.findUniqueOrThrow({
        where: { uid: data.uid },
        include: { institution: { select: { timezone: true } } },
      });
    });
    (notice as (() => void) | null)?.();
    const base = { eventId: data.uid, actorId: data.actorId };
    if (data.status === EventStatus.APPROVED) {
      domainEvents.emit('event.approved', base);
    } else if (data.status === EventStatus.REJECTED) {
      domainEvents.emit('event.rejected', { ...base, feedback: data.feedback });
    } else if (data.status === EventStatus.CANCELLED) {
      domainEvents.emit('event.cancelled', { ...base, feedback: data.feedback });
    }
    return updated;
  }

  /**
   * Aprobar un evento con espacio (operación 2). Propio: reserva aceptada y evento
   * `APPROVED` de una vez, bajo `FOR UPDATE` del espacio. De otra institución: evento
   * `AWAITING_VENUE` y solicitud `PENDING` en el tenant del espacio.
   */
  private async approveWithVenue(
    event: {
      uid: string;
      institutionId: string;
      venueId: string;
      name: string;
      eventType: Prisma.EventsGetPayload<object>['eventType'];
      description: string | null;
      startDate: Date | null;
      endDate: Date | null;
      createdById: string;
    },
    data: UpdateEventStatusUseCase,
  ) {
    const { startDate, endDate } = event;
    if (!startDate || !endDate) throw new BadRequestException('The event needs start and end dates');
    const venue = await this.usableVenue(event.venueId, startDate, endDate);
    const own = venue.institutionId === event.institutionId;
    const to = own ? EventStatus.APPROVED : EventStatus.AWAITING_VENUE;

    const [user, cred] = await Promise.all([
      this.prisma.users.findUnique({
        where: { uid: event.createdById },
        select: { name: true, lastName: true, telNumber: true },
      }),
      this.prisma.credentials.findUnique({ where: { uid: event.createdById }, select: { mail: true } }),
    ]);
    const now = new Date();

    let bookingId = '';
    const updated = await this.prisma
      .$transaction(async (tx) => {
        if (own) {
          await tx.$queryRaw`SELECT "uid" FROM "Venue" WHERE "uid" = ${venue.uid}::uuid FOR UPDATE`;
          if (await hasVenueConflict(tx, venue.uid, startDate, endDate)) {
            throw new ConflictException('La franja ya está ocupada por otra solicitud o un bloqueo');
          }
        }
        const { count } = await tx.events.updateMany({
          where: { uid: event.uid, status: EventStatus.PENDING },
          data: { status: to, feedback: data.feedback ?? null },
        });
        if (count === 0) throw new ConflictException('The event changed its status; reload it');
        await tx.eventStatusChange.create({
          data: {
            eventId: event.uid,
            institutionId: event.institutionId,
            from: EventStatus.PENDING,
            to,
            byUserId: data.actorId,
            reason: `review.${to.toLowerCase()}`,
            note: data.feedback ?? null,
          },
        });
        const booking = await runAsTenant(venue.institutionId, () =>
          tx.venueBooking.create({
            data: {
              institutionId: venue.institutionId,
              venueId: venue.uid,
              requesterId: event.createdById,
              eventId: event.uid,
              title: event.name,
              activityType: event.eventType,
              description: event.description ?? '',
              startsAt: startDate,
              endsAt: endDate,
              contactName: `${user?.name ?? ''} ${user?.lastName ?? ''}`.trim().slice(0, 80),
              contactEmail: cred?.mail ?? '',
              // Sin teléfono: aprobar no se bloquea por un dato del organizador.
              contactPhone: user?.telNumber ?? '',
              status: own ? 'ACCEPTED' : 'PENDING',
              respondedAt: own ? now : null,
            },
            select: { uid: true },
          }),
        );
        bookingId = booking.uid;
        return tx.events.findUniqueOrThrow({
          where: { uid: event.uid },
          include: { institution: { select: { timezone: true } } },
        });
      })
      .catch((e: unknown) => {
        if (isOverlapViolation(e)) throw new ConflictException('La franja ya está ocupada');
        throw e;
      });

    if (own) {
      domainEvents.emit('event.approved', { eventId: event.uid, actorId: data.actorId });
    } else {
      // `event.approved` sale cuando el espacio acepta.
      domainEvents.emit(
        'venue.booking_requested',
        { bookingId, actorId: event.createdById },
        venue.institutionId,
      );
    }
    return updated;
  }

  /** El creador retira la solicitud al espacio: el evento vuelve a PENDING. */
  async withdrawVenueRequest(eventId: string, actor: ActorContext) {
    const event = await this.assertCanEditEvent(eventId, actor);
    if (event.status !== EventStatus.AWAITING_VENUE) {
      throw new ConflictException('Only an event awaiting a venue can withdraw its request');
    }
    const notice = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.events.updateMany({
        where: { uid: eventId, status: EventStatus.AWAITING_VENUE },
        data: { status: EventStatus.PENDING, feedback: null },
      });
      if (count === 0) throw new ConflictException('The event changed its status; reload it');
      await tx.eventStatusChange.create({
        data: {
          eventId,
          institutionId: event.institutionId,
          from: EventStatus.AWAITING_VENUE,
          to: EventStatus.PENDING,
          byUserId: actor.uid,
          reason: 'venue.withdrawn',
        },
      });
      return this.cancelLiveBooking(tx, eventId, actor.uid, 'El organizador retiró la solicitud');
    });
    notice?.();
    return { uid: eventId, status: EventStatus.PENDING };
  }

  async deactivate(uid: string, actorId: string) {
    const event = await this.prisma.events.findUnique({ where: { uid } });
    if (!event) throw new NotFoundException('Event not found');

    const updated = await this.prisma.events.update({
      where: { uid },
      data: { isActive: false },
      include: { institution: { select: { timezone: true } } },
    });
    if (event.isActive) domainEvents.emit('event.cancelled', { eventId: uid, actorId });
    return updated;
  }

  /**
   * `PUT /events/:uid/draft-participants`: reemplaza grupos, invitaciones y obras de un
   * borrador con las mismas reglas que al crear. Un borrador no ha avisado a nadie, así que
   * borrar y volver a crear no deja invitaciones ni avisos colgando.
   */
  async setDraftParticipants(
    eventId: string,
    groupIds: string[],
    productIds: string[],
    actor: ActorContext,
  ): Promise<{ uid: string }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    if (event.status !== EventStatus.DRAFT) {
      throw new ConflictException('Only a draft changes its groups here');
    }
    const { direct, invited } = await this.resolveGroups(groupIds, event.institutionId, actor.uid);
    const products = [...new Set(productIds)];
    if (products.length) {
      const valid = await this.prisma.products.count({
        where: { uid: { in: products }, groupId: { in: direct }, status: 'APPROVED', isActive: true, hiddenAt: null },
      });
      if (valid !== products.length) {
        throw new BadRequestException('Some products are not APPROVED or are not from the groups you lead');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.groupEvent.deleteMany({ where: { eventId } });
      await tx.eventProduct.deleteMany({ where: { eventId } });
      await runWithoutTenant(() => tx.eventInvitation.deleteMany({ where: { eventId } }));
      if (direct.length) {
        await tx.groupEvent.createMany({ data: direct.map((groupId) => ({ groupId, eventId })) });
      }
      if (products.length) {
        await tx.eventProduct.createMany({ data: products.map((productId) => ({ productId, eventId })) });
      }
      for (const group of invited) {
        await runAsTenant(group.institutionId, () =>
          tx.eventInvitation.create({ data: { eventId, groupId: group.uid, institutionId: group.institutionId } }),
        );
      }
    });
    return { uid: eventId };
  }

  /* =========================
   * PRODUCTS DEL EVENTO
   * ========================= */

  /** `PUT /events/:uid/products`: las obras del grupo que manda el cuerpo. */
  async updateEventProducts(
    data: UpdateEventProductsUseCase,
    actor: ActorContext,
  ): Promise<{ uid: string }> {
    return this.updateGroupProducts(data.eventId, data.requestingGroupId, data.productIds, actor);
  }

  /**
   * Reemplaza SOLO las obras de un grupo dentro del evento; las de los demás no se tocan.
   * Las obras son de forma: no cambian el estado del evento.
   *
   * Autoriza el docente a cargo del grupo o, si el grupo entró directo (sin invitación),
   * el creador del evento. El grupo se lee con la extensión: solo existe para quien está
   * en su institución, que es donde viven sus obras. El evento puede ser de otra
   * institución (el grupo aceptó una invitación), por eso se lee sin filtro de tenant.
   * Las filas de `EventProduct` son un puente: las autoriza `GroupEvent`, no un tenant.
   */
  async updateGroupProducts(
    eventId: string,
    groupId: string,
    productIds: string[],
    actor: ActorContext,
  ): Promise<{ uid: string }> {
    const event = await runWithoutTenant(() =>
      this.prisma.events.findFirst({
        where: { uid: eventId, isActive: true },
        select: { uid: true, status: true, createdById: true },
      }),
    );
    if (!event) throw new NotFoundException('Event not found');

    const group = await this.prisma.groups.findFirst({
      where: { uid: groupId },
      select: { uid: true, profesorId: true },
    });
    if (!group) throw new NotFoundException('Group not found');

    if (group.profesorId !== actor.uid) {
      const isCreatorOfDirectGroup =
        event.createdById === actor.uid &&
        !(await this.prisma.eventInvitation.findFirst({
          where: { eventId, groupId },
          select: { uid: true },
        }));
      if (!isCreatorOfDirectGroup) {
        throw new ForbiddenException('Only the teacher in charge of the group chooses its works');
      }
    }

    const joined = await this.prisma.groupEvent.findFirst({ where: { eventId, groupId } });
    if (!joined) throw new NotFoundException('Group not found in event');

    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException('Cannot edit products of a cancelled event');
    }

    const unique = [...new Set(productIds)];
    if (unique.length) {
      const validProducts = await this.prisma.products.findMany({
        where: {
          uid: { in: unique },
          groupId,
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
        },
        select: { uid: true },
      });
      if (validProducts.length !== unique.length) {
        throw new BadRequestException(
          'Some products are not APPROVED or do not belong to the group',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.eventProduct.deleteMany({ where: { eventId, product: { groupId } } });
      if (unique.length) {
        await tx.eventProduct.createMany({
          data: unique.map((productId) => ({ productId, eventId })),
          skipDuplicates: true,
        });
      }
      return { uid: eventId };
    });
  }

  /* =========================
   * FOTOS DEL EVENTO
   * ========================= */

  async addPhoto(data: AddEventPhotoUseCase, actor: ActorContext) {
    const { eventId, images } = data;

    const event = await this.assertCanEditEvent(eventId, actor);

    /**
     * FASE 1️⃣ — Crear imágenes (fuera de transacción)
     */
    const photoResults: { uid: string; photoType: EventPhotoType }[] = [];

    const savePhotos = async (
      images: {
        base64: string;
        name: string;
        folder: string;
        photoType: EventPhotoType;
      }[],
    ) => {
      for (const image of images) {
        const photo = await this.photosService.createPhotoUseCase({
          base64: image.base64,
          name: `${image.photoType}_${event.name}`,
          folder: image.folder,
        });

        photoResults.push({
          uid: photo.uid,
          photoType: image.photoType,
        });
      }
    };

    /**
     * FASE 2️⃣ — Transacción
     */
    return this.prisma.$transaction(async (tx) => {
      // 1️⃣ Subir fotos
      await savePhotos(images);

      // 2️⃣ Si hay HERO nueva, degradar la anterior
      const hasHero = photoResults.some(
        (p) => p.photoType === EventPhotoType.HERO,
      );
      if (hasHero) {
        await tx.eventPhoto.updateMany({
          where: { eventId, photoType: EventPhotoType.HERO },
          data: { photoType: EventPhotoType.PROMO },
        });
      }

      // 3️⃣ Crear vínculos
      await tx.eventPhoto.createMany({
        data: photoResults.map((photo) => ({
          eventId,
          photoId: photo.uid,
          photoType: photo.photoType,
        })),
      });

      return {
        photos: photoResults.map((p) => ({
          uid: p.uid,
          photoType: p.photoType,
        })),
      };
    });
  }

  async removePhoto(eventId: string, photoId: string, actor: ActorContext) {
    // EventPhoto no tiene institutionId propio: se valida el evento primero
    // (scoped) para no permitir borrar la foto de un evento de otra institución.
    await this.assertCanEditEvent(eventId, actor);

    const eventPhoto = await this.prisma.eventPhoto.findFirst({
      where: { eventId, photoId },
    });

    if (!eventPhoto)
      throw new NotFoundException('Photo not found in this event');

    await this.prisma.eventPhoto.delete({
      where: { uid: eventPhoto.uid },
    });

    return await this.photosService.deletePhotoUseCase(photoId);
  }

  /**
   * Cambia el tipo de una foto del evento. HERO es única por evento: si la
   * nueva es HERO, la anterior baja a PROMO (mismo invariante que addPhoto).
   */
  async updatePhotoType(
    eventId: string,
    photoId: string,
    photoType: EventPhotoType,
    actor: ActorContext,
  ) {
    await this.assertCanEditEvent(eventId, actor);

    const eventPhoto = await this.prisma.eventPhoto.findFirst({
      where: { eventId, photoId },
    });
    if (!eventPhoto)
      throw new NotFoundException('Photo not found in this event');

    return this.prisma.$transaction(async (tx) => {
      if (photoType === EventPhotoType.HERO) {
        await tx.eventPhoto.updateMany({
          where: { eventId, photoType: EventPhotoType.HERO, NOT: { uid: eventPhoto.uid } },
          data: { photoType: EventPhotoType.PROMO },
        });
      }
      return tx.eventPhoto.update({
        where: { uid: eventPhoto.uid },
        data: { photoType },
      });
    });
  }

  /* =========================
   * BUSCAR GRUPOS PARA INVITAR
   * ========================= */

  /**
   * `own`: grupos activos de la institución activa (la extensión filtra).
   * `others`: grupos de las demás que aceptan invitaciones, con `runWithoutTenant` y
   * filtro explícito (la lectura es el propósito del endpoint). Solo expone nombre,
   * categoría, institución y cuántas obras aprobadas tiene: nunca datos del docente.
   */
  async searchGroups(query: SearchGroupsUseCase) {
    const { scope, q, city, institutionId, activeInstitutionId } = query;
    const page = query.page ?? 1;
    const base: Prisma.GroupsWhereInput = {
      isActive: true,
      ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}),
    };
    const paging = {
      orderBy: { name: 'asc' } as const,
      skip: (page - 1) * GROUP_SEARCH_PAGE_SIZE,
      take: GROUP_SEARCH_PAGE_SIZE,
      select: GROUP_SEARCH_SELECT,
    };

    const read = async (where: Prisma.GroupsWhereInput) => {
      const [rows, total] = await Promise.all([
        this.prisma.groups.findMany({ where, ...paging }),
        this.prisma.groups.count({ where }),
      ]);
      return {
        items: rows.map(({ groupCategory, institution, _count, ...g }) => ({
          ...g,
          category: groupCategory,
          institution,
          approvedProducts: _count.products,
        })),
        total,
        page,
        pageSize: GROUP_SEARCH_PAGE_SIZE,
      };
    };

    if (scope === 'own') return read(base);

    return runWithoutTenant(() =>
      read({
        ...base,
        acceptsExternalInvites: true,
        institutionId: {
          not: activeInstitutionId,
          ...(institutionId ? { equals: institutionId } : {}),
        },
        ...(city ? { institution: { city: { equals: city.trim(), mode: 'insensitive' } } } : {}),
      }),
    );
  }

  /* =========================
   * INVITACIONES
   * ========================= */

  /**
   * El grupo a invitar, leído sin filtro de tenant (solo lectura, diseño § 6 op. 4):
   * de la institución del evento o de otra que acepta invitaciones externas.
   */
  private async invitableGroup(groupId: string, eventInstitutionId: string) {
    const group = await runWithoutTenant(() =>
      this.prisma.groups.findUnique({
        where: { uid: groupId },
        select: { uid: true, isActive: true, acceptsExternalInvites: true, institutionId: true },
      }),
    );
    if (!group || !group.isActive) throw new NotFoundException('Group not found');
    if (group.institutionId !== eventInstitutionId && !group.acceptsExternalInvites) {
      throw new ForbiddenException(
        'This group does not accept invitations from other institutions',
      );
    }
    return group;
  }

  async sendInvitation(eventId: string, groupId: string, actor: ActorContext) {
    const event = await this.assertCanEditEvent(eventId, actor);

    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException(
        'Cannot invite groups to a cancelled event',
      );
    }

    const group = await this.invitableGroup(groupId, event.institutionId);

    // Verificar que el grupo no esté ya vinculado directamente
    const alreadyJoined = await this.prisma.groupEvent.findFirst({
      where: { eventId, groupId },
    });

    if (alreadyJoined) {
      throw new BadRequestException(
        'This group is already participating in the event',
      );
    }

    // La invitación vive en el tenant del GRUPO, no en el de quien invita.
    const invitation = await runAsTenant(group.institutionId, () =>
      this.prisma.eventInvitation.upsert({
        where: { eventId_groupId: { eventId, groupId } },
        update: { status: InvitationStatus.PENDING, respondedAt: null, remindedAt: null },
        create: { eventId, groupId, institutionId: group.institutionId },
      }),
    );
    if (event.status !== EventStatus.DRAFT) {
      this.emitInTenant(group.institutionId, () =>
        domainEvents.emit('event.group_invited', { eventId, groupId, actorId: actor.uid }),
      );
    }
    return invitation;
  }

  /**
   * Invitaciones pendientes del profesor autenticado, en la institución activa
   * (la extensión filtra `EventInvitation` por el tenant del grupo). El evento llega por
   * el `include` y cruza tenants a propósito: el docente ve lo que lo invitaron a ver.
   */
  /**
   * Contador del sidebar (`GET /pending-counts`). Mismo filtro que
   * `getPendingInvitations`, con `count`.
   */
  async countPendingInvitations(profesorId: string): Promise<number> {
    const groups = await this.prisma.groups.findMany({
      where: { profesorId },
      select: { uid: true },
    });
    if (!groups.length) return 0;
    return this.prisma.eventInvitation.count({
      where: {
        status: InvitationStatus.PENDING,
        groupId: { in: groups.map((g) => g.uid) },
        event: {
          isActive: true,
          status: { notIn: [EventStatus.CANCELLED, EventStatus.COMPLETED, EventStatus.DRAFT] },
        },
      },
    });
  }

  /** Contador del sidebar: eventos de la institución activa por revisar. */
  countPendingReview(): Promise<number> {
    return this.prisma.events.count({ where: { status: EventStatus.PENDING } });
  }

  async getPendingInvitations(profesorId: string) {
    // El filtro `group: { profesorId }` es una condición anidada que la extensión NO
    // reescribe. Groups sí está scoped: resolver los grupos primero acota al docente.
    const groups = await this.prisma.groups.findMany({
      where: { profesorId },
      select: { uid: true },
    });
    if (!groups.length) return [];

    const rows = await this.prisma.eventInvitation.findMany({
      where: {
        status: InvitationStatus.PENDING,
        groupId: { in: groups.map((g) => g.uid) },
        // Una invitación a un evento que ya no se puede responder no se ofrece.
        event: {
          isActive: true,
          status: { notIn: [EventStatus.CANCELLED, EventStatus.COMPLETED, EventStatus.DRAFT] },
        },
      },
      include: {
        event: {
          select: {
            uid: true,
            name: true,
            eventType: true,
            startDate: true,
            locationKind: true,
            placeName: true,
            address: true,
            institutionId: true,
            institution: { select: { name: true, timezone: true } },
            photos: {
              where: { photoType: EventPhotoType.HERO },
              select: {
                photoType: true,
                photo: { select: { uid: true, url: true } },
              },
              take: 1,
            },
          },
        },
        group: { select: { uid: true, name: true, categoryId: true } },
      },
    });

    return rows.map(({ event: { institutionId, ...event }, ...invitation }) => ({
      ...invitation,
      event,
      fromOtherInstitution: institutionId !== invitation.institutionId,
    }));
  }

  /**
   * Acepta o rechaza. La invitación se lee con la extensión (tenant del grupo) y exige
   * ser el docente a cargo. Aceptar crea `GroupEvent` y `EventProduct`, que son
   * puentes: los autoriza la invitación aceptada, no un tenant.
   */
  async respondInvitation(data: RespondEventInvitationUseCase) {
    const invitation = await this.prisma.eventInvitation.findUnique({
      where: { uid: data.invitationId },
      include: { group: { select: { profesorId: true } } },
    });
    if (!invitation) throw new NotFoundException('Invitation not found');

    if (invitation.group.profesorId !== data.actorId) {
      throw new ForbiddenException('Only the teacher in charge of the group answers its invitations');
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(
        'This invitation has already been responded',
      );
    }

    // El evento es de otra institución: lectura sin filtro de tenant, solo para validarlo.
    const event = await runWithoutTenant(() =>
      this.prisma.events.findFirst({
        where: {
          uid: invitation.eventId,
          isActive: true,
          status: { notIn: [EventStatus.CANCELLED, EventStatus.COMPLETED, EventStatus.DRAFT] },
        },
        select: { uid: true, institutionId: true },
      }),
    );
    // Un borrador todavía no se ofrece: 409 igual que uno cerrado.
    if (!event) throw new ConflictException('The event is closed to invitations');

    const accepted = data.status === InvitationStatus.ACCEPTED;
    const productIds = accepted ? [...new Set(data.productIds ?? [])] : [];
    if (productIds.length) {
      const valid = await this.prisma.products.findMany({
        where: {
          uid: { in: productIds },
          groupId: invitation.groupId,
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
        },
        select: { uid: true },
      });
      if (valid.length !== productIds.length) {
        throw new BadRequestException(
          'Some products are not APPROVED or do not belong to the group',
        );
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.eventInvitation.updateMany({
        where: { uid: data.invitationId, status: InvitationStatus.PENDING },
        data: { status: data.status, respondedAt: new Date() },
      });
      if (count === 0) {
        throw new BadRequestException('This invitation has already been responded');
      }

      if (accepted) {
        await tx.groupEvent.createMany({
          data: [{ groupId: invitation.groupId, eventId: invitation.eventId }],
          skipDuplicates: true,
        });
        if (productIds.length) {
          await tx.eventProduct.createMany({
            data: productIds.map((productId) => ({ productId, eventId: invitation.eventId })),
            skipDuplicates: true,
          });
        }
      }
      return tx.eventInvitation.findUniqueOrThrow({ where: { uid: data.invitationId } });
    });

    const ref = { eventId: invitation.eventId, actorId: data.actorId };
    // La responde alguien de la institución del grupo; la recibe el organizador, que es de
    // la del evento: el aviso se archiva en la del organizador.
    domainEvents.emit(
      'event.invitation_answered',
      { ...ref, groupId: invitation.groupId, accepted },
      event.institutionId,
    );
    if (accepted) {
      domainEvents.emit('event.group_joined', { ...ref, groupIds: [invitation.groupId] });
      if (event.institutionId !== invitation.institutionId) {
        this.emitInTenant(invitation.institutionId, () =>
          domainEvents.emit('event.group_joined_external', {
            ...ref,
            groupId: invitation.groupId,
          }),
        );
      }
    }
    return result;
  }

  /**
   * Invitaciones de un evento, para su creador. Lee el evento con la extensión y después
   * `EventInvitation` sin filtro de tenant, por `eventId` (diseño § 6, operación 5): las
   * invitaciones viven en el tenant de cada grupo.
   */
  async getEventInvitations(eventId: string, actor: ActorContext) {
    await this.assertCanEditEvent(eventId, actor);

    const [invitations, eventProducts] = await Promise.all([
      runWithoutTenant(() =>
        this.prisma.eventInvitation.findMany({
          where: { eventId },
          orderBy: { sentAt: 'asc' },
          select: {
            uid: true,
            status: true,
            sentAt: true,
            respondedAt: true,
            remindedAt: true,
            group: {
              select: {
                uid: true,
                name: true,
                institution: { select: { name: true, slug: true, city: true } },
              },
            },
          },
        }),
      ),
      // Puente: se llega por el evento, ya verificado.
      this.prisma.eventProduct.findMany({
        where: { eventId },
        select: { product: { select: { groupId: true } } },
      }),
    ]);

    const perGroup = new Map<string, number>();
    for (const { product } of eventProducts) {
      perGroup.set(product.groupId, (perGroup.get(product.groupId) ?? 0) + 1);
    }
    return invitations.map(({ group, ...invitation }) => ({
      ...invitation,
      group: { uid: group.uid, name: group.name },
      institution: group.institution,
      productsCount: perGroup.get(group.uid) ?? 0,
    }));
  }

  /**
   * Recuerda una invitación pendiente, una vez por día calendario en la zona de la
   * institución del evento (429 la segunda vez). Escribe en el tenant del grupo.
   */
  async remindInvitation(
    eventId: string,
    groupId: string,
    actor: ActorContext,
  ): Promise<{ remindedAt: Date }> {
    const event = await this.assertCanEditEvent(eventId, actor);
    if (event.status === EventStatus.CANCELLED || event.status === EventStatus.COMPLETED) {
      throw new BadRequestException('Cannot remind invitations of a closed event');
    }
    if (event.status === EventStatus.DRAFT) {
      throw new ConflictException('A draft has no invitations to remind');
    }

    const invitation = await runWithoutTenant(() =>
      this.prisma.eventInvitation.findFirst({ where: { eventId, groupId } }),
    );
    if (!invitation) throw new NotFoundException('Invitation not found');
    if (invitation.status !== InvitationStatus.PENDING) {
      throw new ConflictException('Only a pending invitation can be reminded');
    }

    const { timezone } = await this.prisma.institution.findUniqueOrThrow({
      where: { uid: event.institutionId },
      select: { timezone: true },
    });
    const now = new Date();
    if (invitation.remindedAt && todayIn(timezone, invitation.remindedAt) === todayIn(timezone, now)) {
      throw new HttpException(
        'This invitation was already reminded today',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Condicionado al estado y al `remindedAt` leídos: dos recordatorios a la vez, uno gana.
    const { count } = await runAsTenant(invitation.institutionId, () =>
      this.prisma.eventInvitation.updateMany({
        where: {
          uid: invitation.uid,
          status: InvitationStatus.PENDING,
          remindedAt: invitation.remindedAt,
        },
        data: { remindedAt: now },
      }),
    );
    if (count === 0) {
      throw new ConflictException('The invitation changed; reload it');
    }
    this.emitInTenant(invitation.institutionId, () =>
      domainEvents.emit('event.invitation_reminded', { eventId, groupId, actorId: actor.uid }),
    );
    return { remindedAt: now };
  }

  /**
   * Saca un grupo del evento: `GroupEvent`, sus obras y su invitación, si existe, que vive
   * en el tenant del grupo (`runAsTenant`). Sirve a "quitar" y a "revocar".
   */
  private async detachGroup(eventId: string, groupId: string, actor: ActorContext) {
    // GroupEvent no tiene institutionId propio: se valida el evento primero
    // (scoped) para que un eventId de otra institución no pueda usarse para
    // desvincular un grupo.
    const event = await this.assertCanEditEvent(eventId, actor);

    const groupEvent = await this.prisma.groupEvent.findFirst({
      where: { eventId, groupId },
    });
    const invitation = await runWithoutTenant(() =>
      this.prisma.eventInvitation.findFirst({ where: { eventId, groupId } }),
    );
    if (!groupEvent && !invitation) throw new NotFoundException('Group not found in event');

    await this.prisma.$transaction(async (tx) => {
      await tx.groupEvent.deleteMany({ where: { eventId, groupId } });
      await tx.eventProduct.deleteMany({ where: { eventId, product: { groupId } } });
      if (invitation) {
        await runAsTenant(invitation.institutionId, () =>
          tx.eventInvitation.deleteMany({ where: { uid: invitation.uid } }),
        );
      }
    });

    // Quien participaba se entera en el tenant de su grupo. Un borrador no es visible
    // para nadie: no hay nada que avisar.
    if (groupEvent && event.status !== EventStatus.DRAFT) {
      this.emitInTenant(invitation?.institutionId ?? event.institutionId, () =>
        domainEvents.emit('event.group_removed', { eventId, groupId, actorId: actor.uid }),
      );
    }
  }

  async removeGroupFromEvent(
    eventId: string,
    groupId: string,
    actor: ActorContext,
  ): Promise<{ removed: boolean }> {
    await this.detachGroup(eventId, groupId, actor);
    return { removed: true };
  }

  async revokeInvitation(
    eventId: string,
    groupId: string,
    actor: ActorContext,
  ): Promise<{ revoked: boolean }> {
    await this.detachGroup(eventId, groupId, actor);
    return { revoked: true };
  }
}
