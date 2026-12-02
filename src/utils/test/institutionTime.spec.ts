import {
  todayIn,
  nowHHmmIn,
  dateKey,
  addDays,
  keyToDate,
  wallTimeToUtc,
  utcToWallTime,
} from '../institutionTime';

describe('institutionTime', () => {
  // 23:30 en Bogotá (UTC-5) = 04:30 UTC del día siguiente.
  const BOGOTA_LATE = new Date('2026-10-13T04:30:00Z');

  it('Bogotá a las 23:30 sigue en el mismo día aunque en UTC ya sea el siguiente', () => {
    expect(todayIn('America/Bogota', BOGOTA_LATE)).toBe('2026-10-12');
    expect(dateKey(BOGOTA_LATE)).toBe('2026-10-13');
    expect(nowHHmmIn('America/Bogota', BOGOTA_LATE)).toBe('23:30');
  });

  it('Asia/Tokyo (UTC+9) ya está en el día siguiente cuando UTC aún no', () => {
    const now = new Date('2026-10-12T20:00:00Z');
    expect(todayIn('Asia/Tokyo', now)).toBe('2026-10-13');
    expect(nowHHmmIn('Asia/Tokyo', now)).toBe('05:00');
    expect(todayIn('UTC', now)).toBe('2026-10-12');
  });

  it('la medianoche se devuelve como 00:xx y no como 24:xx', () => {
    expect(nowHHmmIn('America/Bogota', new Date('2026-10-12T05:05:00Z'))).toBe(
      '00:05',
    );
  });

  it('addDays cruza mes y año y admite negativos', () => {
    expect(addDays('2026-10-30', 3)).toBe('2026-11-02');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('keyToDate y dateKey son inversas', () => {
    expect(keyToDate('2026-10-12').toISOString()).toBe(
      '2026-10-12T00:00:00.000Z',
    );
    expect(dateKey(keyToDate('2026-10-12'))).toBe('2026-10-12');
  });
});

describe('wallTimeToUtc', () => {
  it.each([
    ['2027-02-06T18:00', 'America/Bogota', '2027-02-06T23:00:00.000Z'],
    ['2027-02-06T21:30', 'America/Bogota', '2027-02-07T02:30:00.000Z'],
    ['2027-07-01T18:00', 'Europe/Madrid', '2027-07-01T16:00:00.000Z'],
    ['2027-01-15T18:00', 'Europe/Madrid', '2027-01-15T17:00:00.000Z'],
    // hora repetida: la primera
    ['2027-11-07T01:30', 'America/New_York', '2027-11-07T05:30:00.000Z'],
  ])('%s en %s -> %s', (wall, tz, utc) => {
    expect(wallTimeToUtc(wall, tz).toISOString()).toBe(utc);
  });

  it('rechaza un instante con zona', () => {
    expect(() =>
      wallTimeToUtc('2027-02-06T18:00:00Z', 'America/Bogota'),
    ).toThrow();
  });

  it('ida y vuelta con 100 instantes de minuto exacto', () => {
    for (let i = 0; i < 100; i++) {
      const d = new Date(Date.UTC(2027, 0, 1, 0, 0) + i * 7_919 * 60_000);
      expect(
        wallTimeToUtc(utcToWallTime(d, 'America/Bogota'), 'America/Bogota'),
      ).toEqual(d);
    }
  });
});
