import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { PlatformPermissionGuard } from 'src/permissions/platform-permission.guard';

describe('PlatformPermissionGuard (AB#62)', () => {
  const reflector = { getAllAndOverride: jest.fn() };
  const prisma = { userInstitution: { findFirst: jest.fn() } };
  const guard = new PlatformPermissionGuard(reflector as any, prisma as any);
  const ctx = {
    switchToHttp: () => ({ getRequest: () => ({ user: { uid: 'u1' } }) }),
    getHandler: () => null,
    getClass: () => null,
  } as unknown as ExecutionContext;

  beforeEach(() => jest.resetAllMocks());

  it('sin permiso de plataforma en la ruta, deja pasar sin consultar', async () => {
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(prisma.userInstitution.findFirst).not.toHaveBeenCalled();
  });

  it('busca el rol en quyca-platform, no en la institución activa', async () => {
    reflector.getAllAndOverride.mockReturnValue(['platform.lessons.review']);
    prisma.userInstitution.findFirst.mockResolvedValue({
      contextRole: 'quyca_curator',
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(
      prisma.userInstitution.findFirst.mock.calls[0][0].where,
    ).toMatchObject({
      userId: 'u1',
      isActive: true,
      institution: { slug: 'quyca-platform' },
    });
  });

  it('con varios permisos alcanza cualquiera', async () => {
    reflector.getAllAndOverride.mockReturnValue(['platform.institutions.review', 'platform.plans']);
    prisma.userInstitution.findFirst.mockResolvedValue({ contextRole: 'quyca_admin' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it.each([
    ['otro rol del equipo', { contextRole: 'quyca_admin' }],
    ['un director', { contextRole: 'director' }],
    ['sin membresía en la plataforma', null],
  ])('rechaza a %s', async (_, membership) => {
    reflector.getAllAndOverride.mockReturnValue(['platform.lessons.review']);
    prisma.userInstitution.findFirst.mockResolvedValue(membership);
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });
});
