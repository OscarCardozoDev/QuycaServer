import { addDays, todayIn, utcToWallTime, wallTimeToUtc } from 'src/utils/institutionTime';
import type { PrismaService } from 'src/prisma/prisma.service';

/** Franja de horario: minutos desde la medianoche en la zona del espacio. */
export interface Slot {
  dayOfWeek: number;
  opensMin: number;
  closesMin: number;
}
export interface Interval {
  startsAt: Date;
  endsAt: Date;
}

const MIN = 60_000;
const HALF_HOUR = 30 * MIN;
const MIN_FREE_MS = 60 * MIN;
const DAY_MS = 86_400_000;

export const MAX_PHOTOS = 10;
export const MAX_AVAILABILITY_DAYS = 62;
export const NEXT_FREE_SEARCH_DAYS = 14;

/** Nombre → slug: minúsculas, sin tildes, guiones, máximo 60. */
export function slugify(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return s || 'espacio';
}

/** `base`, `base-2`, `base-3`… respetando el tope de 60. */
export function withSuffix(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return base.slice(0, 60 - suffix.length).replace(/-+$/g, '') + suffix;
}

export interface PublishInput {
  name: string;
  kind: string | null;
  description: string;
  city: string;
  address: string;
  latitude: number;
  longitude: number;
  contactPhone: string;
  seats: number | null;
  standingCapacity: number | null;
  photoCount: number;
  scheduleCount: number;
}

/** Lo que falta para publicar, en español. Vacío = se puede publicar. */
export function missingForPublish(v: PublishInput): string[] {
  const out: string[] = [];
  if (!v.name?.trim()) out.push('Falta: nombre');
  if (!v.kind) out.push('Falta: tipo de lugar');
  if (!v.description?.trim()) out.push('Falta: descripción');
  if (!v.city?.trim()) out.push('Falta: ciudad');
  if (!v.address?.trim()) out.push('Falta: dirección');
  // 0,0 es el valor de un borrador sin ubicar (no hay espacios en el golfo de Guinea).
  if (v.latitude === 0 && v.longitude === 0) out.push('Falta: ubicación en el mapa');
  if (!v.contactPhone?.trim()) out.push('Falta: teléfono de contacto');
  if (!(v.seats && v.seats > 0) && !(v.standingCapacity && v.standingCapacity > 0)) {
    out.push('Falta: capacidad (asientos o aforo de pie)');
  }
  if (v.photoCount < 1) out.push('Falta: al menos una foto');
  if (v.scheduleCount < 1) out.push('Falta: horario de atención');
  return out;
}

/** Mensaje de error del horario, o `null` si es válido. */
export function validateSchedule(slots: Slot[]): string | null {
  for (const s of slots) {
    if (!Number.isInteger(s.dayOfWeek) || s.dayOfWeek < 0 || s.dayOfWeek > 6) {
      return 'El día debe ir de 0 (domingo) a 6 (sábado)';
    }
    if (!Number.isInteger(s.opensMin) || s.opensMin < 0 || s.opensMin > 1439) {
      return 'La apertura debe estar entre 0 y 1439 minutos';
    }
    if (!Number.isInteger(s.closesMin) || s.closesMin < 1 || s.closesMin > 1440) {
      return 'El cierre debe estar entre 1 y 1440 minutos';
    }
    if (s.closesMin <= s.opensMin) return 'El cierre debe ser posterior a la apertura';
  }
  const sorted = [...slots].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.opensMin - b.opensMin);
  for (let i = 1; i < sorted.length; i++) {
    if (
      sorted[i].dayOfWeek === sorted[i - 1].dayOfWeek &&
      sorted[i].opensMin < sorted[i - 1].closesMin
    ) {
      return 'Hay franjas del mismo día que se cruzan';
    }
  }
  return null;
}

const dayOfWeekOf = (dateKey: string) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** ¿La franja cabe entera en UNA franja de horario del día de inicio, en `tz`? */
export function fitsSchedule(slots: Slot[], startsAt: Date, endsAt: Date, tz: string): boolean {
  const s = utcToWallTime(startsAt, tz);
  const e = utcToWallTime(endsAt, tz);
  const [sDate, sTime] = s.split('T');
  const [eDate, eTime] = e.split('T');
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const start = toMin(sTime);
  let end: number;
  if (eDate === sDate) end = toMin(eTime);
  else if (eDate === addDays(sDate, 1) && eTime === '00:00') end = 1440;
  else return false;
  const dow = dayOfWeekOf(sDate);
  return slots.some((x) => x.dayOfWeek === dow && x.opensMin <= start && end <= x.closesMin);
}

export const overlaps = (a: Interval, b: Interval) =>
  a.startsAt < b.endsAt && b.startsAt < a.endsAt;

const ceilHalfHour = (ms: number) => Math.ceil(ms / HALF_HOUR) * HALF_HOUR;

/**
 * Primer instante ≥ `now`, redondeado a la media hora, dentro de una franja y
 * con al menos 60 min libres antes de una ocupación o del cierre. 14 días; si no, `null`.
 */
export function nextFreeSlot(
  slots: Slot[],
  busy: Interval[],
  tz: string,
  now: Date = new Date(),
): Date | null {
  const today = todayIn(tz, now);
  for (let i = 0; i <= NEXT_FREE_SEARCH_DAYS; i++) {
    const day = addDays(today, i);
    const dow = dayOfWeekOf(day);
    const todays = slots.filter((s) => s.dayOfWeek === dow).sort((a, b) => a.opensMin - b.opensMin);
    for (const s of todays) {
      const at = (min: number) =>
        min >= 1440
          ? wallTimeToUtc(`${addDays(day, 1)}T00:00`, tz)
          : wallTimeToUtc(
              `${day}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`,
              tz,
            );
      const closes = at(s.closesMin).getTime();
      let t = ceilHalfHour(Math.max(at(s.opensMin).getTime(), now.getTime()));
      for (;;) {
        if (t + MIN_FREE_MS > closes) break;
        const hit = busy.filter((b) => b.startsAt.getTime() < t + MIN_FREE_MS && b.endsAt.getTime() > t);
        if (!hit.length) return new Date(t);
        t = ceilHalfHour(Math.max(...hit.map((b) => b.endsAt.getTime())));
      }
    }
  }
  return null;
}

/** ¿El día `dateKey` tiene una franja con al menos 60 min libres? (`freeOn`) */
export function freeOnDay(slots: Slot[], busy: Interval[], dateKey: string, tz: string): boolean {
  const dow = dayOfWeekOf(dateKey);
  const at = (min: number) =>
    min >= 1440
      ? wallTimeToUtc(`${addDays(dateKey, 1)}T00:00`, tz).getTime()
      : wallTimeToUtc(
          `${dateKey}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`,
          tz,
        ).getTime();
  for (const s of slots.filter((x) => x.dayOfWeek === dow)) {
    let t = at(s.opensMin);
    const close = at(s.closesMin);
    while (t + MIN_FREE_MS <= close) {
      const hit = busy.filter((b) => b.startsAt.getTime() < t + MIN_FREE_MS && b.endsAt.getTime() > t);
      if (!hit.length) return true;
      t = Math.max(...hit.map((b) => b.endsAt.getTime()));
    }
  }
  return false;
}

/** Cuándo vence una solicitud `PENDING` (§ 3.11). */
export function bookingExpiresAt(b: { createdAt: Date; startsAt: Date; eventId: string | null }): Date {
  const cap = b.createdAt.getTime() + 7 * DAY_MS;
  const limit = b.eventId ? b.startsAt.getTime() - 5 * DAY_MS : b.startsAt.getTime();
  return new Date(Math.min(cap, limit));
}

/** Lo mínimo de un cliente (o transacción) para mirar cruces. */
export type ConflictDb = Pick<PrismaService, 'venueBooking' | 'venueBlock'>;

/** ¿Hay una aceptada o un bloqueo que se cruce con la franja? */
export async function hasVenueConflict(
  db: ConflictDb,
  venueId: string,
  startsAt: Date,
  endsAt: Date,
  exclude?: string,
): Promise<boolean> {
  const range = { startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
  const [booking, block] = await Promise.all([
    db.venueBooking.findFirst({
      where: { venueId, status: 'ACCEPTED', ...range, ...(exclude ? { uid: { not: exclude } } : {}) },
      select: { uid: true },
    }),
    db.venueBlock.findFirst({ where: { venueId, ...range }, select: { uid: true } }),
  ]);
  return !!(booking || block);
}

/** `venue_booking_no_overlap` (código 23P01) llega con formas distintas según el adaptador. */
export function isOverlapViolation(e: unknown): boolean {
  const meta = (e as { meta?: unknown })?.meta;
  return /23P01|venue_booking_no_overlap/.test(
    `${(e as Error)?.message ?? ''} ${meta ? JSON.stringify(meta) : ''}`,
  );
}

/** Primer evento de cada espacio, de una lista ya ordenada por fecha de inicio (directorio). */
export function nextByVenue<E extends { venueId: string | null }>(
  sorted: E[],
): Map<string, Omit<E, 'venueId'>> {
  const out = new Map<string, Omit<E, 'venueId'>>();
  for (const { venueId, ...rest } of sorted) {
    if (venueId && !out.has(venueId)) out.set(venueId, rest);
  }
  return out;
}
