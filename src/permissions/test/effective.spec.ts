import { permissionsOf } from 'src/permissions/permissions';
import { effectivePermissionsOf, typeAllows } from 'src/permissions/effective';

/**
 * Permisos efectivos = permisos del rol ∩ lo que ofrece el tipo de institución.
 * Un café (VENUE) no tiene grupos aunque el rol del director los tenga.
 */
describe('effectivePermissionsOf', () => {
  const ROLES = [
    'director',
    'institutional',
    'student',
    'independent',
    'self-taught',
    'quyca_curator',
    'quyca_manager',
    'quyca_admin',
  ];

  it.each(ROLES)(
    '%s en EDUCATIONAL recibe exactamente sus permisos de rol',
    (rol) => {
      expect(effectivePermissionsOf(rol, 'EDUCATIONAL')).toEqual(
        permissionsOf(rol),
      );
    },
  );

  it.each(ROLES)(
    '%s en INDEPENDENT recibe sus permisos de rol menos los de espacios',
    (rol) => {
      expect(effectivePermissionsOf(rol, 'INDEPENDENT')).toEqual(
        permissionsOf(rol).filter((p) => !p.startsWith('venues.')),
      );
    },
  );

  it('un director en VENUE y en EDUCATIONAL administra espacios; en INDEPENDENT no', () => {
    for (const type of ['VENUE', 'EDUCATIONAL']) {
      expect(effectivePermissionsOf('director', type)).toEqual(
        expect.arrayContaining(['venues.manage', 'venues.bookings.review']),
      );
    }
    expect(effectivePermissionsOf('director', 'INDEPENDENT')).not.toContain(
      'venues.manage',
    );
  });

  it('solo el director administra espacios', () => {
    for (const rol of ROLES.filter((r) => r !== 'director')) {
      expect(effectivePermissionsOf(rol, 'EDUCATIONAL')).not.toContain(
        'venues.manage',
      );
      expect(effectivePermissionsOf(rol, 'EDUCATIONAL')).not.toContain(
        'venues.bookings.review',
      );
    }
  });

  it('un director en VENUE pierde lo que depende de una feature que el tipo no ofrece', () => {
    const efectivos = effectivePermissionsOf('director', 'VENUE');

    expect(efectivos).not.toContain('groups.manage');
    expect(efectivos).not.toContain('classes.manage');
    expect(efectivos).not.toContain('lessons.create');
    expect(efectivos).not.toContain('books.read');
    expect(efectivos).not.toContain('products.moderate');
  });

  it('un director en VENUE conserva lo que el tipo sí ofrece', () => {
    const efectivos = effectivePermissionsOf('director', 'VENUE');

    expect(efectivos).toContain('institution.edit');
    expect(efectivos).toContain('events.propose');
  });

  it.each([['FOO'], [null], [undefined]])(
    'un tipo desconocido (%p) no recibe groups.manage',
    (type) => {
      expect(
        effectivePermissionsOf('director', type as string | null),
      ).not.toContain('groups.manage');
    },
  );

  it('un estudiante en VENUE pierde las clases y las obras, y conserva lo que no depende de feature', () => {
    const efectivos = effectivePermissionsOf('student', 'VENUE');

    expect(efectivos).not.toContain('classes.attend');
    expect(efectivos).not.toContain('products.author');
    expect(efectivos).toContain('reviews.write');
  });
});

describe('typeAllows', () => {
  it('un permiso sin feature no depende del tipo', () => {
    expect(typeAllows('institution.edit', 'VENUE')).toBe(true);
  });

  it('un permiso con feature que el tipo no ofrece se corta', () => {
    expect(typeAllows('groups.manage', 'VENUE')).toBe(false);
  });
});
