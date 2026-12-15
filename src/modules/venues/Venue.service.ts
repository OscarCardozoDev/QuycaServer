import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { runWithoutTenant } from 'src/tenant/tenant-context';
import { wallTimeToUtc } from 'src/utils/institutionTime';
import type { InstitutionType, Prisma } from 'src/generated/prisma/client';
import type {
  AddVenuePhotoUseCase,
  CreateVenueBlockUseCase,
  CreateVenueUseCase,
  UpdateVenueUseCase,
  VenuesForEventUseCase,
} from './Venue.interface';
import type {
  ListVenuesDto,
  ScheduleSlotDto,
  VenueAvailabilityDto,
  VenueEventsDto,
} from './Venue.dto';
import {
  MAX_AVAILABILITY_DAYS,
  MAX_PHOTOS,
  freeOnDay,
  missingForPublish,
  fitsSchedule,
  nextByVenue,
  nextFreeSlot,
  slugify,
  validateSchedule,
  withSuffix,
} from './venue-rules';

const DAY_MS = 86_400_000;
const MEDIA_FOLDER = 'venues';

const SCHEDULE_ORDER: Prisma.VenueScheduleOrderByWithRelationInput[] = [
  { dayOfWeek: 'asc' },
  { opensMin: 'asc' },
];

const COVER = {
  photos: {
    where: { kind: 'PHOTO' },
    orderBy: { order: 'asc' },
    take: 1,
    select: { photo: { select: { url: true } } },
  },
} as const;

/** Lo que `missingForPublish` necesita, más el conteo de fotos y de franjas. */
const OWNED_SELECT = {
  uid: true,
  name: true,
  kind: true,
  description: true,
  city: true,
  address: true,
  latitude: true,
  longitude: true,
  contactPhone: true,
  seats: true,
  standingCapacity: true,
  isPublished: true,
  _count: { select: { photos: true, schedule: true } },
} as const;

const MANAGE_SELECT = {
  uid: true,
  name: true,
  slug: true,
  kind: true,
  description: true,
  city: true,
  address: true,
  latitude: true,
  longitude: true,
  seats: true,
  standingCapacity: true,
  areaM2: true,
  layout: true,
  amenities: true,
  contactPhone: true,
  contactEmail: true,
  isPublished: true,
  isBookable: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { photos: true, schedule: true } },
} as const;

const CARD_SELECT = {
  uid: true,
  name: true,
  slug: true,
  kind: true,
  city: true,
  address: true,
  latitude: true,
  longitude: true,
  seats: true,
  standingCapacity: true,
  areaM2: true,
  amenities: true,
  isBookable: true,
  institution: { select: { name: true, slug: true, timezone: true } },
  schedule: { select: { dayOfWeek: true, opensMin: true, closesMin: true } },
  ...COVER,
} as const;

/** Ficha pública: el contacto del espacio es público. */
const PUBLIC_SELECT = {
  uid: true,
  institutionId: true,
  name: true,
  slug: true,
  kind: true,
  description: true,
  city: true,
  address: true,
  latitude: true,
  longitude: true,
  seats: true,
  standingCapacity: true,
  areaM2: true,
  layout: true,
  amenities: true,
  contactPhone: true,
  contactEmail: true,
  isBookable: true,
  institution: { select: { name: true, slug: true, city: true, timezone: true } },
  schedule: {
    orderBy: SCHEDULE_ORDER,
    select: { dayOfWeek: true, opensMin: true, closesMin: true },
  },
  photos: {
    orderBy: { order: 'asc' },
    select: { uid: true, kind: true, order: true, photo: { select: { url: true } } },
  },
} as const;

type OwnedVenue = Prisma.VenueGetPayload<{ select: typeof OWNED_SELECT }>;
type CardVenue = Prisma.VenueGetPayload<{ select: typeof CARD_SELECT }>;
type PublicVenue = Prisma.VenueGetPayload<{ select: typeof PUBLIC_SELECT }>;
type ManageVenue = Prisma.VenueGetPayload<{ select: typeof MANAGE_SELECT }>;

const pad2 = (n: number) => String(n).padStart(2, '0');

@Injectable()
export class VenueService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly photosService: PhotosService,
  ) {}

  // ─── Gestión (tenant de la sesión: la extensión filtra por institución) ────

  private withMissing<T extends ManageVenue>(v: T) {
    const { _count, ...rest } = v;
    return {
      ...rest,
      photoCount: _count.photos,
      scheduleCount: _count.schedule,
      missingForPublish: missingForPublish({
        ...v,
        photoCount: _count.photos,
        scheduleCount: _count.schedule,
      }),
    };
  }

  /** Espacio activo de la institución activa; de otra institución no existe (404). */
  private async getOwned(venueId: string): Promise<OwnedVenue> {
    const venue = await this.prisma.venue.findFirst({
      where: { uid: venueId, isActive: true },
      select: OWNED_SELECT,
    });
    if (!venue) throw new NotFoundException('Espacio no encontrado');
    return venue;
  }

  async mine() {
    const rows = await this.prisma.venue.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
      select: MANAGE_SELECT,
    });
    return rows.map((v) => this.withMissing(v));
  }

  /**
   * Un Establecimiento (`VENUE`) sin ningún espacio publicado no aparece en
   * Buscar: el cliente lo manda a terminar la ficha al iniciar sesión. Una
   * institución educativa puede no tener espacios, así que nunca queda pendiente.
   */
  async setup(type: InstitutionType): Promise<{ pending: boolean }> {
    if (type !== 'VENUE') return { pending: false };
    const published = await this.prisma.venue.count({ where: { isActive: true, isPublished: true } });
    return { pending: published === 0 };
  }

  async getForManage(venueId: string) {
    const venue = await this.prisma.venue.findFirst({
      where: { uid: venueId, isActive: true },
      select: {
        ...MANAGE_SELECT,
        schedule: {
          orderBy: SCHEDULE_ORDER,
          select: { uid: true, dayOfWeek: true, opensMin: true, closesMin: true },
        },
        photos: {
          orderBy: { order: 'asc' },
          select: { uid: true, kind: true, order: true, photo: { select: { url: true } } },
        },
        blocks: {
          where: { endsAt: { gt: new Date() } },
          orderBy: { startsAt: 'asc' },
          select: { uid: true, startsAt: true, endsAt: true, reason: true },
        },
      },
    });
    if (!venue) throw new NotFoundException('Espacio no encontrado');
    return this.withMissing(venue);
  }

  async create({ institutionId, data }: CreateVenueUseCase) {
    const base = slugify(data.name);
    // El slug es único en toda la plataforma: se busca sin tenant (solo lectura).
    const taken = new Set(
      (
        await runWithoutTenant(() =>
          this.prisma.venue.findMany({
            where: { slug: { startsWith: base } },
            select: { slug: true },
          }),
        )
      ).map((v) => v.slug),
    );
    let n = 1;
    while (taken.has(withSuffix(base, n))) n++;
    // Crear el primer espacio cierra el paso `venue` del onboarding. Institution es
    // bootstrap: el filtro por uid va explícito.
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.institution.update({ where: { uid: institutionId }, data: { pendingVenueKind: null } });
      return tx.venue.create({
      data: {
        institutionId,
        name: data.name,
        slug: withSuffix(base, n),
        kind: data.kind,
        city: data.city,
        description: data.description ?? '',
        address: data.address ?? '',
        latitude: data.latitude ?? 0,
        longitude: data.longitude ?? 0,
        seats: data.seats,
        standingCapacity: data.standingCapacity,
        areaM2: data.areaM2,
        layout: data.layout,
        amenities: data.amenities ?? [],
        contactPhone: data.contactPhone ?? '',
        contactEmail: data.contactEmail,
      },
      select: { uid: true },
      });
    });
    return this.getForManage(created.uid);
  }

  async update({ venueId, data }: UpdateVenueUseCase) {
    await this.getOwned(venueId);
    // Sin `slug`, `institutionId` ni banderas: el DTO no los trae.
    await this.prisma.venue.updateMany({ where: { uid: venueId }, data });
    return this.getForManage(venueId);
  }

  async setPublished(venueId: string, isPublished: boolean) {
    const venue = await this.getOwned(venueId);
    if (isPublished) {
      const missing = missingForPublish({
        ...venue,
        photoCount: venue._count.photos,
        scheduleCount: venue._count.schedule,
      });
      if (missing.length) {
        throw new BadRequestException({
          message: missing,
          error: 'Bad Request',
          statusCode: 400,
          missingForPublish: missing,
        });
      }
    }
    await this.prisma.venue.updateMany({ where: { uid: venueId }, data: { isPublished } });
    return this.getForManage(venueId);
  }

  async setBookable(venueId: string, isBookable: boolean) {
    await this.getOwned(venueId);
    await this.prisma.venue.updateMany({ where: { uid: venueId }, data: { isBookable } });
    return this.getForManage(venueId);
  }

  async setSchedule(venueId: string, slots: ScheduleSlotDto[]) {
    const error = validateSchedule(slots);
    if (error) throw new BadRequestException(error);
    await this.getOwned(venueId);
    await this.prisma.$transaction(async (tx) => {
      await tx.venueSchedule.deleteMany({ where: { venueId } });
      if (slots.length) {
        await tx.venueSchedule.createMany({
          data: slots.map((s) => ({
            venueId,
            dayOfWeek: s.dayOfWeek,
            opensMin: s.opensMin,
            closesMin: s.closesMin,
          })),
        });
      }
    });
    return this.getForManage(venueId);
  }

  async addBlock(input: CreateVenueBlockUseCase) {
    if (input.startsAt >= input.endsAt) {
      throw new BadRequestException('startsAt debe ser anterior a endsAt');
    }
    await this.getOwned(input.venueId);
    return this.prisma.venueBlock.create({
      data: {
        institutionId: input.institutionId,
        venueId: input.venueId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        reason: input.reason,
        createdById: input.createdById,
      },
      select: { uid: true, startsAt: true, endsAt: true, reason: true },
    });
  }

  async removeBlock(venueId: string, blockId: string) {
    // La extensión agrega la institución: un bloqueo ajeno da count 0.
    const { count } = await this.prisma.venueBlock.deleteMany({
      where: { uid: blockId, venueId },
    });
    if (!count) throw new NotFoundException('Bloqueo no encontrado');
  }

  async addPhoto({ venueId, base64, name, kind }: AddVenuePhotoUseCase) {
    const venue = await this.getOwned(venueId);
    if (venue._count.photos >= MAX_PHOTOS) {
      throw new BadRequestException(`Máximo ${MAX_PHOTOS} fotos por espacio`);
    }
    const last = await this.prisma.venuePhoto.aggregate({
      where: { venueId },
      _max: { order: true },
    });
    const photo = await this.photosService.createPhotoUseCase({
      base64,
      name,
      folder: MEDIA_FOLDER,
    });
    const row = await this.prisma.venuePhoto.create({
      data: { venueId, photoId: photo.uid, kind, order: (last._max.order ?? -1) + 1 },
      select: { uid: true, kind: true, order: true, photo: { select: { url: true } } },
    });
    return row;
  }

  async removePhoto(venueId: string, photoId: string) {
    await this.getOwned(venueId);
    const row = await this.prisma.venuePhoto.findFirst({
      where: { uid: photoId, venueId },
      select: { uid: true, photoId: true },
    });
    if (!row) throw new NotFoundException('Foto no encontrada');
    await this.prisma.venuePhoto.delete({ where: { uid: row.uid } });
    await this.photosService.deletePhotoUseCase(row.photoId);
  }

  // ─── Lecturas sin tenant (solo lectura, filtro explícito) ──────────────────

  private card(v: CardVenue, nextFree: Date | null) {
    const { photos, ...rest } = v;
    return { ...rest, coverUrl: photos[0]?.photo.url ?? null, nextFreeSlot: nextFree?.toISOString() ?? null };
  }

  /** Ocupación futura (aceptadas y bloqueos) de varios espacios, por espacio. */
  private async busyOf(venueIds: string[], from: Date, to?: Date) {
    const range = { endsAt: { gt: from }, ...(to ? { startsAt: { lt: to } } : {}) };
    const [bookings, blocks] = await runWithoutTenant(() =>
      Promise.all([
        this.prisma.venueBooking.findMany({
          where: { venueId: { in: venueIds }, status: 'ACCEPTED', ...range },
          select: { venueId: true, startsAt: true, endsAt: true },
        }),
        this.prisma.venueBlock.findMany({
          where: { venueId: { in: venueIds }, ...range },
          select: { venueId: true, startsAt: true, endsAt: true },
        }),
      ]),
    );
    const byVenue = new Map<string, { startsAt: Date; endsAt: Date }[]>();
    for (const b of [...bookings, ...blocks]) {
      const list = byVenue.get(b.venueId) ?? [];
      list.push({ startsAt: b.startsAt, endsAt: b.endsAt });
      byVenue.set(b.venueId, list);
    }
    return byVenue;
  }

  async search(q: ListVenuesDto) {
    const where: Prisma.VenueWhereInput = {
      isPublished: true,
      isBookable: true,
      isActive: true,
      ...(q.city ? { city: { equals: q.city, mode: 'insensitive' } } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.amenities?.length ? { amenities: { hasEvery: q.amenities } } : {}),
      ...(q.minCapacity
        ? {
            OR: [
              { seats: { gte: q.minCapacity } },
              { standingCapacity: { gte: q.minCapacity } },
            ],
          }
        : {}),
    };
    const venues = await runWithoutTenant(() =>
      this.prisma.venue.findMany({
        where,
        orderBy: { name: 'asc' },
        take: 100,
        select: CARD_SELECT,
      }),
    );
    const now = new Date();
    const busy = await this.busyOf(venues.map((v) => v.uid), now);
    const out: ReturnType<VenueService['card']>[] = [];
    for (const v of venues) {
      const tz = v.institution.timezone;
      const vb = busy.get(v.uid) ?? [];
      if (q.freeOn && !freeOnDay(v.schedule, vb, q.freeOn, tz)) continue;
      out.push(this.card(v, nextFreeSlot(v.schedule, vb, tz, now)));
    }
    return out;
  }

  /**
   * Selector de espacio de un evento (RF-EVE-18-C1): los de la ciudad cuyo horario cubre la
   * franja, libres u ocupados. `busy` lleva solo horas: ni título ni solicitante.
   */
  async forEvent({ city, startsAt, endsAt }: VenuesForEventUseCase) {
    if (!(startsAt < endsAt)) throw new BadRequestException('startsAt debe ser anterior a endsAt');
    const venues = await runWithoutTenant(() =>
      this.prisma.venue.findMany({
        where: {
          isPublished: true,
          isBookable: true,
          isActive: true,
          city: { equals: city, mode: 'insensitive' },
        },
        orderBy: { name: 'asc' },
        take: 100,
        select: CARD_SELECT,
      }),
    );
    const open = venues.filter((v) => fitsSchedule(v.schedule, startsAt, endsAt, v.institution.timezone));
    // Los que no abren en esa franja también salen: si no, quien organiza no sabe por qué no aparecen.
    const closed = venues.filter((v) => !open.includes(v)).map((v) => this.card(v, null));
    const busy = await this.busyOf(open.map((v) => v.uid), startsAt, endsAt);
    const free: ReturnType<VenueService['card']>[] = [];
    const taken: { venue: ReturnType<VenueService['card']>; ranges: { startsAt: Date; endsAt: Date }[] }[] = [];
    for (const v of open) {
      const ranges = busy.get(v.uid);
      if (ranges?.length) taken.push({ venue: this.card(v, null), ranges });
      else free.push(this.card(v, null));
    }
    return { free, busy: taken, closed };
  }

  async directory(city?: string) {
    const venueWhere: Prisma.VenueWhereInput = {
      isPublished: true,
      isActive: true,
      ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
    };
    const rows = await runWithoutTenant(() =>
      this.prisma.institution.findMany({
        where: { venues: { some: venueWhere } },
        orderBy: { name: 'asc' },
        select: {
          name: true,
          slug: true,
          city: true,
          // "Hoy" en la pastilla del próximo evento es el día de la institución.
          timezone: true,
          venues: {
            where: venueWhere,
            orderBy: { name: 'asc' },
            // Coordenadas y dirección: pines del mapa y "Cómo llegar" (ESP-30).
            select: {
              uid: true,
              name: true,
              slug: true,
              kind: true,
              city: true,
              address: true,
              latitude: true,
              longitude: true,
              seats: true,
              standingCapacity: true,
              ...COVER,
            },
          },
        },
      }),
    );
    const ids = rows.flatMap((i) => i.venues.map((v) => v.uid));
    const upcoming = ids.length
      ? await runWithoutTenant(() =>
          this.prisma.events.findMany({
            where: {
              venueId: { in: ids },
              isActive: true,
              status: 'APPROVED',
              endDate: { gte: new Date() },
            },
            orderBy: { startDate: 'asc' },
            select: { uid: true, name: true, startDate: true, venueId: true },
          }),
        )
      : [];
    const next = nextByVenue(upcoming);
    return rows.map((i) => ({
      ...i,
      venues: i.venues.map(({ photos, uid, ...v }) => ({
        ...v,
        coverUrl: photos[0]?.photo.url ?? null,
        nextEvent: next.get(uid) ?? null,
      })),
    }));
  }

  private async getPublic(slug: string): Promise<PublicVenue> {
    const venue = await runWithoutTenant(() =>
      this.prisma.venue.findFirst({
        where: { slug, isPublished: true, isActive: true },
        select: PUBLIC_SELECT,
      }),
    );
    if (!venue) throw new NotFoundException('Espacio no encontrado');
    return venue;
  }

  async getBySlug(slug: string) {
    const { institutionId, ...venue } = await this.getPublic(slug);
    const others = await runWithoutTenant(() =>
      this.prisma.venue.findMany({
        where: { institutionId, isPublished: true, isActive: true, slug: { not: slug } },
        orderBy: { name: 'asc' },
        select: { name: true, slug: true, kind: true, city: true, ...COVER },
      }),
    );
    return {
      ...venue,
      otherVenues: others.map(({ photos, ...o }) => ({ ...o, coverUrl: photos[0]?.photo.url ?? null })),
    };
  }

  async availability(slug: string, q: VenueAvailabilityDto) {
    const venue = await this.getPublic(slug);
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (!(from < to)) throw new BadRequestException('from debe ser anterior a to');
    if (to.getTime() - from.getTime() > MAX_AVAILABILITY_DAYS * DAY_MS) {
      throw new BadRequestException(`El rango máximo es de ${MAX_AVAILABILITY_DAYS} días`);
    }
    const busy = (await this.busyOf([venue.uid], from, to)).get(venue.uid) ?? [];
    busy.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    return {
      timezone: venue.institution.timezone,
      schedule: venue.schedule,
      // Solo el intervalo: ni título, ni solicitante, ni motivo del bloqueo.
      busy: busy.map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt })),
    };
  }

  async eventsAt(slug: string, q: VenueEventsDto) {
    const venue = await this.getPublic(slug);
    const past = q.when === 'past';
    const where: Prisma.EventsWhereInput = {
      venueId: venue.uid,
      isActive: true,
      status: past ? 'COMPLETED' : 'APPROVED',
      ...(q.type ? { eventType: q.type } : {}),
    };
    if (q.month) {
      const tz = venue.institution.timezone;
      const [y, m] = q.month.split('-').map(Number);
      const next = m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
      where.startDate = {
        gte: wallTimeToUtc(`${q.month}-01T00:00`, tz),
        lt: wallTimeToUtc(`${next}-01T00:00`, tz),
      };
    }
    const rows = await runWithoutTenant(() =>
      this.prisma.events.findMany({
        where,
        orderBy: { startDate: past ? 'desc' : 'asc' },
        take: 100,
        select: {
          uid: true,
          name: true,
          description: true,
          eventType: true,
          startDate: true,
          endDate: true,
          institution: { select: { name: true, slug: true } },
          // Portada de la cartelera: HERO antes que PROMO y MEMORY (orden del enum).
          photos: {
            orderBy: [{ photoType: 'asc' }, { createdAt: 'asc' }],
            take: 1,
            select: { photo: { select: { url: true } } },
          },
          _count: { select: { photos: true } },
        },
      }),
    );
    return rows.map(({ photos, _count, ...e }) => ({
      ...e,
      coverUrl: photos[0]?.photo.url ?? null,
      photoCount: _count.photos,
    }));
  }
}
