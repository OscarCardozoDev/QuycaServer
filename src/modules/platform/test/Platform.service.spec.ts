import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PlatformService } from 'src/modules/platform/Platform.service';

describe('PlatformService (AB#62)', () => {
  const prisma = {
    credentials: { findUnique: jest.fn() },
    users: { findUnique: jest.fn() },
    institution: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    userInstitution: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
    },
  };
  const service = new PlatformService(prisma as any);

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.credentials.findUnique.mockResolvedValue({
      uid: 'u1',
      isEmailVerified: true,
    });
    prisma.users.findUnique.mockResolvedValue({ uid: 'u1' });
    prisma.institution.findUniqueOrThrow.mockResolvedValue({ uid: 'plat' });
  });

  describe('grant', () => {
    it('no crea cuentas: correo desconocido es 404', async () => {
      prisma.credentials.findUnique.mockResolvedValue(null);
      await expect(service.grant('x@y.com', 'quyca_admin')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('exige el correo verificado', async () => {
      prisma.credentials.findUnique.mockResolvedValue({
        uid: 'u1',
        isEmailVerified: false,
      });
      await expect(service.grant('x@y.com', 'quyca_admin')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('exige el perfil creado', async () => {
      prisma.users.findUnique.mockResolvedValue(null);
      await expect(service.grant('x@y.com', 'quyca_admin')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('bajar al último Superadministrador a otro rol es 409', async () => {
      prisma.userInstitution.findUnique.mockResolvedValue({
        contextRole: 'quyca_admin',
        isActive: true,
      });
      prisma.userInstitution.count.mockResolvedValue(0);
      await expect(service.grant('x@y.com', 'quyca_curator')).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.userInstitution.upsert).not.toHaveBeenCalled();
    });

    it('da el rol con un upsert sobre la membresía de quyca-platform', async () => {
      prisma.userInstitution.findUnique.mockResolvedValue({
        contextRole: 'self-taught',
        isActive: true,
      });
      await service.grant('X@Y.com ', 'quyca_curator');
      expect(prisma.credentials.findUnique.mock.calls[0][0].where).toEqual({
        mail: 'x@y.com',
      });
      expect(
        prisma.userInstitution.upsert.mock.calls[0][0].update,
      ).toMatchObject({ contextRole: 'quyca_curator' });
    });
  });

  describe('revoke', () => {
    it('quitar al último Superadministrador es 409', async () => {
      prisma.userInstitution.findFirst.mockResolvedValue({
        uid: 'm1',
        contextRole: 'quyca_admin',
      });
      prisma.userInstitution.count.mockResolvedValue(0);
      await expect(service.revoke('u1')).rejects.toThrow(ConflictException);
    });

    it('vuelve a autodidacta: pierde los permisos, no la cuenta', async () => {
      prisma.userInstitution.findFirst.mockResolvedValue({
        uid: 'm1',
        contextRole: 'quyca_curator',
      });
      await service.revoke('u1');
      expect(prisma.userInstitution.update).toHaveBeenCalledWith({
        where: { uid: 'm1' },
        data: { contextRole: 'self-taught' },
      });
    });
  });

  it('quyca-platform no se puede suspender', async () => {
    prisma.institution.findUnique.mockResolvedValue({ slug: 'quyca-platform' });
    await expect(service.reviewInstitution('i1', 'SUSPENDED')).rejects.toThrow(
      BadRequestException,
    );
  });
});
