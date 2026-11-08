import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GroupService } from '../Group.service';
import { PrismaService } from 'src/prisma/prisma.service';

const ARTES_GROUP = 'g-artes';
const PROF_MUSICA = 'u-prof-musica';
const ESTUDIANTE = 'u-estudiante';
const RECTOR = 'u-director';

describe('GroupService.getById — el detalle del grupo también es cerrado', () => {
  let service: GroupService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      groups: {
        findUnique: jest.fn().mockResolvedValue({
          uid: ARTES_GROUP,
          name: 'Artes',
          profesorId: 'u-prof-artes',
          users: [{ user: { uid: ESTUDIANTE, name: 'Ana' } }],
        }),
      },
      usersGroups: { findUnique: jest.fn() },
    };

    const module = await Test.createTestingModule({
      providers: [
        GroupService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get(GroupService);
  });

  it('el director entra sin que se consulte membresía', async () => {
    await service.getById(ARTES_GROUP, RECTOR, 'director');

    expect(prisma.usersGroups.findUnique).not.toHaveBeenCalled();
  });

  // Tarea 0.1 — sin mediaKinds/metadataSchema en el include, el frontend no
  // puede armar el formulario de alta por capacidades y vuelve a ramificar
  // por slug de categoría.
  it('pide mediaKinds y metadataSchema de la categoría en el include', async () => {
    await service.getById(ARTES_GROUP, RECTOR, 'director');

    const { include } = prisma.groups.findUnique.mock.calls[0][0];
    expect(include.groupCategory.select).toEqual(
      expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
    );
  });

  it('un miembro del grupo entra', async () => {
    prisma.usersGroups.findUnique.mockResolvedValue({ uid: 'ug-1' });

    await expect(
      service.getById(ARTES_GROUP, ESTUDIANTE, 'student'),
    ).resolves.toBeDefined();
  });

  // El caso del pedido: el profesor de Música no puede leer quiénes son los
  // estudiantes del grupo de ARTES. 404 y no 403: un 403 confirmaría que el
  // grupo existe.
  it('el docente de otro grupo recibe 404, no 403', async () => {
    prisma.usersGroups.findUnique.mockResolvedValue(null);

    await expect(
      service.getById(ARTES_GROUP, PROF_MUSICA, 'institutional'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un grupo que no existe también es 404, indistinguible del ajeno', async () => {
    prisma.groups.findUnique.mockResolvedValue(null);
    prisma.usersGroups.findUnique.mockResolvedValue(null);

    await expect(
      service.getById('g-fantasma', PROF_MUSICA, 'institutional'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // La bandera que lee la pantalla del grupo: el frontend no deduce el dueño.
  it('canEdit: el director y el docente a cargo sí; un estudiante del grupo no', async () => {
    prisma.usersGroups.findUnique.mockResolvedValue({ uid: 'ug-1' });

    await expect(service.getById(ARTES_GROUP, RECTOR, 'director')).resolves.toMatchObject({ canEdit: true });
    await expect(service.getById(ARTES_GROUP, 'u-prof-artes', 'institutional')).resolves.toMatchObject({ canEdit: true });
    await expect(service.getById(ARTES_GROUP, ESTUDIANTE, 'student')).resolves.toMatchObject({ canEdit: false });
  });
});
