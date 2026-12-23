import { CONTEXT_ROLE_KEY } from 'src/decorators/context-role.decorator';
import {
  can,
  permissionsOf,
  PERMISSION_KEY,
  PERMISSIONS,
  RequirePermission,
  rolesWith,
} from 'src/permissions/permissions';

describe('mapa de permisos', () => {
  it('can() responde según el mapa y niega sin rol', () => {
    expect(can('director', 'groups.manage')).toBe(true);
    expect(can('student', 'groups.manage')).toBe(false);
    expect(can(undefined, 'groups.manage')).toBe(false);
    expect(can('', 'books.read')).toBe(false);
  });

  it('permissionsOf() devuelve exactamente los permisos del rol', () => {
    const student = permissionsOf('student');
    expect(student).toEqual(
      (Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]).filter((p) => can('student', p)),
    );
    expect(student).toContain('reviews.write');
    expect(student).not.toContain('members.list');
    expect(permissionsOf(null)).toEqual([]);
  });

  it('el subdirector tiene los permisos del director menos members.roles y audit.view', () => {
    const director = permissionsOf('director');
    expect(permissionsOf('subdirector')).toEqual(
      director.filter((p) => p !== 'members.roles' && p !== 'audit.view'),
    );
    expect(director).toEqual(expect.arrayContaining(['members.roles', 'audit.view']));
  });

  it('rolesWith() devuelve una copia: nadie puede mutar el mapa desde afuera', () => {
    rolesWith('members.list').push('student');
    expect(can('student', 'members.list')).toBe(false);
  });

  it('@RequirePermission deja el permiso y los roles del mapa en la metadata', () => {
    class C { m() {} }
    RequirePermission('groups.manage')(C.prototype, 'm', Object.getOwnPropertyDescriptor(C.prototype, 'm')!);
    expect(Reflect.getMetadata(PERMISSION_KEY, C.prototype.m)).toBe('groups.manage');
    expect(Reflect.getMetadata(CONTEXT_ROLE_KEY, C.prototype.m)).toEqual(['director', 'subdirector', 'quyca_manager']);
  });
});
