import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { SqlInjectionGuard } from '../sql.guard';

function contextWithBody(body: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ body, query: {}, params: {}, url: '/lessons/x/chapters', ip: '::1' }),
    }),
  } as unknown as ExecutionContext;
}

describe('SqlInjectionGuard — el Markdown de un capítulo no es una inyección', () => {
  const guard = new SqlInjectionGuard();

  it('deja pasar un separador horizontal de Markdown', () => {
    const body = { title: 'Las cuerdas', contentMd: '# Las cuerdas\n\n---\n\nSon seis.' };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar un bloque de código con comentarios /* */', () => {
    const body = {
      title: 'Afinación',
      contentMd: '```css\n/* color de la cuerda mi */\n.mi { color: red; }\n```',
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar una lección que enseña SQL', () => {
    const body = { title: 'Consultas', contentMd: 'Ejemplo:\n\n```sql\nSELECT * FROM notas;\n```' };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  // El guard sigue sirviendo para todo lo demás: la exclusión es por campo,
  // no global.
  it('sigue rechazando una inyección en un campo normal', () => {
    const body = { title: "x'; DROP TABLE Lessons; --", contentMd: 'hola' };

    expect(() => guard.canActivate(contextWithBody(body))).toThrow(ForbiddenException);
  });
});

describe('SqlInjectionGuard — el contenido de una reseña de libro', () => {
  const guard = new SqlInjectionGuard();

  it('deja pasar prosa literaria con comillas, apóstrofos y rayas de diálogo', () => {
    const body = {
      rating: 4,
      blocks: [
        {
          id: 'b1',
          type: 'SUMMARY',
          title: 'Resumen',
          text: "Muchos años después, frente al pelotón de fusilamiento, el coronel Aureliano Buendía había de recordar aquella tarde remota en que su padre lo llevó a conocer el hielo. \"Es como el tiempo\" —dijo el viejo mago— \"pero más frío\". La aldea donde transcurría la acción estaba encantada de fantasmas.",
        },
      ],
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar una cita dentro de items', () => {
    const body = {
      rating: 5,
      blocks: [
        {
          id: 'b3',
          type: 'QUOTES',
          title: 'Frases favoritas',
          items: [
            {
              text: 'Nadie sale vivo de Macondo —decía el viejo al anochecer—, porque es un pueblo de los que "caminan hacia la muerte".',
              page: 47,
              note: 'La metáfora del pueblo como destino',
            },
            {
              text: 'Era como si el mundo estuviera hecho de espejo(s), todo reflejaba todo.',
              page: 89,
              note: '',
            },
          ],
        },
      ],
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar una reseña de un libro técnico que cita SQL', () => {
    const body = {
      rating: 3,
      blocks: [
        {
          id: 'b5',
          type: 'REVIEW',
          title: 'Análisis técnico',
          text: 'Este libro de bases de datos explica cómo escribir consultas eficientes. Por ejemplo, un SELECT * FROM usuarios puede optimizarse creando índices apropiados. El autor muestra casos reales donde los desarrolladores cometían errores.',
        },
      ],
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('sigue rechazando una inyección en el title aunque blocks esté presente', () => {
    const body = {
      rating: 1,
      title: "x'; DROP TABLE BookReviews; --",
      blocks: [{ id: 'b1', type: 'SUMMARY', title: 'OK', text: 'contenido seguro' }],
    };

    expect(() => guard.canActivate(contextWithBody(body))).toThrow(ForbiddenException);
  });
});

/**
 * Fase 4 (productos-por-categoria), tarea 4.2 — criterio de aceptación 5: un
 * `credits[].name` o `technique` con comillas, apóstrofos y guiones largos
 * legítimos no lo bloquea el `SqlInjectionGuard`.
 *
 * `metadata` SÍ está en `EXCLUDED_FIELDS` (corregido tras el FAIL del
 * verificador): comillas y apóstrofos pasan limpio sin la exclusión, pero un
 * inciso con `--` ("... técnica del empastado --") dispara `/--\s*$/m` — el
 * mismo patrón que ya obligó a excluir `contentmd` y `blocks`. `technique`,
 * `support`, `format` y `premiereVenue` son texto libre de hasta 200
 * caracteres para prosa descriptiva, no una palabra suelta, así que el
 * inciso es uso previsto, no un caso rebuscado.
 */
describe('SqlInjectionGuard — metadata de Products (comillas, apóstrofos y guiones largos legítimos)', () => {
  const guard = new SqlInjectionGuard();

  it('deja pasar un technique con comillas', () => {
    const body = {
      name: 'Óleo Marino',
      metadata: {
        technique: 'Óleo sobre lienzo, técnica del "empastado"',
        materials: ['Óleo', 'Lienzo', 'Marco de madera "reciclada"'],
      },
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar credits[].name y crew[].name con apóstrofo', () => {
    const body = {
      name: 'Canción sin nombre',
      metadata: {
        label: "D'Angelo Records",
        credits: [
          { role: 'Compositora', name: "María José O'Higgins" },
          { role: 'Productor', name: "Juan D'Angelo" },
        ],
      },
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('deja pasar un technique con un inciso escrito con guion largo (--)', () => {
    const body = {
      name: 'Óleo Marino',
      metadata: {
        technique: 'Óleo sobre lienzo -- técnica del empastado --',
      },
    };

    expect(guard.canActivate(contextWithBody(body))).toBe(true);
  });

  it('sigue rechazando una inyección en un campo normal aunque metadata esté presente', () => {
    const body = {
      name: "x'; DROP TABLE Products; --",
      metadata: { technique: 'Acuarela' },
    };

    expect(() => guard.canActivate(contextWithBody(body))).toThrow(ForbiddenException);
  });
});

describe('SqlInjectionGuard: el texto de una idea no es una inyección', () => {
  const guard = new SqlInjectionGuard();
  const text = 'Si queda muy transparente, agrega más color --';

  it('deja pasar ideaText aunque termine en --', () => {
    expect(guard.canActivate(contextWithBody({ ideaText: text }))).toBe(true);
  });

  it('el mismo texto en un campo normal sigue bloqueado', () => {
    expect(() => guard.canActivate(contextWithBody({ title: text }))).toThrow(ForbiddenException);
  });

  it('linkUrl sigue pasando por el guard', () => {
    expect(() =>
      guard.canActivate(contextWithBody({ ideaText: 'ok', linkUrl: 'https://a.com/x; DROP TABLE x' })),
    ).toThrow(ForbiddenException);
  });
});
