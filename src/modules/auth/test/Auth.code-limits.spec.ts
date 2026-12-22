import { Test } from '@nestjs/testing';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService, MAX_CODE_ATTEMPTS, MAX_CODES_PER_HOUR } from '../Auth.service';
import { PrismaService } from 'src/prisma/prisma.service';

jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ error: null }) },
  })),
}));

const prisma = {
  credentials: { findUnique: jest.fn(), update: jest.fn() },
  verificationCodes: {
    findFirst: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    create: jest.fn(),
    count: jest.fn(),
  },
};

describe('AuthService — límites del código de verificación', () => {
  let service: AuthService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('x@quyca.art') } },
      ],
    }).compile();
    service = module.get(AuthService);
    jest.clearAllMocks();
    prisma.credentials.findUnique.mockResolvedValue({ mail: 'a@b.com' });
  });

  const code = (attempts: number, extra = {}) => ({
    uid: 'c1',
    code: '123456',
    attempts,
    usedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...extra,
  });
  const status = async (p: Promise<unknown>) => p.then(() => 200, (e) => e.getStatus());

  describe('verify-code', () => {
    /** `updateMany` con una fila en memoria, para que las condiciones cuenten. */
    const store = (row: ReturnType<typeof code>) => {
      prisma.verificationCodes.findFirst.mockImplementation(async () => ({ ...row }));
      prisma.verificationCodes.updateMany.mockImplementation(async ({ where, data }) => {
        const { lt = Infinity, gte = -Infinity } = where.attempts;
        if (row.usedAt || row.attempts >= lt || row.attempts < gte) return { count: 0 };
        if (data.attempts) row.attempts += data.attempts.increment;
        if (data.usedAt) row.usedAt = data.usedAt;
        return { count: 1 };
      });
      return row;
    };

    it('un código errado suma un intento y responde 400', async () => {
      const row = store(code(0));
      await expect(service.verifyEmailCode('u1', '000000')).rejects.toThrow(BadRequestException);
      expect(row).toMatchObject({ attempts: 1, usedAt: null });
    });

    it(`el intento ${MAX_CODE_ATTEMPTS} errado anula el código y responde 429`, async () => {
      const row = store(code(MAX_CODE_ATTEMPTS - 1));
      expect(await status(service.verifyEmailCode('u1', '000000'))).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(row.attempts).toBe(MAX_CODE_ATTEMPTS);
      expect(row.usedAt).toBeInstanceOf(Date);
    });

    it(`de 20 códigos a la vez se evalúan ${MAX_CODE_ATTEMPTS}: el correcto en el último lugar no pasa`, async () => {
      const row = store(code(0));
      const all = await Promise.all(
        Array.from({ length: 20 }, (_, i) => status(service.verifyEmailCode('u1', i === 19 ? '123456' : '000000'))),
      );
      expect(row.attempts).toBe(MAX_CODE_ATTEMPTS);
      expect(all.filter((s) => s === 400).length).toBeLessThan(MAX_CODE_ATTEMPTS);
      expect(all).not.toContain(200);
      expect(prisma.credentials.update).not.toHaveBeenCalled();
    });

    it('con los intentos agotados ni el código correcto verifica', async () => {
      prisma.verificationCodes.findFirst.mockResolvedValue(code(MAX_CODE_ATTEMPTS));
      expect(await status(service.verifyEmailCode('u1', '123456'))).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(prisma.credentials.update).not.toHaveBeenCalled();
    });

    it('un código vencido responde 400 sin sumar intentos', async () => {
      prisma.verificationCodes.findFirst.mockResolvedValue(code(0, { expiresAt: new Date(0) }));
      await expect(service.verifyEmailCode('u1', '123456')).rejects.toThrow(BadRequestException);
      expect(prisma.verificationCodes.updateMany).not.toHaveBeenCalled();
    });

    it('el código correcto verifica el correo', async () => {
      store(code(2));
      await expect(service.verifyEmailCode('u1', '123456')).resolves.toEqual({ verified: true });
      expect(prisma.credentials.update).toHaveBeenCalledWith({
        where: { uid: 'u1' },
        data: { isEmailVerified: true },
      });
    });
  });

  describe('send-code', () => {
    it(`con ${MAX_CODES_PER_HOUR} códigos en la última hora responde 429 sin enviar`, async () => {
      prisma.verificationCodes.count.mockResolvedValue(MAX_CODES_PER_HOUR);
      expect(await status(service.sendVerificationCode('u1'))).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(prisma.verificationCodes.create).not.toHaveBeenCalled();
    });

    it('por debajo del tope envía el código', async () => {
      prisma.verificationCodes.updateMany.mockReset();
      prisma.verificationCodes.count.mockResolvedValue(MAX_CODES_PER_HOUR - 1);
      await service.sendVerificationCode('u1');
      expect(prisma.verificationCodes.create).toHaveBeenCalled();
    });
  });
});
