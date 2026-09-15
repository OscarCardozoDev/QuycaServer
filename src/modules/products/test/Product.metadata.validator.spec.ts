import { BadRequestException } from '@nestjs/common';
import { validateMetadataAgainstSchema } from '../Product.metadata.validator';

/**
 * Fase 4, tarea 4.2 — guarda G8. Función pura sobre `unknown`, se llama
 * directo sin levantar Nest, mismo criterio que
 * `src/modules/book-reviews/test/BookReview.blocks.spec.ts`.
 */
describe('validateMetadataAgainstSchema', () => {
  it('acepta undefined y null — un producto recién creado no tiene metadata', () => {
    expect(() => validateMetadataAgainstSchema('sonoro', undefined)).not.toThrow();
    expect(() => validateMetadataAgainstSchema('sonoro', null)).not.toThrow();
  });

  it('rechaza metadata en una categoría sin esquema (ej. literatura, que tiene su propio módulo)', () => {
    expect(() => validateMetadataAgainstSchema(null, { label: 'Discos Fuentes' })).toThrow(
      BadRequestException,
    );
  });

  describe('esquema sonoro', () => {
    const valido = {
      label: 'Discos Fuentes',
      isrc: 'COBMC2100123',
      instruments: ['Guitarra criolla', 'Cajón'],
      credits: [
        { role: 'Compositora', name: "María José O'Higgins" },
        { role: 'Productor', name: 'Juan D’Angelo' },
      ],
      isSold: false,
    };

    it('acepta las claves declaradas en el plan', () => {
      expect(() => validateMetadataAgainstSchema('sonoro', valido)).not.toThrow();
    });

    it('rechaza una clave desconocida (criterio de aceptación 1)', () => {
      expect(() =>
        validateMetadataAgainstSchema('sonoro', { ...valido, bpm: 120 }),
      ).toThrow(BadRequestException);
    });

    it('rechaza metadatos de visual sobre una categoría sonoro (criterio de aceptación 3, vía service)', () => {
      // `technique` es exclusivo de `visual`: para `sonoro` es, ni más ni
      // menos, una clave desconocida — el mismo embudo cubre las dos
      // narrativas del brief con un solo mecanismo.
      expect(() =>
        validateMetadataAgainstSchema('sonoro', { technique: 'Óleo sobre lienzo' }),
      ).toThrow(BadRequestException);
    });
  });

  describe('esquema visual', () => {
    const valido = {
      technique: 'Óleo sobre lienzo, técnica del "empastado"',
      widthCm: 80,
      heightCm: 120,
      depthCm: 3,
      materials: ['Óleo', 'Lienzo', 'Marco de madera "reciclada"'],
      support: 'Lienzo sobre bastidor',
      isSold: true,
    };

    it('acepta las claves declaradas en el plan', () => {
      expect(() => validateMetadataAgainstSchema('visual', valido)).not.toThrow();
    });

    it('rechaza una clave desconocida', () => {
      expect(() =>
        validateMetadataAgainstSchema('visual', { ...valido, frame: 'dorado' }),
      ).toThrow(BadRequestException);
    });
  });

  describe('esquema escenico', () => {
    const valido = {
      durationMin: 95,
      cast: ["Ana María O'Farrill", 'Carlos Pérez'],
      premiereVenue: 'Teatro Colón',
      isSold: false,
    };

    it('acepta las claves declaradas en el plan', () => {
      expect(() => validateMetadataAgainstSchema('escenico', valido)).not.toThrow();
    });

    it('rechaza una clave desconocida', () => {
      expect(() =>
        validateMetadataAgainstSchema('escenico', { ...valido, intermission: true }),
      ).toThrow(BadRequestException);
    });
  });

  describe('esquema audiovisual', () => {
    const valido = {
      durationMin: 12,
      format: '4K',
      crew: [{ role: 'Dirección de fotografía', name: "Luis O'Connor" }],
      isSold: false,
    };

    it('acepta las claves declaradas en el plan', () => {
      expect(() => validateMetadataAgainstSchema('audiovisual', valido)).not.toThrow();
    });

    it('rechaza una clave desconocida', () => {
      expect(() =>
        validateMetadataAgainstSchema('audiovisual', { ...valido, aspectRatio: '16:9' }),
      ).toThrow(BadRequestException);
    });
  });

  it('rechaza un metadata cuyo Json serializado supera el techo de bytes (criterio de aceptación 2)', () => {
    // ~5 MB en un solo campo de texto. Por encima del techo aunque la clave
    // sea válida y el tipo sea el correcto.
    const technique = 'x'.repeat(5 * 1024 * 1024);
    expect(() => validateMetadataAgainstSchema('visual', { technique })).toThrow(
      BadRequestException,
    );
  });

  it('rechaza un arreglo por encima del techo de elementos (criterio de aceptación 4)', () => {
    const materials = Array.from({ length: 51 }, (_, i) => `material-${i}`);
    expect(() => validateMetadataAgainstSchema('visual', { materials })).toThrow(
      BadRequestException,
    );
  });

  it('acepta un arreglo justo en el techo de elementos', () => {
    const materials = Array.from({ length: 50 }, (_, i) => `material-${i}`);
    expect(() => validateMetadataAgainstSchema('visual', { materials })).not.toThrow();
  });

  it('acepta comillas y apóstrofos legítimos en technique y en credits[].name (criterio de aceptación 5)', () => {
    const metadata = {
      technique: 'Técnica mixta: collage, óleo y "found objects"',
    };
    expect(() => validateMetadataAgainstSchema('visual', metadata)).not.toThrow();

    const sonoro = {
      credits: [{ role: 'Intérprete', name: "María José O'Higgins" }],
    };
    expect(() => validateMetadataAgainstSchema('sonoro', sonoro)).not.toThrow();
  });

  it('rechaza un tipo inválido en una clave conocida (número donde va texto)', () => {
    expect(() =>
      validateMetadataAgainstSchema('visual', { technique: 12345 }),
    ).toThrow(BadRequestException);
  });

  it('rechaza un metadata que no es un objeto', () => {
    expect(() => validateMetadataAgainstSchema('visual', 'no-es-un-objeto')).toThrow(
      BadRequestException,
    );
    expect(() => validateMetadataAgainstSchema('visual', ['no-es-un-objeto'])).toThrow(
      BadRequestException,
    );
  });

  it('rechaza un credits[] con una clave de más dentro del elemento', () => {
    expect(() =>
      validateMetadataAgainstSchema('sonoro', {
        credits: [{ role: 'Compositor', name: 'Juan Pérez', instrument: 'Piano' }],
      }),
    ).toThrow(BadRequestException);
  });
});
