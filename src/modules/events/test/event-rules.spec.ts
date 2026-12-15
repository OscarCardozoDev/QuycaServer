import { BadRequestException, ConflictException } from '@nestjs/common';
import { EventStatus, LocationKind } from 'src/generated/prisma/client';
import {
  EVENT_TRANSITIONS,
  StatusActor,
  assertTransition,
  canTransition,
  missingForSubmit,
  normalizeLocation,
  substantiveChanged,
} from '../event-rules';

const ALL = Object.values(EventStatus);
const ACTORS: StatusActor[] = ['organizer', 'review', 'venue', 'system'];

describe('EVENT_TRANSITIONS', () => {
  const allowed = ALL.flatMap((from) =>
    Object.entries(EVENT_TRANSITIONS[from]).flatMap(([to, actors]) =>
      (actors ?? []).map((actor) => [from, to as EventStatus, actor] as const),
    ),
  );

  it.each(allowed)('%s -> %s lo hace %s', (from, to, actor) => {
    expect(canTransition(from, to, actor)).toBe(true);
    expect(() => assertTransition(from, to, actor)).not.toThrow();
  });

  it('el mapa tiene las 17 transiciones del plan hijo, ni una más', () => {
    expect(allowed).toHaveLength(17);
  });

  it.each([
    [EventStatus.AWAITING_VENUE, EventStatus.APPROVED, 'review'],
    [EventStatus.PENDING, EventStatus.APPROVED, 'organizer'],
    [EventStatus.PENDING, EventStatus.COMPLETED, 'system'],
    [EventStatus.DRAFT, EventStatus.APPROVED, 'review'],
    [EventStatus.REJECTED, EventStatus.APPROVED, 'review'],
    [EventStatus.APPROVED, EventStatus.REJECTED, 'review'],
    [EventStatus.APPROVED, EventStatus.APPROVED, 'review'],
  ] as const)('%s -> %s con %s es un 409', (from, to, actor) => {
    expect(() => assertTransition(from, to, actor)).toThrow(ConflictException);
  });

  it.each([EventStatus.CANCELLED, EventStatus.COMPLETED])('%s no sale a nada', (from) => {
    for (const to of ALL) {
      for (const actor of ACTORS) {
        expect(canTransition(from, to, actor)).toBe(false);
      }
    }
  });
});

describe('substantiveChanged', () => {
  const before = {
    startDate: new Date('2027-02-06T18:00:00Z'),
    endDate: null,
    placeName: 'Parque',
    locationKind: LocationKind.EXTERNAL,
  };

  it('el mismo instante en otro Date no cuenta', () => {
    expect(substantiveChanged(before, { startDate: new Date('2027-02-06T18:00:00Z') })).toBe(false);
  });

  it('un campo ausente (undefined) no cuenta', () => {
    expect(substantiveChanged(before, { startDate: undefined, placeName: undefined })).toBe(false);
  });

  it('otro instante cuenta', () => {
    expect(substantiveChanged(before, { startDate: new Date('2027-02-06T19:00:00Z') })).toBe(true);
  });

  it('cambiar placeName cuenta', () => {
    expect(substantiveChanged(before, { placeName: 'Plaza' })).toBe(true);
  });

  it('vaciar un campo con null cuenta; null sobre null no', () => {
    expect(substantiveChanged(before, { placeName: null })).toBe(true);
    expect(substantiveChanged(before, { endDate: null })).toBe(false);
  });
});

describe('normalizeLocation', () => {
  it('VIRTUAL deja solo streamingUrl y pone en null el resto', () => {
    expect(
      normalizeLocation({
        locationKind: LocationKind.VIRTUAL,
        placeName: 'Parque',
        address: 'Calle 20',
        locationUrl: 'https://maps.google.com/?q=x',
        streamingUrl: 'https://meet.google.com/abc',
      }),
    ).toEqual({
      locationKind: 'VIRTUAL',
      venueId: null,
      placeName: null,
      address: null,
      locationUrl: null,
      streamingUrl: 'https://meet.google.com/abc',
    });
  });

  it('EXTERNAL conserva lugar, dirección y mapa, y borra la transmisión', () => {
    expect(
      normalizeLocation({
        locationKind: LocationKind.EXTERNAL,
        placeName: 'Parque',
        address: 'Calle 20',
        streamingUrl: 'https://meet.google.com/abc',
      }),
    ).toEqual({
      locationKind: 'EXTERNAL',
      venueId: null,
      placeName: 'Parque',
      address: 'Calle 20',
      locationUrl: null,
      streamingUrl: null,
    });
  });

  it('VENUE conserva el venueId y limpia el resto; sin venueId responde 400', () => {
    expect(
      normalizeLocation({ locationKind: LocationKind.VENUE, venueId: 'v1', placeName: 'x' }),
    ).toEqual({
      locationKind: 'VENUE',
      venueId: 'v1',
      placeName: null,
      address: null,
      locationUrl: null,
      streamingUrl: null,
    });
    expect(() => normalizeLocation({ locationKind: LocationKind.VENUE })).toThrow(BadRequestException);
  });

  it('sin locationKind pero con un campo de lugar responde 400', () => {
    expect(() => normalizeLocation({ placeName: 'Parque' })).toThrow(BadRequestException);
  });

  it('sin nada devuelve {} y no toca el lugar', () => {
    expect(normalizeLocation({})).toEqual({});
  });

  it('ignora campos que no son del lugar (el controlador pasa el DTO entero)', () => {
    expect(normalizeLocation({ name: 'x', startDate: '2027-02-06T18:00' } as any)).toEqual({});
  });
});

describe('missingForSubmit', () => {
  const complete = {
    startDate: new Date('2027-03-01T23:00:00Z'),
    description: 'Obras del semestre',
    locationKind: LocationKind.EXTERNAL,
    venueId: null,
    placeName: 'Parque',
    address: 'Calle 20',
    streamingUrl: null,
  };

  it('un evento completo no tiene faltantes', () => {
    expect(missingForSubmit(complete)).toEqual([]);
  });

  it('falta la fecha, la descripción (también en blanco) y el lugar según su tipo', () => {
    expect(missingForSubmit({ ...complete, startDate: null })).toEqual(['startDate']);
    expect(missingForSubmit({ ...complete, description: '   ' })).toEqual(['description']);
    expect(missingForSubmit({ ...complete, placeName: null, address: ' ' })).toEqual(['placeName', 'address']);
  });

  it('un evento virtual pide el enlace, no la dirección; uno en espacio pide el espacio', () => {
    const virtual = { ...complete, locationKind: LocationKind.VIRTUAL, placeName: null, address: null };
    expect(missingForSubmit(virtual)).toEqual(['streamingUrl']);
    expect(missingForSubmit({ ...virtual, streamingUrl: 'https://meet.google.com/abc' })).toEqual([]);
    // El espacio pide además la hora de fin: la solicitud lleva la franja entera.
    expect(missingForSubmit({ ...complete, locationKind: LocationKind.VENUE })).toEqual(['venueId', 'endDate']);
    expect(
      missingForSubmit({ ...complete, locationKind: LocationKind.VENUE, venueId: 'v1', endDate: new Date() }),
    ).toEqual([]);
  });
});

describe('DRAFT en el mapa de transiciones', () => {
  it('solo el organizador lo envía, y solo a PENDING', () => {
    expect(canTransition(EventStatus.DRAFT, EventStatus.PENDING, 'organizer')).toBe(true);
    expect(canTransition(EventStatus.DRAFT, EventStatus.PENDING, 'review')).toBe(false);
    expect(canTransition(EventStatus.DRAFT, EventStatus.CANCELLED, 'organizer')).toBe(false);
    expect(canTransition(EventStatus.DRAFT, EventStatus.APPROVED, 'review')).toBe(false);
  });

  it('el organizador cancela desde PENDING, AWAITING_VENUE y APPROVED, y desde ningún otro', () => {
    const desde = ALL.filter((f) => canTransition(f, EventStatus.CANCELLED, 'organizer'));
    expect(desde.sort()).toEqual(['APPROVED', 'AWAITING_VENUE', 'PENDING']);
  });
});
