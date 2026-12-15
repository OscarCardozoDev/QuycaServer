import {
  bookingExpiresAt,
  fitsSchedule,
  freeOnDay,
  missingForPublish,
  nextByVenue,
  nextFreeSlot,
  overlaps,
  slugify,
  validateSchedule,
  withSuffix,
} from '../venue-rules';

const TZ = 'America/Bogota'; // UTC-5, sin cambio de horario
const d = (s: string) => new Date(s);
// Lunes 2027-02-08, 8:00-18:00 hora de Bogotá (13:00-23:00 UTC)
const MON = { dayOfWeek: 1, opensMin: 480, closesMin: 1080 };

describe('slugify / withSuffix', () => {
  it('quita tildes y signos, y recorta a 60', () => {
    expect(slugify('Café  Hunza & Sala Ñandú!')).toBe('cafe-hunza-sala-nandu');
    expect(slugify('a'.repeat(80))).toHaveLength(60);
    expect(slugify('!!!')).toBe('espacio');
  });
  it('agrega sufijo sin pasar de 60', () => {
    expect(withSuffix('hall', 1)).toBe('hall');
    expect(withSuffix('hall', 3)).toBe('hall-3');
    expect(withSuffix('a'.repeat(60), 2)).toHaveLength(60);
    expect(withSuffix('a'.repeat(60), 2).endsWith('-2')).toBe(true);
  });
});

describe('missingForPublish', () => {
  const full = {
    name: 'Hall', kind: 'HALL', description: 'x', city: 'Tunja', address: 'Calle 1',
    latitude: 5.5, longitude: -73.3, contactPhone: '300', seats: 10, standingCapacity: null,
    photoCount: 1, scheduleCount: 1,
  };
  it('completo no falta nada', () => expect(missingForPublish(full)).toEqual([]));
  it('lista cada falta en español', () => {
    const m = missingForPublish({
      ...full, contactPhone: '', seats: null, standingCapacity: 0, photoCount: 0, scheduleCount: 0,
      latitude: 0, longitude: 0,
    });
    expect(m).toContain('Falta: teléfono de contacto');
    expect(m).toHaveLength(5);
  });
  it('el aforo de pie basta como capacidad', () => {
    expect(missingForPublish({ ...full, seats: null, standingCapacity: 50 })).toEqual([]);
  });
});

describe('validateSchedule', () => {
  it('acepta franjas del mismo día que no se cruzan', () => {
    expect(validateSchedule([
      { dayOfWeek: 1, opensMin: 480, closesMin: 720 },
      { dayOfWeek: 1, opensMin: 720, closesMin: 1440 },
    ])).toBeNull();
  });
  it('rechaza cierre antes de apertura, rangos y cruces', () => {
    expect(validateSchedule([{ dayOfWeek: 1, opensMin: 600, closesMin: 500 }])).not.toBeNull();
    expect(validateSchedule([{ dayOfWeek: 7, opensMin: 0, closesMin: 60 }])).not.toBeNull();
    expect(validateSchedule([{ dayOfWeek: 1, opensMin: 1440, closesMin: 1440 }])).not.toBeNull();
    expect(validateSchedule([
      { dayOfWeek: 1, opensMin: 480, closesMin: 720 },
      { dayOfWeek: 1, opensMin: 700, closesMin: 900 },
    ])).not.toBeNull();
  });
});

describe('fitsSchedule', () => {
  it('cabe entera en una franja, en la zona del espacio', () => {
    expect(fitsSchedule([MON], d('2027-02-08T14:00:00Z'), d('2027-02-08T16:00:00Z'), TZ)).toBe(true);
  });
  it('lunes 7 a. m. en Bogotá (12:00Z) queda fuera aunque en UTC sería de día', () => {
    expect(fitsSchedule([MON], d('2027-02-08T12:00:00Z'), d('2027-02-08T14:00:00Z'), TZ)).toBe(false);
  });
  it('no puede repartirse entre dos franjas', () => {
    const slots = [
      { dayOfWeek: 1, opensMin: 480, closesMin: 720 },
      { dayOfWeek: 1, opensMin: 720, closesMin: 1080 },
    ];
    expect(fitsSchedule(slots, d('2027-02-08T16:00:00Z'), d('2027-02-08T19:00:00Z'), TZ)).toBe(false);
  });
  it('cierre a medianoche acepta terminar a las 00:00 del día siguiente', () => {
    const night = [{ dayOfWeek: 1, opensMin: 1200, closesMin: 1440 }];
    expect(fitsSchedule(night, d('2027-02-09T02:00:00Z'), d('2027-02-09T05:00:00Z'), TZ)).toBe(true);
    expect(fitsSchedule(night, d('2027-02-09T02:00:00Z'), d('2027-02-09T05:30:00Z'), TZ)).toBe(false);
  });
});

describe('overlaps', () => {
  const a = { startsAt: d('2027-02-08T10:00:00Z'), endsAt: d('2027-02-08T12:00:00Z') };
  it('tocarse en el borde no es cruzarse', () => {
    expect(overlaps(a, { startsAt: a.endsAt, endsAt: d('2027-02-08T13:00:00Z') })).toBe(false);
    expect(overlaps(a, { startsAt: d('2027-02-08T11:59:00Z'), endsAt: d('2027-02-08T13:00:00Z') })).toBe(true);
  });
});

describe('nextFreeSlot', () => {
  // Domingo 2027-02-07 20:00 en Bogotá
  const now = d('2027-02-08T01:00:00Z');
  it('sin ocupación: apertura del lunes', () => {
    expect(nextFreeSlot([MON], [], TZ, now)?.toISOString()).toBe('2027-02-08T13:00:00.000Z');
  });
  it('con una aceptada de 8 a 12: arranca a las 12:00', () => {
    const busy = [{ startsAt: d('2027-02-08T13:00:00Z'), endsAt: d('2027-02-08T17:00:00Z') }];
    expect(nextFreeSlot([MON], busy, TZ, now)?.toISOString()).toBe('2027-02-08T17:00:00.000Z');
  });
  it('un hueco de menos de 60 min no cuenta', () => {
    const busy = [
      { startsAt: d('2027-02-08T13:00:00Z'), endsAt: d('2027-02-08T17:00:00Z') },
      { startsAt: d('2027-02-08T17:30:00Z'), endsAt: d('2027-02-08T23:00:00Z') },
    ];
    expect(nextFreeSlot([MON], busy, TZ, now)?.toISOString()).toBe('2027-02-15T13:00:00.000Z');
  });
  it('redondea ahora hacia arriba a la media hora y no retrocede', () => {
    const at = d('2027-02-08T15:10:00Z');
    expect(nextFreeSlot([MON], [], TZ, at)?.toISOString()).toBe('2027-02-08T15:30:00.000Z');
  });
  it('sin franja en 14 días da null', () => {
    expect(nextFreeSlot([], [], TZ, now)).toBeNull();
  });
});

describe('freeOnDay', () => {
  it('libre y completamente ocupado', () => {
    expect(freeOnDay([MON], [], '2027-02-08', TZ)).toBe(true);
    expect(freeOnDay([MON], [{ startsAt: d('2027-02-08T13:00:00Z'), endsAt: d('2027-02-08T23:00:00Z') }], '2027-02-08', TZ)).toBe(false);
    expect(freeOnDay([MON], [], '2027-02-09', TZ)).toBe(false);
  });
});

describe('bookingExpiresAt', () => {
  const createdAt = d('2027-01-01T00:00:00Z');
  it('suelta: 7 días o el inicio, lo que llegue primero', () => {
    expect(bookingExpiresAt({ createdAt, startsAt: d('2027-03-01T00:00:00Z'), eventId: null }).toISOString()).toBe('2027-01-08T00:00:00.000Z');
    expect(bookingExpiresAt({ createdAt, startsAt: d('2027-01-03T00:00:00Z'), eventId: null }).toISOString()).toBe('2027-01-03T00:00:00.000Z');
  });
  it('de evento: 5 días antes del inicio', () => {
    expect(bookingExpiresAt({ createdAt, startsAt: d('2027-01-06T00:00:00Z'), eventId: 'e' }).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('nextByVenue', () => {
  it('se queda con el primero de cada espacio e ignora los que no tienen', () => {
    const next = nextByVenue([
      { venueId: 'a', name: 'Primero' },
      { venueId: null, name: 'Sin espacio' },
      { venueId: 'b', name: 'Otro' },
      { venueId: 'a', name: 'Segundo' },
    ]);
    expect([...next]).toEqual([
      ['a', { name: 'Primero' }],
      ['b', { name: 'Otro' }],
    ]);
  });
});
