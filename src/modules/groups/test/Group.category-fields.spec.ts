import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { GroupService } from '../Group.service';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Tarea 0.1 — `GroupCategory.mediaKinds` y `.metadataSchema` existían en el
 * schema y ningún endpoint los devolvía. Sin eso, el frontend no puede armar
 * el formulario de alta por capacidades y vuelve a ramificar por slug de
 * categoría (justo lo que mató la guarda G2 del backend).
 *
 * Este archivo cubre `getAll` — el listado público de grupos — que no tenía
 * spec propio antes de esta tarea.
 */
describe('GroupService.getAll — expone las capacidades de la categoría', () => {
  let service: GroupService;
  let prisma: any;

  beforeEach(async () => {
    prisma = { groups: { findMany: jest.fn().mockResolvedValue([]) } };

    const module = await Test.createTestingModule({
      providers: [
        GroupService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get(GroupService);
  });

  it('pide mediaKinds y metadataSchema en el select de groupCategory', async () => {
    await service.getAll();

    const { select } = prisma.groups.findMany.mock.calls[0][0];
    expect(select.groupCategory.select).toEqual(
      expect.objectContaining({ mediaKinds: true, metadataSchema: true }),
    );
  });

  it('deja pasar el contenido real de la categoría, sin recortarlo', async () => {
    prisma.groups.findMany.mockResolvedValue([
      {
        uid: 'g1',
        name: 'Teatro',
        groupCategory: {
          uid: 'cat-1',
          name: 'Teatro',
          slug: 'teatro',
          mediaKinds: ['VIDEO', 'AUDIO'],
          metadataSchema: 'escenico',
        },
      },
    ]);

    const result = await service.getAll();

    expect(result[0].groupCategory).toEqual(
      expect.objectContaining({
        mediaKinds: ['VIDEO', 'AUDIO'],
        metadataSchema: 'escenico',
      }),
    );
  });
});
