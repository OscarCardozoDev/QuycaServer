import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { LocationKind } from 'src/generated/prisma/client';
import { CreateEventDto, UpdateEventDto } from '../Event.dto';
import { normalizeLocation } from '../event-rules';

/**
 * El wizard guarda el borrador con el tipo de lugar elegido pero el lugar a
 * medias. Antes, `venueId`, `placeName` y `address` se validaban aunque
 * `draft: true`, y crear el borrador respondía 400.
 */
const base = { name: 'Muestra', eventType: 'EXHIBITION', groupIds: [] };
const errors = (cls: any, body: object) =>
  validateSync(plainToInstance(cls, body)).map((e) => e.property);

describe('Lugar a medias en un borrador', () => {
  it.each([LocationKind.VENUE, LocationKind.EXTERNAL, LocationKind.VIRTUAL])(
    'CreateEventDto acepta un borrador %s sin el lugar',
    (locationKind) => {
      expect(errors(CreateEventDto, { ...base, locationKind, draft: true })).toEqual([]);
    },
  );

  it('CreateEventDto sigue exigiendo el lugar fuera del borrador', () => {
    expect(errors(CreateEventDto, { ...base, description: 'd', startDate: '2027-02-06T18:00', locationKind: LocationKind.EXTERNAL }))
      .toEqual(expect.arrayContaining(['placeName', 'address']));
    expect(errors(CreateEventDto, { ...base, description: 'd', startDate: '2027-02-06T18:00', locationKind: LocationKind.VENUE }))
      .toContain('venueId');
  });

  it('CreateEventDto valida en borrador lo que sí viene', () => {
    expect(errors(CreateEventDto, { ...base, locationKind: LocationKind.VENUE, venueId: 'no-uuid', draft: true }))
      .toContain('venueId');
  });

  it('UpdateEventDto acepta el lugar a medias y valida lo que viene', () => {
    expect(errors(UpdateEventDto, { locationKind: LocationKind.EXTERNAL, placeName: 'Sala' })).toEqual([]);
    expect(errors(UpdateEventDto, { locationKind: LocationKind.EXTERNAL, placeName: '' })).toContain('placeName');
  });

  it('normalizeLocation parcial no exige venueId; completo sí', () => {
    expect(normalizeLocation({ locationKind: LocationKind.VENUE }, true)).toMatchObject({
      locationKind: LocationKind.VENUE,
      placeName: null,
    });
    expect(() => normalizeLocation({ locationKind: LocationKind.VENUE })).toThrow(BadRequestException);
  });
});
