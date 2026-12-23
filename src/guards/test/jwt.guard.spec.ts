import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from 'src/guards/jwt.guard';
import { AllowUnverified } from 'src/decorators/allow-unverified.decorator';

describe('AuthGuard: cuenta desactivada', () => {
  const jwt = { verifyAsync: jest.fn().mockResolvedValue({ uid: 'u1', userTypeId: null }) };
  const config = { get: jest.fn().mockReturnValue('secreto') };
  const prisma = {
    users: { findUnique: jest.fn() },
    credentials: { findUnique: jest.fn().mockResolvedValue({ isEmailVerified: true }) },
  };
  const guard = new AuthGuard(jwt as any, config as any, prisma as any, new Reflector());

  const ctx = {
    switchToHttp: () => ({ getRequest: () => ({ cookies: { access_token: 't' } }) }),
    getHandler: () => () => null,
    getClass: () => class {},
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

  describe('correo sin verificar', () => {
    class Routes {
      @AllowUnverified()
      sendCode() {}
      me() {}
    }
    const on = (handler: () => void) =>
      ({ ...ctx, getHandler: () => handler, getClass: () => Routes }) as unknown as ExecutionContext;

    beforeEach(() => {
      prisma.users.findUnique.mockResolvedValue(null);
      prisma.credentials.findUnique.mockResolvedValue({ isEmailVerified: false });
    });

    it('responde 403 EMAIL_NOT_VERIFIED por defecto', async () => {
      await expect(guard.canActivate(on(Routes.prototype.me))).rejects.toMatchObject({
        status: 403,
        response: { code: 'EMAIL_NOT_VERIFIED' },
      });
    });

    it('una credencial que ya no existe tampoco pasa', async () => {
      prisma.credentials.findUnique.mockResolvedValue(null);
      await expect(guard.canActivate(on(Routes.prototype.me))).rejects.toMatchObject({ status: 403 });
    });

    it('deja pasar la ruta marcada con @AllowUnverified()', async () => {
      await expect(guard.canActivate(on(Routes.prototype.sendCode))).resolves.toBe(true);
    });

    it('la marca no salta la cuenta desactivada', async () => {
      prisma.users.findUnique.mockResolvedValue({ isActive: false });
      await expect(guard.canActivate(on(Routes.prototype.sendCode))).rejects.toThrow(UnauthorizedException);
    });
  });
});
