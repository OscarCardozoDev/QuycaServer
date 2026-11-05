import { Test } from '@nestjs/testing';
import { UserService } from '../User.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { PhotosService } from 'src/modules/photos/Photos.service';
import { ConfigService } from '@nestjs/config';
import { USER_PUBLIC_SELECT, USER_SELECT } from '../User.interface';

const mockPrisma = {
  users: { findUnique: jest.fn() },
  userInstitution: { findFirst: jest.fn() },
};

describe('UserService.getUser: quién ve el perfil completo (AB#264)', () => {
  let service: UserService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PhotosService, useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    service = module.get(UserService);
    jest.clearAllMocks();
    mockPrisma.users.findUnique.mockResolvedValue({ uid: 'target' });
  });

  const selectUsed = () => mockPrisma.users.findUnique.mock.calls[0][0].select;

  it('la propia persona recibe el perfil completo sin consultar membresías', async () => {
    await service.getUser('target', 'target');
    expect(selectUsed()).toBe(USER_SELECT);
    expect(mockPrisma.userInstitution.findFirst).not.toHaveBeenCalled();
  });

  it('el director de una institución compartida recibe el perfil completo', async () => {
    mockPrisma.userInstitution.findFirst.mockResolvedValue({ uid: 'm1' });
    await service.getUser('target', 'director');
    expect(selectUsed()).toBe(USER_SELECT);
    const where = mockPrisma.userInstitution.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      userId: 'director',
      isActive: true,
      contextRole: { in: ['rector', 'coordinator'] },
      institution: { userInstitutions: { some: { userId: 'target', isActive: true } } },
    });
  });

  it('cualquier otra sesión recibe solo lo público, sin datos de contacto', async () => {
    mockPrisma.userInstitution.findFirst.mockResolvedValue(null);
    await service.getUser('target', 'otro');
    expect(selectUsed()).toBe(USER_PUBLIC_SELECT);
    for (const k of ['telNumber', 'gender', 'roleData', 'groups']) {
      expect(USER_PUBLIC_SELECT).not.toHaveProperty(k);
    }
  });
});
