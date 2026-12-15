import { Reflector } from '@nestjs/core';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ContextRoleGuard } from 'src/guards/context-role.guard';
import { RequireContextRole } from 'src/decorators/context-role.decorator';
import { RequirePermission } from 'src/permissions/permissions';

/**
 * El tipo de institución corta con 403 en ContextRoleGuard (plan 5.3 b). El
 * plan sigue cortando con 402 en FeatureGuard; esto no lo cubre.
 */
describe('ContextRoleGuard: tipo de institución', () => {
  const guard = new ContextRoleGuard(new Reflector());

  type MethodDecorator = (
    target: object,
    key: string,
    descriptor: PropertyDescriptor,
  ) => void;

  /** Aplica un decorador de método a un handler real y devuelve clase y función. */
  const route = (decorator: MethodDecorator) => {
    class Ctrl {
      run() {}
    }
    const descriptor = Object.getOwnPropertyDescriptor(Ctrl.prototype, 'run')!;
    decorator(Ctrl.prototype, 'run', descriptor);
    return { cls: Ctrl, fn: descriptor.value as () => void };
  };

  const ctx = (
    r: { cls: unknown; fn: unknown },
    request: Record<string, unknown>,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => r.fn,
      getClass: () => r.cls,
    }) as unknown as ExecutionContext;

  const venue = { type: 'VENUE', slug: 'cafe' };
  const educational = { type: 'EDUCATIONAL', slug: 'usta' };

  const groupsManage = () => route(RequirePermission('groups.manage'));

  it('director de una institución VENUE en una ruta groups.manage recibe 403', () => {
    expect(() =>
      guard.canActivate(
        ctx(groupsManage(), { contextRole: 'director', institution: venue }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('director de una institución EDUCATIONAL en la misma ruta pasa', () => {
    expect(
      guard.canActivate(
        ctx(groupsManage(), {
          contextRole: 'director',
          institution: educational,
        }),
      ),
    ).toBe(true);
  });

  it('ruta sin RequirePermission y con rol correcto sigue pasando en VENUE', () => {
    const plain = route(RequireContextRole('director'));

    expect(
      guard.canActivate(
        ctx(plain, { contextRole: 'director', institution: venue }),
      ),
    ).toBe(true);
  });

  it('el rol incorrecto sigue cortando con el mensaje de rol, no el de tipo', () => {
    expect(() =>
      guard.canActivate(
        ctx(groupsManage(), {
          contextRole: 'student',
          institution: educational,
        }),
      ),
    ).toThrow('Insufficient role for this institution');
  });
});
