import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import {
  CreateEventUseCase,
  UpdateEventUseCase,
  UpdateEventStatusUseCase,
  UpdateEventProductsUseCase,
  AddEventPhotoUseCase,
  RespondEventInvitationUseCase,
  EventCalendarQuery,
  EventStatus,
  EventPhotoType,
  InvitationStatus,
} from './Event.interface';
import { GetEventsDto } from './Event.dto';
import type { Prisma } from 'src/generated/prisma/client';
import type { ActorContext } from 'src/interface/jwtPayload';
import { can } from 'src/permissions/permissions';
import { domainEvents } from 'src/events/domain-events';

const CALENDAR_EVENT_SELECT = {
  uid: true,
  name: true,
  eventType: true,
  startDate: true,
  endDate: true,
  isVirtual: true,
  locationUrl: true,
  institution: { select: { timezone: true } },
} as const;

const PUBLIC_CALENDAR_EVENT_SELECT = {
  ...CALENDAR_EVENT_SELECT,
  institutionId: true,
  institution: { select: { name: true, timezone: true } },
} as const;

type CalendarEvent = Prisma.EventsGetPayload<{
  select: typeof CALENDAR_EVENT_SELECT;
}>;
type PublicCalendarEvent = Omit<
  Prisma.EventsGetPayload<{ select: typeof PUBLIC_CALENDAR_EVENT_SELECT }>,
  'institutionId'
>;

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
  status: string;
  startDate: Date;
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
    if (event.status === EventStatus.APPROVED && event.startDate < new Date()) {
      await this.prisma.events.update({
        where: { uid: event.uid },
        data: { status: EventStatus.COMPLETED },
      });
      return { ...event, status: EventStatus.COMPLETED } as T;
    }
    return event;
  }

  /* =========================
   * CREATE
   * ========================= */

  async createEventUseCase(data: CreateEventUseCase): Promise<{ uid: string }> {
    const { event, groupIds, productIds, coverPhoto } = data;

    // FASE 0️⃣ — Validar que los grupos y obras pertenecen a la institución activa.
    // GroupEvent/EventProduct son tablas puente sin institutionId propio: si no se
    // valida acá, groupIds/productIds de otra institución quedarían vinculados
    // directamente al evento sin pasar por invitación.
    if (groupIds?.length) {
      const validGroups = await this.prisma.groups.findMany({
        where: { uid: { in: groupIds } },
        select: { uid: true },
      });
      if (validGroups.length !== new Set(groupIds).size) {
        throw new BadRequestException(
          'Some groups do not exist or do not belong to this institution',
        );
      }
    }

    if (productIds?.length) {
      const validProducts = await this.prisma.products.findMany({
        where: {
          uid: { in: productIds },
          groupId: { in: groupIds ?? [] },
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
        },
        select: { uid: true },
      });
      if (validProducts.length !== new Set(productIds).size) {
        throw new BadRequestException(
          'Some products are not APPROVED or do not belong to the given groups',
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
    const created = await this.prisma.$transaction(async (tx) => {
      // 1️⃣ Crear el evento
      const createdEvent = await tx.events.create({
        data: event,
        select: { uid: true },
      });

      // 2️⃣ Vincular grupos del director directamente (sin invitación)
      if (groupIds?.length) {
        await tx.groupEvent.createMany({
          data: groupIds.map((groupId) => ({
            groupId,
            eventId: createdEvent.uid,
          })),
          skipDuplicates: true,
        });
      }

      // 3️⃣ Vincular obras (solo APPROVED del grupo del director)
      if (productIds?.length) {
        await tx.eventProduct.createMany({
          data: productIds.map((productId) => ({
            productId,
            eventId: createdEvent.uid,
          })),
          skipDuplicates: true,
        });
      }

      // 4️⃣ Vincular foto de portada (HERO)
      if (coverPhotoId) {
        await tx.eventPhoto.create({
          data: {
            eventId: createdEvent.uid,
            photoId: coverPhotoId,
            photoType: EventPhotoType.HERO,
          },
        });
      }

      return { uid: createdEvent.uid };
    });

    // Después del commit: el listener lee el evento ya creado.
    const actorId = event.createdById;
    domainEvents.emit('event.proposed', { eventId: created.uid, actorId });
    if (groupIds?.length) {
      domainEvents.emit('event.group_joined', { eventId: created.uid, groupIds, actorId });
    }
    return created;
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
        ...(status !== undefined && { status }),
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
    return Promise.all(events.map((e) => this.lazyComplete(e)));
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

    // Sin filtro de tenant a propósito; NO se escribe institutionId en el where
    // (regla 4). Los propios se descartan en memoria por el institutionId del select.
    const others = await runWithoutTenant(() =>
      this.prisma.events.findMany({
        where: { ...inRange, status: EventStatus.APPROVED },
        select: PUBLIC_CALENDAR_EVENT_SELECT,
        orderBy: { startDate: 'asc' },
      }),
    );

    return {
      own,
      public: others
        .filter((e) => e.institutionId !== institutionId)
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        .map(({ institutionId: _omit, ...rest }) => rest),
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
          isVirtual: true,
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
  // `scope` decide qué se puede leer (AB#272):
  //   - 'public': sin sesión y entre instituciones. Solo eventos publicados
  //     (APPROVED o COMPLETED) y activos; antes devolvía también los
  //     pendientes y rechazados de cualquier institución.
  //   - 'manage': la edición del organizador. Sin bypass: la extensión de
  //     tenant acota a la institución activa, y ve cualquier estado.
  async getById(uid: string, scope: 'public' | 'manage' = 'public') {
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
            : { uid },
        include: {
          institution: { select: { timezone: true } },
          groups: {
            select: {
              group: { select: { uid: true, name: true, categoryId: true } },
            },
          },
          products: {
            // Una obra oculta o dada de baja por moderación (AB#64) no se
            // muestra en el evento publicado.
            ...(scope === 'public' && {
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
        },
      });

      if (!event) throw new NotFoundException('Event not found');

      // Variable separada para no reasignar `event` y mantener el tipo de Prisma intacto
      return this.lazyComplete(event);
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
          isVirtual: true,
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
      isVirtual: e.isVirtual,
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
   * Editar un evento (AB#546): solo su creador o quien revisa eventos (el
   * director). Antes cualquier docente editaba el evento de otro. Afuera es
   * 404, igual que un evento de otra institución.
   */
  async assertCanEditEvent(eventId: string, actor: ActorContext) {
    const event = await this.prisma.events.findFirst({
      where: {
        uid: eventId,
        ...(!can(actor.contextRole, 'events.review') && {
          createdById: actor.uid,
        }),
      },
    });
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  async updateEventUseCase(data: UpdateEventUseCase, actor: ActorContext) {
    const { eventId, data: updateData } = data;

    const event = await this.assertCanEditEvent(eventId, actor);

    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException('A cancelled event cannot be edited');
    }

    const updated = await this.prisma.events.update({
      where: { uid: eventId },
      data: {
        ...updateData,
        // Cualquier edición vuelve a PENDING y limpia el feedback anterior
        status: EventStatus.PENDING,
        feedback: null,
      },
      include: { institution: { select: { timezone: true } } },
    });

    // Solo un evento ya publicado tiene participantes que pueden haberse
    // organizado con la fecha, el lugar o la modalidad de antes.
    if (event.status === EventStatus.APPROVED) {
      const dateChanged =
        updated.startDate.getTime() !== event.startDate.getTime() ||
        (updated.endDate?.getTime() ?? null) !== (event.endDate?.getTime() ?? null);
      const placeChanged =
        updated.locationUrl !== event.locationUrl || updated.isVirtual !== event.isVirtual;
      if (dateChanged || placeChanged) {
        domainEvents.emit('event.updated', { eventId, actorId: actor.uid, dateChanged });
      }
    }
    return updated;
  }

  async updateStatus(data: UpdateEventStatusUseCase) {
    const updated = await this.prisma.events.update({
      where: { uid: data.uid },
      data: { status: data.status, feedback: data.feedback ?? null },
      include: { institution: { select: { timezone: true } } },
    });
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

  /* =========================
   * PRODUCTS DEL EVENTO
   * ========================= */

  /**
   * Reemplaza SOLO las obras del grupo solicitante dentro del evento.
   * Las obras de otros grupos no se tocan.
   * Cualquier cambio devuelve el evento a PENDING.
   */
  async updateEventProducts(
    data: UpdateEventProductsUseCase,
    actor: ActorContext,
  ): Promise<{ uid: string }> {
    const { eventId, productIds, requestingGroupId } = data;

    // Además del creador y el director, el docente a cargo de un grupo que
    // participa del evento cambia las obras de SU grupo: es como responde a
    // una invitación aceptada. Cualquier otro: 404 (AB#546).
    const event = await this.prisma.events.findFirst({
      where: {
        uid: eventId,
        ...(!can(actor.contextRole, 'events.review') && {
          OR: [
            { createdById: actor.uid },
            {
              groups: {
                some: {
                  groupId: requestingGroupId,
                  group: { profesorId: actor.uid },
                },
              },
            },
          ],
        }),
      },
    });
    if (!event) throw new NotFoundException('Event not found');

    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException(
        'Cannot edit products of a cancelled event',
      );
    }

    // Validar que todas las obras pertenecen al grupo solicitante y están APPROVED
    if (productIds.length) {
      const validProducts = await this.prisma.products.findMany({
        where: {
          uid: { in: productIds },
          groupId: requestingGroupId,
          status: 'APPROVED',
          isActive: true,
          hiddenAt: null,
        },
        select: { uid: true },
      });

      if (validProducts.length !== productIds.length) {
        throw new BadRequestException(
          'Some products are not APPROVED or do not belong to your group',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // Obtener obras actuales del evento que pertenecen al grupo solicitante
      const currentGroupProducts = await tx.eventProduct.findMany({
        where: {
          eventId,
          product: { groupId: requestingGroupId },
        },
        select: { uid: true },
      });

      // Eliminar las obras actuales del grupo
      if (currentGroupProducts.length) {
        await tx.eventProduct.deleteMany({
          where: { uid: { in: currentGroupProducts.map((p) => p.uid) } },
        });
      }

      // Insertar las nuevas obras
      if (productIds.length) {
        await tx.eventProduct.createMany({
          data: productIds.map((productId) => ({ productId, eventId })),
          skipDuplicates: true,
        });
      }

      // Devolver a PENDING
      await tx.events.update({
        where: { uid: eventId },
        data: { status: EventStatus.PENDING, feedback: null },
      });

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

  /* =========================
   * INVITACIONES
   * ========================= */

  async sendInvitation(eventId: string, groupId: string, actor: ActorContext) {
    const event = await this.assertCanEditEvent(eventId, actor);

    if (event.status === EventStatus.CANCELLED) {
      throw new BadRequestException(
        'Cannot invite groups to a cancelled event',
      );
    }

    const group = await this.prisma.groups.findUnique({
      where: { uid: groupId },
      select: { uid: true, institutionId: true },
    });

    if (!group) throw new NotFoundException('Group not found');

    if (group.institutionId !== event.institutionId) {
      throw new ForbiddenException(
        'Cannot invite a group from a different institution',
      );
    }

    // Verificar que el grupo no esté ya vinculado directamente
    const alreadyJoined = await this.prisma.groupEvent.findFirst({
      where: { eventId, groupId },
    });

    if (alreadyJoined) {
      throw new BadRequestException(
        'This group is already participating in the event',
      );
    }

    const invitation = await this.prisma.eventInvitation.upsert({
      where: { eventId_groupId: { eventId, groupId } },
      update: { status: InvitationStatus.PENDING, respondedAt: null },
      create: { eventId, groupId },
    });
    domainEvents.emit('event.group_invited', { eventId, groupId, actorId: actor.uid });
    return invitation;
  }

  /**
   * Invitaciones pendientes del profesor autenticado
   * filtradas por los grupos que él administra.
   */
  async getPendingInvitations(profesorId: string) {
    // EventInvitation no tiene institutionId propio y el filtro `group: { profesorId }`
    // es una condición anidada que la extensión de tenant NO reescribe (solo
    // intercepta la operación de nivel superior). Sin este paso, cualquier
    // profesorId ajeno a la institución activa filtraría invitaciones de otra
    // institución. Groups sí está scoped, así que resolver los grupos primero
    // acota correctamente a la institución activa.
    const groups = await this.prisma.groups.findMany({
      where: { profesorId },
      select: { uid: true },
    });
    if (!groups.length) return [];

    return this.prisma.eventInvitation.findMany({
      where: {
        status: InvitationStatus.PENDING,
        groupId: { in: groups.map((g) => g.uid) },
      },
      include: {
        event: {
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
        },
        group: { select: { uid: true, name: true, categoryId: true } },
      },
    });
  }

  async respondInvitation(data: RespondEventInvitationUseCase) {
    const invitation = await this.prisma.eventInvitation.findUnique({
      where: { uid: data.invitationId },
    });

    if (!invitation) throw new NotFoundException('Invitation not found');

    // EventInvitation no tiene institutionId propio: se valida contra Events
    // (scoped) para que un invitationId de otra institución no pueda ser
    // aceptado/rechazado por un usuario de la institución activa.
    const event = await this.prisma.events.findUnique({
      where: { uid: invitation.eventId },
      select: { uid: true },
    });
    if (!event) throw new NotFoundException('Invitation not found');

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(
        'This invitation has already been responded',
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.eventInvitation.update({
        where: { uid: data.invitationId },
        data: { status: data.status, respondedAt: new Date() },
      });

      // Si acepta → crear el GroupEvent para que el profesor pueda editar
      if (data.status === InvitationStatus.ACCEPTED) {
        await tx.groupEvent.create({
          data: {
            groupId: invitation.groupId,
            eventId: invitation.eventId,
          },
        });
      }

      return updated;
    });

    const accepted = data.status === InvitationStatus.ACCEPTED;
    const ref = { eventId: invitation.eventId, actorId: data.actorId };
    domainEvents.emit('event.invitation_answered', { ...ref, groupId: invitation.groupId, accepted });
    if (accepted) {
      domainEvents.emit('event.group_joined', { ...ref, groupIds: [invitation.groupId] });
    }
    return result;
  }

  async removeGroupFromEvent(
    eventId: string,
    groupId: string,
    actor: ActorContext,
  ): Promise<{ removed: boolean }> {
    // GroupEvent no tiene institutionId propio: se valida el evento primero
    // (scoped) para que un eventId de otra institución no pueda usarse para
    // desvincular un grupo o reabrir ese evento a PENDING.
    await this.assertCanEditEvent(eventId, actor);

    const groupEvent = await this.prisma.groupEvent.findFirst({
      where: { eventId, groupId },
    });
    if (!groupEvent) throw new NotFoundException('Group not found in event');

    return this.prisma.$transaction(async (tx) => {
      await tx.groupEvent.deleteMany({ where: { eventId, groupId } });

      await tx.eventProduct.deleteMany({
        where: { eventId, product: { groupId } },
      });

      await tx.events.update({
        where: { uid: eventId },
        data: { status: EventStatus.PENDING, feedback: null },
      });

      return { removed: true };
    }).then((result) => {
      domainEvents.emit('event.group_removed', { eventId, groupId, actorId: actor.uid });
      return result;
    });
  }

  async revokeInvitation(
    eventId: string,
    groupId: string,
    actor: ActorContext,
  ): Promise<{ revoked: boolean }> {
    // EventInvitation no tiene institutionId propio: se valida el evento primero
    // (scoped) para que un eventId de otra institución no pueda usarse para
    // revocar una invitación / desvincular un grupo ajenos.
    await this.assertCanEditEvent(eventId, actor);

    const invitation = await this.prisma.eventInvitation.findFirst({
      where: { eventId, groupId },
    });

    if (!invitation) throw new NotFoundException('Invitation not found');

    return this.prisma.$transaction(async (tx) => {
      // 1️⃣ Eliminar la invitación
      await tx.eventInvitation.delete({ where: { uid: invitation.uid } });

      // 2️⃣ Eliminar la participación del grupo (si ya había aceptado)
      await tx.groupEvent.deleteMany({ where: { eventId, groupId } });

      // 3️⃣ Eliminar automáticamente las obras de ese grupo en el evento
      await tx.eventProduct.deleteMany({
        where: {
          eventId,
          product: { groupId },
        },
      });

      return { revoked: true };
    });
  }
}
