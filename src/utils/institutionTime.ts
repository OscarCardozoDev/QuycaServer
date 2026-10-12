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
