import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateInstitutionDto, UpdateInstitutionDto } from '../Institution.dto';

const base = {
  name: 'Uni', slug: 'uni-tunja', type: 'EDUCATIONAL', representativeName: 'Maria',
  representativeLastName: 'Pena', timezone: 'America/Bogota', email: 'a@b.com', password: 'Clave-Prueba-1',
};

const errs = (cls: any, o: object) => validate(plainToInstance(cls, o)).then((e) => e.map((x) => x.property));

describe('city en los DTO de institución', () => {
  it('el registro sin ciudad o con ciudad en blanco falla', async () => {
    expect(await errs(CreateInstitutionDto, base)).toContain('city');
    expect(await errs(CreateInstitutionDto, { ...base, city: '   ' })).toContain('city');
  });
  it('el registro rechaza más de 80 caracteres y acepta Tunja', async () => {
    expect(await errs(CreateInstitutionDto, { ...base, city: 'x'.repeat(81) })).toContain('city');
    expect(await errs(CreateInstitutionDto, { ...base, city: ' Tunja ' })).not.toContain('city');
  });
  it('la edición acepta omitirla pero no vaciarla', async () => {
    expect(await errs(UpdateInstitutionDto, {})).toEqual([]);
    expect(await errs(UpdateInstitutionDto, { city: '' })).toContain('city');
    expect(await errs(UpdateInstitutionDto, { city: 'Duitama' })).toEqual([]);
  });
});

describe('venueKind en el registro', () => {
  const v = { ...base, city: 'Tunja', acceptsTerms: true, acceptsPrivacy: true };
  it('type VENUE exige un venueKind válido', async () => {
    expect(await errs(CreateInstitutionDto, { ...v, type: 'VENUE' })).toContain('venueKind');
    expect(await errs(CreateInstitutionDto, { ...v, type: 'VENUE', venueKind: 'PUB' })).toContain('venueKind');
    expect(await errs(CreateInstitutionDto, { ...v, type: 'VENUE', venueKind: 'CAFE' })).toEqual([]);
  });
  it('los otros tipos no lo exigen', async () => {
    expect(await errs(CreateInstitutionDto, v)).toEqual([]);
  });
});
