import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { InstitutionService } from '../Institution.service';
import { LEGAL_VERSIONS } from 'src/common/legal';
import { PrismaService } from 'src/prisma/prisma.service';
import { ConfigService } from '@nestjs/config';

const mockPlan = { uid: 'plan-uid', slug: 'academia' };
const mockInstitution = { uid: 'inst-uid', slug: 'test-uni', status: 'TRIAL' };

describe('InstitutionService', () => {
  let service: InstitutionService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      subscriptionPlan: { findUnique: jest.fn() },
      institution: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      credentials: { create: jest.fn(), findUnique: jest.fn() },
      legalAcceptance: { createMany: jest.fn() },
      users: { create: jest.fn() },
      userInstitution: { create: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), count: jest.fn() },
      groupCategory: { findMany: jest.fn().mockResolvedValue([]) },
      institutionInvitation: {
        create: jest.fn(), findMany: jest.fn(),
        findUnique: jest.fn(), update: jest.fn(),
      },
      $transaction: jest.fn((fn) => fn(prisma)),
    };

    const module = await Test.createTestingModule({
      providers: [
        InstitutionService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('type-uid') } },
      ],
    }).compile();

    service = module.get(InstitutionService);
  });

  describe('createInstitution', () => {
    it('throws ConflictException when slug is taken', async () => {
      prisma.subscriptionPlan.findUnique.mockResolvedValue(mockPlan);
      prisma.institution.findUnique.mockResolvedValue(mockInstitution);
      await expect(service.createInstitution({
        name: 'Test', slug: 'test-uni', type: 'EDUCATIONAL', city: 'Tunja',
        timezone: 'UTC', representativeName: 'A', representativeLastName: 'B',
        email: 'a@b.com', password: 'Pass@1234!', acceptsTerms: true, acceptsPrivacy: true,
      })).rejects.toThrow(ConflictException);
    });

    // El plan ya no lo elige el caller: nace en el plan por defecto
    // ("empirico"). Si ese plan no existe en la base (seed no corrido), sigue
    // siendo un 404.
    it('throws NotFoundException when default plan is not seeded', async () => {
      prisma.subscriptionPlan.findUnique.mockResolvedValue(null);
      await expect(service.createInstitution({
        name: 'Test', slug: 'new-slug', type: 'EDUCATIONAL', city: 'Tunja',
        timezone: 'UTC', representativeName: 'A', representativeLastName: 'B',
        email: 'a@b.com', password: 'Pass@1234!', acceptsTerms: true, acceptsPrivacy: true,
      })).rejects.toThrow(NotFoundException);
    });

    it('creates institution, credentials, user, userInstitution in transaction', async () => {
      prisma.subscriptionPlan.findUnique.mockResolvedValue(mockPlan);
      prisma.institution.findUnique.mockResolvedValue(null);
      prisma.institution.create.mockResolvedValue({ uid: 'inst-uid' });
      prisma.credentials.create.mockResolvedValue({ uid: 'cred-uid' });
      prisma.users.create.mockResolvedValue({ uid: 'cred-uid' });
      prisma.userInstitution.create.mockResolvedValue({});

      const result = await service.createInstitution({
        name: 'Test Uni', slug: 'test-uni', type: 'EDUCATIONAL', city: 'Tunja',
        timezone: 'UTC', representativeName: 'John', representativeLastName: 'Doe',
        email: 'director@test.edu', password: 'Pass@1234!', acceptsTerms: true, acceptsPrivacy: true,
      });

      expect(result).toEqual({ uid: 'inst-uid' });
      expect(prisma.institution.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ slug: 'test-uni', type: 'EDUCATIONAL', timezone: 'UTC', city: 'Tunja' }) })
      );
      expect(prisma.userInstitution.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ contextRole: 'director' }) })
      );
      expect(prisma.legalAcceptance.createMany).toHaveBeenCalledWith({
        data: [
          { credentialUid: 'cred-uid', document: 'TERMS', version: LEGAL_VERSIONS.TERMS },
          { credentialUid: 'cred-uid', document: 'PRIVACY', version: LEGAL_VERSIONS.PRIVACY },
        ],
      });
    });
  });

  describe('createInstitution VENUE', () => {
    const venueDto = {
      name: 'Café', slug: 'e7-cafe', type: 'VENUE' as const, venueKind: 'CAFE' as const, city: 'Tunja',
      timezone: 'UTC', representativeName: 'A', representativeLastName: 'B',
      email: 'a@b.com', password: 'Pass@1234!', acceptsTerms: true, acceptsPrivacy: true,
    };

    it('nace con plan espacio, ACTIVE, plan elegido, sin prueba y con el paso pendiente', async () => {
      prisma.subscriptionPlan.findUnique.mockResolvedValue({ uid: 'espacio-uid', slug: 'espacio' });
      prisma.institution.findUnique.mockResolvedValue(null);
      prisma.institution.create.mockResolvedValue({ uid: 'inst-uid' });
      prisma.credentials.create.mockResolvedValue({ uid: 'cred-uid' });
      await service.createInstitution(venueDto);
      expect(prisma.subscriptionPlan.findUnique).toHaveBeenCalledWith({ where: { slug: 'espacio' } });
      const { data } = prisma.institution.create.mock.calls[0][0];
      expect(data).toEqual(expect.objectContaining({
        status: 'ACTIVE', trialEndsAt: null, pendingVenueKind: 'CAFE', subscriptionPlanId: 'espacio-uid',
      }));
      expect(data.planChosenAt).toBeInstanceOf(Date);
    });

    it('venueKind en una institución que no es VENUE responde 400 sin crear nada', async () => {
      await expect(service.createInstitution({ ...venueDto, type: 'EDUCATIONAL' })).rejects.toThrow(BadRequestException);
      expect(prisma.institution.create).not.toHaveBeenCalled();
    });
  });

  describe('getInvitationByToken', () => {
    it('filtra por el correo de la sesión y responde 404 si la invitación es de otro', async () => {
      prisma.credentials.findUnique.mockResolvedValue({ mail: 'otro@b.com' });
      prisma.institutionInvitation.findFirst = jest.fn().mockResolvedValue(null);
      await expect(service.getInvitationByToken('tok', 'user-uid')).rejects.toThrow(NotFoundException);
      expect(prisma.institutionInvitation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { token: 'tok', toEmail: 'otro@b.com' } }),
      );
    });
  });

  describe('respondToInvitation', () => {
    it('throws NotFoundException when token not found', async () => {
      prisma.institutionInvitation.findUnique.mockResolvedValue(null);
      await expect(service.respondToInvitation({
        token: 'bad-token', userId: 'user-uid', accept: true,
      })).rejects.toThrow(NotFoundException);
    });

    const pending = () => {
      prisma.institutionInvitation.findUnique.mockResolvedValue({
        uid: 'inv-uid', institutionId: 'inst-uid', toEmail: 'a@b.com',
        targetRole: 'student', status: 'PENDING', expiresAt: new Date(Date.now() + 86400000),
      });
      prisma.credentials.findUnique.mockResolvedValue({ mail: 'a@b.com' });
      prisma.institutionInvitation.update.mockResolvedValue({});
    };
    const accept = () => service.respondToInvitation({ token: 'valid-token', userId: 'user-uid', accept: true });

    it('creates UserInstitution on ACCEPT', async () => {
      pending();
      prisma.userInstitution.findUnique.mockResolvedValue(null);

      expect(await accept()).toEqual({ status: 'ACCEPTED' });
      expect(prisma.userInstitution.upsert.mock.calls[0][0].create).toMatchObject({ contextRole: 'student' });
    });

    it('quien salió vuelve activo, con el rol nuevo y sin leftAt', async () => {
      pending();
      prisma.userInstitution.findUnique.mockResolvedValue({ isActive: false });

      await accept();
      expect(prisma.userInstitution.upsert.mock.calls[0][0].update).toMatchObject({
        contextRole: 'student', isActive: true, leftAt: null,
      });
    });

    it('un miembro activo no cambia de rol por aceptar', async () => {
      pending();
      prisma.userInstitution.findUnique.mockResolvedValue({ isActive: true });

      expect(await accept()).toEqual({ status: 'ACCEPTED' });
      expect(prisma.userInstitution.upsert).not.toHaveBeenCalled();
    });

    it('con el plan lleno responde 402 y no crea la membresía', async () => {
      pending();
      prisma.userInstitution.findUnique.mockResolvedValue(null);
      prisma.institution.findUnique.mockResolvedValue({ subscriptionPlan: { name: 'Independiente', maxUsers: 50 } });
      prisma.userInstitution.count.mockResolvedValue(50);

      await expect(accept()).rejects.toMatchObject({ status: 402 });
      expect(prisma.userInstitution.upsert).not.toHaveBeenCalled();
      expect(prisma.institutionInvitation.update).not.toHaveBeenCalled();
    });
  });

  describe('createInvitation', () => {
    const invite = () =>
      service.createInvitation({ institutionId: 'inst-uid', institutionType: 'EDUCATIONAL', contextRole: 'director', toEmail: 'a@b.com', targetRole: 'student' } as never);

    it('a un miembro activo responde 409', async () => {
      prisma.credentials.findUnique.mockResolvedValue({ uid: 'user-uid' });
      prisma.userInstitution.findFirst = jest.fn().mockResolvedValue({ uid: 'm1' });
      await expect(invite()).rejects.toThrow(ConflictException);
      expect(prisma.institutionInvitation.create).not.toHaveBeenCalled();
    });

    it('con una invitación pendiente y vigente responde 409', async () => {
      prisma.credentials.findUnique.mockResolvedValue(null);
      prisma.institutionInvitation.findFirst = jest.fn().mockResolvedValue({ uid: 'inv-old' });
      await expect(invite()).rejects.toThrow(ConflictException);
      expect(prisma.institutionInvitation.create).not.toHaveBeenCalled();
    });
  });
});
