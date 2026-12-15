import { placeName } from '../place-name';

describe('placeName', () => {
  it('pasa el catálogo a tipo título con conectores en minúscula', () => {
    expect(placeName('TUNJA')).toBe('Tunja');
    expect(placeName('CARMEN DE VIBORAL')).toBe('Carmen de Viboral');
    expect(placeName('PUERTO CARREÑO')).toBe('Puerto Carreño');
    expect(placeName('PAPUNAUA (MORICHAL)')).toBe('Papunaua (Morichal)');
  });

  it('quita el nombre oficial del distrito', () => {
    expect(
      placeName(
        'SANTA MARTA (DISTRITO TURISTICO CULTURAL E HISTORICO DE SANTA MARTA)',
      ),
    ).toBe('Santa Marta');
    expect(
      placeName(
        'BARRANQUILLA (DISTRITO ESPECIAL INDUSTRIAL Y PORTUARIO DE BARRANQUILLA)',
      ),
    ).toBe('Barranquilla');
  });

  it('respeta lo que ya viene escrito con tildes', () => {
    expect(placeName('Bogotá')).toBe('Bogotá');
  });
});
