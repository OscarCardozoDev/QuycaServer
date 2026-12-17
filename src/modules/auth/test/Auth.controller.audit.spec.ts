import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';
import { AuditService } from 'src/modules/audit/Audit.service';
import { AuthController } from '../Auth.controller';
import { AuthService, ResetCodeRejectedException } from '../Auth.service';
import { RefreshTokenService } from '../refresh-token.service';
import * as cryptoUtil from 'src/utils/crypto.util';

const audit = { recordAuth: jest.fn(), record: jest.fn() };
const authService = {
  getCredentialByEmail: jest.fn(),
  sendPasswordResetCode: jest.fn(),
  resetPassword: jest.fn(),
};
const refresh = {
  issuePair: jest
    .fn()
    .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
  revokeByToken: jest.fn(),
};
const res = { cookie: jest.fn(), clearCookie: jest.fn() } as any;
const req = (cookies: Record<string, string> = {}) =>
  ({ cookies, headers: { 'user-agent': 'jest' }, ip: '10.0.0.1' }) as any;
const client = { ip: '10.0.0.1', userAgent: 'jest' };

describe('AuthController: registro de sesión y contraseña', () => {
  let controller: AuthController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: JwtService, useValue: {} },
        { provide: RefreshTokenService, useValue: refresh },
        { provide: ConfigService, useValue: { get: () => 'development' } },
        { provide: PrismaService, useValue: {} },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    controller = module.get(AuthController);
  });

  const credential = {
    uid: 'u1',
    password: 'hash',
    isActive: true,
    userTypeId: null,
    nextSteps: [],
  };
  const body = { mail: 'ana@x.com', password: 'secreta' };

  it('login exitoso registra login con el uid', async () => {
    authService.getCredentialByEmail.mockResolvedValue(credential);
    jest.spyOn(cryptoUtil, 'verifyText').mockResolvedValue(true);
    await controller.login(body, req(), res);
    expect(audit.recordAuth).toHaveBeenCalledWith({
      kind: 'login',
      userId: 'u1',
      client,
    });
  });

  it('contraseña incorrecta registra login_failed por wrong_password', async () => {
    authService.getCredentialByEmail.mockResolvedValue(credential);
    jest.spyOn(cryptoUtil, 'verifyText').mockResolvedValue(false);
    await expect(controller.login(body, req(), res)).rejects.toMatchObject({
      status: 401,
    });
    expect(audit.recordAuth).toHaveBeenCalledWith({
      kind: 'login_failed',
      email: 'ana@x.com',
      reason: 'wrong_password',
      client,
    });
  });

  it('cuenta desactivada registra login_failed por account_disabled', async () => {
    authService.getCredentialByEmail.mockResolvedValue({
      ...credential,
      isActive: false,
    });
    jest.spyOn(cryptoUtil, 'verifyText').mockResolvedValue(true);
    await expect(controller.login(body, req(), res)).rejects.toMatchObject({
      status: 403,
    });
    expect(audit.recordAuth).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'account_disabled' }),
    );
  });

  it('correo inexistente no registra nada', async () => {
    authService.getCredentialByEmail.mockResolvedValue(null);
    await expect(controller.login(body, req(), res)).rejects.toMatchObject({
      status: 401,
    });
    expect(audit.recordAuth).not.toHaveBeenCalled();
  });

  it('logout registra la sesión que se cerró; sin sesión válida no registra', async () => {
    refresh.revokeByToken.mockResolvedValueOnce({ uid: 'u1' });
    await controller.logout(req({ refresh_token: 'rt' }), res);
    expect(audit.recordAuth).toHaveBeenCalledWith({
      kind: 'logout',
      userId: 'u1',
      client,
    });

    audit.recordAuth.mockClear();
    refresh.revokeByToken.mockResolvedValueOnce(null);
    await controller.logout(req({ refresh_token: 'viejo' }), res);
    expect(audit.recordAuth).not.toHaveBeenCalled();
  });

  it('pedir código registra password_code_requested', async () => {
    await controller.forgotPassword({ mail: 'ana@x.com' }, req());
    expect(audit.recordAuth).toHaveBeenCalledWith({
      kind: 'password_code_requested',
      email: 'ana@x.com',
      client,
    });
  });

  it('cambiar contraseña registra password_changed', async () => {
    authService.resetPassword.mockResolvedValue(undefined);
    await controller.resetPassword(
      { mail: 'ana@x.com', code: '123456', newPassword: 'Nueva123!' },
      req(),
    );
    expect(audit.recordAuth).toHaveBeenCalledWith({
      kind: 'password_changed',
      email: 'ana@x.com',
      client,
    });
  });

  it.each(['wrong_code', 'expired_code'] as const)(
    'código rechazado (%s) registra password_code_failed',
    async (reason) => {
      authService.resetPassword.mockRejectedValue(
        new ResetCodeRejectedException(reason),
      );
      await expect(
        controller.resetPassword(
          { mail: 'ana@x.com', code: '000000', newPassword: 'Nueva123!' },
          req(),
        ),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Código inválido o expirado',
      });
      expect(audit.recordAuth).toHaveBeenCalledWith({
        kind: 'password_code_failed',
        email: 'ana@x.com',
        reason,
        client,
      });
    },
  );
});
