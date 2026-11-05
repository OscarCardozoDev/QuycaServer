import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from 'src/guards/jwt.guard';

describe('AuthGuard: cuenta desactivada (AB#267)', () => {
  const jwt = { verifyAsync: jest.fn().mockResolvedValue({ uid: 'u1', userTypeId: null }) };
  const config = { get: jest.fn().mockReturnValue('secreto') };
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };
  const prisma = { users: { findUnique: jest.fn() } };
  const guard = new AuthGuard(jwt as any, config as any, reflector as any, prisma as any);

  const ctx = {
    switchToHttp: () => ({ getRequest: () => ({ cookies: { access_token: 't' } }) }),
    getHandler: () => null,
    getClass: () => null,
  } as unknown as ExecutionContext;

  beforeEach(() => prisma.users.findUnique.mockReset());

  it('rechaza un token válido de una cuenta desactivada', async () => {
    prisma.users.findUnique.mockResolvedValue({ isActive: false });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('deja pasar una cuenta activa', async () => {
    prisma.users.findUnique.mockResolvedValue({ isActive: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('deja pasar una sesión sin perfil todavía (onboarding)', async () => {
    prisma.users.findUnique.mockResolvedValue(null);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });
});
