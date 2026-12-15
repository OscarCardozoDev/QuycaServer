import { toIcs, escapeIcsText, foldIcsLine, icsFileName } from '../event-ics';

const NOW = new Date('2027-01-01T00:00:00.000Z');
// 18:00 en Tunja (UTC-5) = 23:00 UTC
const START = new Date('2027-03-01T23:00:00.000Z');

/** Deshace el plegado: CRLF + espacio se quitan. */
const unfold = (ics: string) => ics.replace(/\r\n /g, '');

describe('escapeIcsText', () => {
  it('escapa barra, punto y coma, coma y saltos de línea (la barra primero)', () => {
    expect(escapeIcsText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });
});

describe('foldIcsLine', () => {
  it('ninguna línea pasa de 75 octetos, con tildes y emojis (varios octetos por carácter)', () => {
    const folded = foldIcsLine('SUMMARY:' + 'áé😀ñ'.repeat(60));
    for (const line of folded.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    }
  });

  it('no parte un carácter multibyte: al desplegar queda el texto original', () => {
    const text = 'SUMMARY:' + 'áé😀ñ'.repeat(60);
    expect(foldIcsLine(text).replace(/\r\n /g, '')).toBe(text);
  });

  it('una línea corta no se toca', () => {
    expect(foldIcsLine('SUMMARY:hola')).toBe('SUMMARY:hola');
  });
});

describe('toIcs', () => {
  const base = { uid: 'abc', name: 'Expo, "Raíces"; Tunja', startDate: START };

  it('DTSTART y DTEND en UTC; sin endDate, dos horas', () => {
    const ics = toIcs(base, NOW);
    expect(ics).toContain('DTSTART:20270301T230000Z\r\n');
    expect(ics).toContain('DTEND:20270302T010000Z\r\n');
    expect(ics).toContain('DTSTAMP:20270101T000000Z\r\n');
    expect(ics).toContain('UID:abc@quyca.art\r\n');
  });

  it('con endDate lo respeta', () => {
    const ics = toIcs({ ...base, endDate: new Date('2027-03-02T03:30:00.000Z') }, NOW);
    expect(ics).toContain('DTEND:20270302T033000Z\r\n');
  });

  it('SUMMARY, DESCRIPTION y LOCATION van escapados y las líneas largas, plegadas', () => {
    const ics = toIcs(
      { ...base, description: 'Línea 1\nLínea 2; con, de todo '.repeat(8), location: 'Calle 20, Tunja' },
      NOW,
    );
    for (const line of ics.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    }
    const flat = unfold(ics);
    expect(flat).toContain('SUMMARY:Expo\\, "Raíces"\\; Tunja\r\n');
    expect(flat).toContain('LOCATION:Calle 20\\, Tunja\r\n');
    expect(flat).toContain('DESCRIPTION:Línea 1\\nLínea 2\\; con\\, de todo ');
  });

  it('sin descripción ni lugar no escribe esas líneas; termina en CRLF', () => {
    const ics = toIcs(base, NOW);
    expect(ics).not.toContain('DESCRIPTION');
    expect(ics).not.toContain('LOCATION');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });
});

describe('icsFileName', () => {
  it('slug sin tildes ni símbolos', () => {
    expect(icsFileName('Exposición: "Raíces" 2027')).toBe('exposicion-raices-2027.ics');
  });
  it('un nombre sin letras cae a "evento"', () => {
    expect(icsFileName('!!!')).toBe('evento.ics');
  });
});
