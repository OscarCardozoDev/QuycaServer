/** Evento a `.ics` (RFC 5545), sin librería. */

export interface IcsEvent {
  uid: string;
  name: string;
  description?: string | null;
  startDate: Date;
  endDate?: Date | null;
  location?: string | null;
}

const DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000;
const MAX_OCTETS = 75;

/** Orden importa: la barra invertida primero, o se escaparía a sí misma dos veces. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Pliega a 75 octetos por línea; la continuación empieza con un espacio (que cuenta). */
export function foldIcsLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let octets = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (octets + size > MAX_OCTETS) {
      out.push(current);
      current = ' ';
      octets = 1;
    }
    current += ch;
    octets += size;
  }
  out.push(current);
  return out.join('\r\n');
}

/** `YYYYMMDDTHHMMSSZ` en UTC. */
export function icsDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function toIcs(event: IcsEvent, now: Date = new Date()): string {
  const end = event.endDate ?? new Date(event.startDate.getTime() + DEFAULT_DURATION_MS);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Quyca//Eventos//ES',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${event.uid}@quyca.art`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(event.startDate)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${escapeIcsText(event.name)}`,
    ...(event.description ? [`DESCRIPTION:${escapeIcsText(event.description)}`] : []),
    ...(event.location ? [`LOCATION:${escapeIcsText(event.location)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

/** Nombre de archivo seguro para `Content-Disposition`. */
export function icsFileName(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${slug || 'evento'}.ics`;
}
