import { BLOCK_LIMITS } from 'src/modules/book-reviews/BookReview.interface';
import { ReviewBlocksConstraint } from 'src/modules/book-reviews/BookReview.validator';

// El constraint se llama directo, sin levantar Nest ni el ValidationPipe: es
// una función pura sobre `unknown`, no hace falta más andamiaje.
const constraint = new ReviewBlocksConstraint();
const validate = (value: unknown) => constraint.validate(value);

describe('ReviewBlocksConstraint', () => {
  it('acepta los 4 bloques por defecto con contenido realista', () => {
    expect(
      validate([
        {
          id: 'summary-1',
          type: 'SUMMARY',
          title: 'Resumen',
          text: 'Cien años de soledad narra siete generaciones de la familia Buendía en el pueblo ficticio de Macondo.',
        },
        {
          id: 'review-1',
          type: 'REVIEW',
          title: 'Mi opinión',
          text: 'El realismo mágico de García Márquez logra que lo fantástico se sienta cotidiano; es una lectura densa pero muy recompensante.',
        },
        {
          id: 'quotes-1',
          type: 'QUOTES',
          title: 'Frases favoritas',
          items: [
            {
              text: 'Muchos años después, frente al pelotón de fusilamiento, el coronel Aureliano Buendía había de recordar aquella tarde remota.',
              page: 9,
            },
            {
              text: 'La soledad se le había curado, pero apareció otra vez cuando volvió a Macondo.',
              page: 342,
              note: 'Cita clave sobre el destino de los Buendía.',
            },
          ],
        },
        {
          id: 'notes-1',
          type: 'NOTES',
          title: 'Notas de lectura',
          text: 'Conviene llevar un árbol genealógico a mano: los nombres se repiten entre generaciones y es fácil perderse.',
        },
      ]),
    ).toBe(true);
  });

  it('acepta un bloque CHAPTERS con 3 capítulos', () => {
    expect(
      validate([
        {
          id: 'chapters-1',
          type: 'CHAPTERS',
          title: 'Resumen por capítulo',
          items: [
            {
              number: 1,
              title: 'El descubrimiento del hielo',
              text: 'José Arcadio Buendía funda Macondo tras un largo viaje.',
            },
            {
              number: 2,
              title: 'La llegada de los gitanos',
              text: 'Melquíades trae inventos que fascinan a José Arcadio.',
            },
            {
              number: 3,
              title: 'La guerra civil',
              text: 'Aureliano se une a las tropas liberales.',
            },
          ],
        },
      ]),
    ).toBe(true);
  });

  it('acepta un arreglo vacío: una reseña recién creada es válida', () => {
    expect(validate([])).toBe(true);
  });

  it('rechaza un type fuera de la lista blanca', () => {
    expect(
      validate([
        {
          id: 'x',
          type: 'PERSONAJES',
          title: 'Personajes',
          text: 'Úrsula, José Arcadio...',
        },
      ]),
    ).toBe(false);
  });

  it('rechaza un bloque de texto con una clave de más', () => {
    expect(
      validate([
        {
          id: 'summary-1',
          type: 'SUMMARY',
          title: 'Resumen',
          text: 'Contenido válido.',
          evil: 1,
        },
      ]),
    ).toBe(false);
  });

  it('rechaza un ítem de cita con una clave de más', () => {
    expect(
      validate([
        {
          id: 'quotes-1',
          type: 'QUOTES',
          title: 'Frases',
          items: [{ text: 'Una frase cualquiera.', page: 1, evil: true }],
        },
      ]),
    ).toBe(false);
  });

  it('rechaza 31 bloques', () => {
    const blocks = Array.from({ length: BLOCK_LIMITS.blocks + 1 }, (_, i) => ({
      id: `summary-${i}`,
      type: 'SUMMARY',
      title: 'Resumen',
      text: 'Contenido breve.',
    }));
    expect(validate(blocks)).toBe(false);
  });

  it('rechaza un bloque QUOTES con 51 ítems', () => {
    const items = Array.from({ length: BLOCK_LIMITS.quotes + 1 }, (_, i) => ({
      text: `Frase número ${i}.`,
    }));
    expect(
      validate([{ id: 'quotes-1', type: 'QUOTES', title: 'Frases', items }]),
    ).toBe(false);
  });

  it('rechaza un text de 8.001 caracteres', () => {
    expect(
      validate([
        {
          id: 'summary-1',
          type: 'SUMMARY',
          title: 'Resumen',
          text: 'a'.repeat(BLOCK_LIMITS.text + 1),
        },
      ]),
    ).toBe(false);
  });

  it('rechaza dos bloques con el mismo id', () => {
    expect(
      validate([
        { id: 'dup', type: 'SUMMARY', title: 'Resumen', text: 'Texto uno.' },
        { id: 'dup', type: 'NOTES', title: 'Notas', text: 'Texto dos.' },
      ]),
    ).toBe(false);
  });

  it('rechaza cuando se supera el techo global de caracteres', () => {
    // Cada bloque individualmente respeta BLOCK_LIMITS.text (7.900 < 8.000),
    // pero 26 bloques de ese tamaño ya superan el techo global de 200.000:
    // 26 * 7.900 = 205.400. Con 25 bloques (25 * 7.900 = 197.500) el total
    // queda por debajo del techo, así que hacen falta 26 para que el caso
    // realmente lo supere.
    const textLength = 7_900;
    const blockCount = 26;
    expect(textLength * blockCount).toBeGreaterThan(BLOCK_LIMITS.totalChars);

    const blocks = Array.from({ length: blockCount }, (_, i) => ({
      id: `summary-${i}`,
      type: 'SUMMARY',
      title: 'Resumen',
      text: 'a'.repeat(textLength),
    }));
    expect(validate(blocks)).toBe(false);
  });

  it.each([null, undefined, {}, 'texto', 42])(
    'rechaza los no-arreglos: %p',
    (value) => {
      expect(validate(value)).toBe(false);
    },
  );

  it('rechaza un bloque QUOTES sin items', () => {
    expect(
      validate([{ id: 'quotes-1', type: 'QUOTES', title: 'Frases' }]),
    ).toBe(false);
  });

  it('rechaza page como string en vez de número', () => {
    expect(
      validate([
        {
          id: 'quotes-1',
          type: 'QUOTES',
          title: 'Frases',
          items: [{ text: 'Una frase.', page: '9' }],
        },
      ]),
    ).toBe(false);
  });
});
