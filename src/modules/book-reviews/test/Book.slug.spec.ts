import { bookSlug } from 'src/modules/book-reviews/Book.service';

describe('bookSlug', () => {
  it('colapsa mayúsculas, tildes y capitalización distintas al mismo slug', () => {
    const a = bookSlug('Cien Años de Soledad', 'Gabriel García Márquez');
    const b = bookSlug('cien anos de soledad', 'gabriel garcia marquez');
    expect(a).toBe(b);
  });

  it('limpia espacios de más y tildes de forma estable', () => {
    const slug = bookSlug('  El   Túnel  ', 'Sábato');
    expect(slug).toBe(bookSlug('El Tunel', 'Sabato'));
    expect(slug).not.toMatch(/\s/);
    expect(slug).not.toMatch(/--/);
  });

  it('ignora la puntuación', () => {
    const a = bookSlug('¿Quién mató a Palomino Molero?', 'Vargas Llosa');
    const b = bookSlug('Quien mato a Palomino Molero', 'Vargas Llosa');
    expect(a).toBe(b);
  });

  it('trunca a 360 caracteres para no romper el VarChar(360)', () => {
    const slug = bookSlug('a'.repeat(400), 'un autor');
    expect(slug.length).toBeLessThanOrEqual(360);
  });

  it('produce slugs distintos para libros distintos', () => {
    const a = bookSlug('Cien años de soledad', 'Gabriel García Márquez');
    const b = bookSlug('El túnel', 'Ernesto Sábato');
    expect(a).not.toBe(b);
  });
});
