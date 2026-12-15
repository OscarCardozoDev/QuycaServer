import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { GroupService } from '../Group.service';
import { PrismaService } from 'src/prisma/prisma.service';

describe('GroupService.getMyGroups', () => {
  let service: GroupService;
  let prisma: any;

  beforeEach(async () => {
    prisma = { usersGroups: { findMany: jest.fn().mockResolvedValue([]) } };

    const module = await Test.createTestingModule({
      providers: [
        GroupService,
        { provide: PrismaService, useValue: prisma },
        // GroupService también depende de ConfigService (lo usa
        // getAllStudentsByGroup); sin mockearlo, Nest no puede resolver el
        // constructor y falla la compilación del módulo de test. Mismo
        // patrón que Group.platform-limit.spec.ts en este mismo directorio.
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get(GroupService);
  });

  it('pide solo los grupos del usuario en la institución activa', async () => {
    // El `select` anidado hacia `group` no lo filtra la extensión de tenant
    // (ver Task 6B / documentacion/errors/multitenant/2026-08-07-...): se
    // verificó en vivo que sin este filtro explícito el método devolvía
    // grupos de otras instituciones. Por eso el where lleva institutionId
    // además de userId, y este test lo fija para que no vuelva a romperse.
    // Task 4 agrega isActive: true para excluir grupos desactivados.
    await service.getMyGroups('u1', 'inst-1');

    expect(prisma.usersGroups.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', group: { institutionId: 'inst-1', isActive: true } },
      }),
    );
  });

  it('devuelve el grupo aplanado, no la fila puente', async () => {
    prisma.usersGroups.findMany.mockResolvedValue([
      { group: { uid: 'g1', name: 'Teatro' } },
    ]);

    await expect(service.getMyGroups('u1', 'inst-1')).resolves.toEqual([
      { uid: 'g1', name: 'Teatro' },
    ]);
  });

  // Tarea 0.1 — sin esto el sidebar no puede armar el formulario de alta por
  // capacidades y vuelve a ramificar por slug de categoría.
  it('pide mediaKinds y metadataSchema de la categoría, y los deja pasar', async () => {
    prisma.usersGroups.findMany.mockResolvedValue([
      {
        group: {
          uid: 'g1',
          name: 'Teatro',
          groupCategory: {
            slug: 'teatro',
            mediaKinds: ['VIDEO', 'AUDIO'],
            metadataSchema: 'escenico',
          },
        },
      },
    ]);

    const result = await service.getMyGroups('u1', 'inst-1');

    const { select: querySelect } =
      prisma.usersGroups.findMany.mock.calls[0][0];
    expect(querySelect.group.select.groupCategory.select).toEqual(
      expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
    );

    expect(result[0].groupCategory).toEqual({
      slug: 'teatro',
      mediaKinds: ['VIDEO', 'AUDIO'],
      metadataSchema: 'escenico',
    });
  });

  // El panel del selector de espacio muestra "Artes Plásticas · 18 estudiantes".
  it('pide el nombre de la categoría y el conteo de estudiantes', async () => {
    await service.getMyGroups('u1', 'inst-1');

    const { select } = prisma.usersGroups.findMany.mock.calls[0][0];
    expect(select.group.select.groupCategory.select).toEqual(
      expect.objectContaining({ name: true }),
    );
    expect(select.group.select._count).toEqual({ select: { users: true } });
  });
});
