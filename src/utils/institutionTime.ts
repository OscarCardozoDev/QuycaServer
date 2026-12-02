/**
 * "Hoy" y "ahora" de una institución. La zona (IANA) vive en `Institution.timezone`:
 * ni el servidor (UTC en el contenedor) ni el navegador deciden qué día es.
 * `Classes.date` se guarda como medianoche UTC del día de la clase, por eso
 * `dateKey` lee el día en UTC.
 *
 * Se arma con `formatToParts` y no con el formato de un locale: un Node con ICU
 * reducido ignora `en-CA` y devuelve `10/13/2026`.
 */
function partsIn(tz: string, now: Date, opts: Intl.DateTimeFormatOptions) {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    ...opts,
  }).formatToParts(now)) {
    out[p.type] = p.value;
  }
  return out;
}

/** YYYY-MM-DD del día actual en `tz`. */
export function todayIn(tz: string, now: Date = new Date()): string {
  const p = partsIn(tz, now, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return `${p.year}-${p.month}-${p.day}`;
}

/** HH:mm (24 h) de la hora actual en `tz`. */
export function nowHHmmIn(tz: string, now: Date = new Date()): string {
  const p = partsIn(tz, now, { hour: '2-digit', minute: '2-digit' });
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

/** YYYY-MM-DD de un `Classes.date` (medianoche UTC). */
export function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Suma `n` días (puede ser negativo) a un YYYY-MM-DD. */
export function addDays(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return dateKey(d);
}

/** YYYY-MM-DD → medianoche UTC. */
export function keyToDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** Hora de pared de un evento: `YYYY-MM-DDTHH:mm`, sin zona. */
export const WALL_TIME_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;

/** Milisegundos que `tz` va adelante de UTC en el instante `at` (Bogotá: −5 h). */
function offsetMs(tz: string, at: Date): number {
  const p = partsIn(tz, at, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const asUtc = Date.UTC(
    +p.year,
    +p.month - 1,
    +p.day,
    p.hour === '24' ? 0 : +p.hour,
    +p.minute,
    +p.second,
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * `2027-02-06T18:00` en `America/Bogota` → `2027-02-06T23:00:00.000Z`.
 * Con cambio de horario, una hora que no existe (02:30 del día que se adelanta el
 * reloj) queda una hora antes, y una que existe dos veces toma la primera. Las
 * zonas de Colombia no tienen cambio de horario; la regla es para no romperse.
 */
export function wallTimeToUtc(wall: string, tz: string): Date {
  if (!WALL_TIME_RE.test(wall)) throw new Error(`Hora de pared inválida: ${wall}`);
  const [d, t] = wall.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, da, h, mi);
  const first = guess - offsetMs(tz, new Date(guess));
  const second = guess - offsetMs(tz, new Date(first));
  return new Date(Math.min(first, second));
}

/** Instante → `YYYY-MM-DDTHH:mm` en `tz`. Inverso de `wallTimeToUtc`. */
export function utcToWallTime(at: Date, tz: string): string {
  const p = partsIn(tz, at, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
