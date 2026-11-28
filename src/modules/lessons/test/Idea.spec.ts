import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from 'src/prisma/prisma.service';
import { LessonService } from '../Lesson.service';
import { IdeaService } from '../Idea.service';
import { CreateIdeaDto, UpdateIdeaDto } from '../Idea.dto';

const LESSON = 'l-1';
const CHAPTER = 'c-1';
const AUTOR = 'u-autor';
const ESTUDIANTE = 'u-est';
const OTRO = 'u-otro';
const HOUR = 3_600_000;

const lessonRow = (over: Record<string, unknown> = {}) => ({
  uid: LESSON,
  authorId: AUTOR,
  institutionStatus: 'APPROVED',
  isPublic: false,
  isActive: true,
  ...over,
});

const ideaRow = (over: Record<string, unknown> = {}) => ({
  uid: 'i-1',
  authorId: ESTUDIANTE,
  anchorBlockId: null,
  text: 'Una idea',
  linkUrl: null,
  createdAt: new Date(Date.now() - HOUR),
  editedAt: null,
  author: { name: 'María Camila', lastName: 'Pérez' },
  _count: { hearts: 2 },
  hearts: [],
  ...over,
});

describe('IdeaService', () => {
  let service: IdeaService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      lessons: {
        findUnique: jest.fn().mockResolvedValue(lessonRow()),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      chapters: { findFirst: jest.fn().mockResolvedValue({ uid: CHAPTER, lessonId: LESSON }) },
      lessonIdea: {
        findMany: jest.fn().mockResolvedValue([ideaRow()]),
        findFirst: jest.fn().mockResolvedValue(ideaRow()),
        create: jest.fn().mockImplementation(async () => ideaRow()),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn().mockImplementation(async () => ideaRow({ editedAt: new Date() })),
      },
      lessonIdeaHeart: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const module = await Test.createTestingModule({
      providers: [IdeaService, LessonService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(IdeaService);
  });

  const noIdeaTouched = () =>
    Object.values(prisma.lessonIdea).forEach((fn: any) => expect(fn).not.toHaveBeenCalled());

  describe('resolución', () => {
    const calls: Array<[string, (s: IdeaService) => Promise<unknown>]> = [
      ['list', (s) => s.list(LESSON, CHAPTER, OTRO, 'student')],
      ['create', (s) => s.create(LESSON, CHAPTER, { ideaText: 'x' }, OTRO, 'student')],
      ['update', (s) => s.update(LESSON, CHAPTER, 'i-1', { ideaText: 'x' }, OTRO, 'student')],
      ['remove', (s) => s.remove(LESSON, CHAPTER, 'i-1', OTRO, 'student')],
      ['heart', (s) => s.heart(LESSON, CHAPTER, 'i-1', OTRO, 'student')],
      ['unheart', (s) => s.unheart(LESSON, CHAPTER, 'i-1', OTRO, 'student')],
    ];

    it.each(calls)('%s: una lección no legible da 404 sin tocar lessonIdea', async (_n, call) => {
      prisma.lessons.findUnique.mockResolvedValue(null); // no es de mi institución
      prisma.lessons.findFirst.mockResolvedValue(null); // ni está en el catálogo

      await expect(call(service)).rejects.toBeInstanceOf(NotFoundException);
      noIdeaTouched();
    });

    it.each(calls)('%s: un capítulo ajeno a la lección da 404 sin tocar lessonIdea', async (_n, call) => {
      prisma.chapters.findFirst.mockResolvedValue(null);

      await expect(call(service)).rejects.toBeInstanceOf(NotFoundException);
      noIdeaTouched();
      // El capítulo se busca ATADO a la lección resuelta.
      expect(prisma.chapters.findFirst.mock.calls[0][0].where).toMatchObject({
        uid: CHAPTER,
        lessonId: LESSON,
      });
    });

    it('una idea se busca por uid, capítulo resuelto y sin borrar; si no aparece, 404', async () => {
      prisma.lessonIdea.findFirst.mockResolvedValue(null);

      await expect(service.remove(LESSON, CHAPTER, 'i-x', ESTUDIANTE, 'student')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.lessonIdea.findFirst.mock.calls[0][0].where).toEqual({
        uid: 'i-x',
        chapterId: CHAPTER,
        deletedAt: null,
      });
      expect(prisma.lessonIdea.update).not.toHaveBeenCalled();
    });
  });

  describe('GET', () => {
    it('lección del catálogo: solo el nombre de pila, y no sale ningún id de usuario', async () => {
      prisma.lessons.findUnique.mockResolvedValue(null);
      prisma.lessons.findFirst.mockResolvedValue(lessonRow({ isPublic: true }));

      const out = await service.list(LESSON, CHAPTER, OTRO, 'student');

      expect(out[0].author.name).toBe('María');
      const json = JSON.stringify(out);
      for (const forbidden of ['authorId', 'userId', 'deletedBy', ESTUDIANTE, AUTOR, OTRO]) {
        expect(json).not.toContain(forbidden);
      }
    });

    it('lección no pública: nombre completo', async () => {
      const out = await service.list(LESSON, CHAPTER, OTRO, 'student');
      expect(out[0].author.name).toBe('María Camila Pérez');
    });

    it('una sola consulta de ideas: hearts y likedByMe vienen del include', async () => {
      prisma.lessonIdea.findMany.mockResolvedValue([
        ideaRow({ uid: 'a', hearts: [{ ideaId: 'a' }] }),
        ideaRow({ uid: 'b' }),
      ]);

      const out = await service.list(LESSON, CHAPTER, OTRO, 'student');

      expect(prisma.lessonIdea.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.lessonIdea.findFirst).not.toHaveBeenCalled();
      expect(prisma.lessonIdeaHeart.createMany).not.toHaveBeenCalled();
      const select = prisma.lessonIdea.findMany.mock.calls[0][0].select;
      expect(select.hearts.where).toEqual({ userId: OTRO });
      expect(select._count).toBeDefined();
      expect(prisma.lessonIdea.findMany.mock.calls[0][0].where).toEqual({
        chapterId: CHAPTER,
        deletedAt: null,
      });
      expect(out.map((i) => [i.hearts, i.likedByMe])).toEqual([
        [2, true],
        [2, false],
      ]);
    });

    it('isLessonAuthor e isMe', async () => {
      prisma.lessonIdea.findMany.mockResolvedValue([
        ideaRow({ uid: 'a', authorId: AUTOR }),
        ideaRow({ uid: 'b', authorId: ESTUDIANTE }),
      ]);

      const out = await service.list(LESSON, CHAPTER, ESTUDIANTE, 'student');

      expect(out.map((i) => [i.author.isLessonAuthor, i.author.isMe])).toEqual([
        [true, false],
        [false, true],
      ]);
    });

    it('canEdit: a las 23 h true, a las 25 h false, y nunca sobre una ajena', async () => {
      prisma.lessonIdea.findMany.mockResolvedValue([
        ideaRow({ uid: 'a', createdAt: new Date(Date.now() - 23 * HOUR) }),
        ideaRow({ uid: 'b', createdAt: new Date(Date.now() - 25 * HOUR) }),
        ideaRow({ uid: 'c', authorId: OTRO, createdAt: new Date(Date.now() - HOUR) }),
      ]);

      const out = await service.list(LESSON, CHAPTER, ESTUDIANTE, 'student');

      expect(out.map((i) => i.canEdit)).toEqual([true, false, false]);
    });

    it('canDelete: propia, editor de la lección, ni una ni otra', async () => {
      prisma.lessonIdea.findMany.mockResolvedValue([ideaRow({ authorId: OTRO })]);

      const propia = await service.list(LESSON, CHAPTER, OTRO, 'student');
      const autorLeccion = await service.list(LESSON, CHAPTER, AUTOR, 'institutional');
      const director = await service.list(LESSON, CHAPTER, 'u-dir', 'director');
      const ajeno = await service.list(LESSON, CHAPTER, ESTUDIANTE, 'student');

      expect([propia, autorLeccion, director, ajeno].map((o) => o[0].canDelete)).toEqual([
        true,
        true,
        true,
        false,
      ]);
    });

    it('el director de OTRA institución no modera una lección del catálogo', async () => {
      prisma.lessons.findUnique.mockResolvedValue(null);
      prisma.lessons.findFirst.mockResolvedValue(lessonRow({ isPublic: true }));

      const out = await service.list(LESSON, CHAPTER, 'u-dir-ajeno', 'director');

      expect(out[0].canDelete).toBe(false);
    });
  });

  describe('POST', () => {
    it('tope por persona: 10 en el último minuto da 429 y no publica', async () => {
      prisma.lessonIdea.count.mockResolvedValueOnce(10);

      await expect(
        service.create(LESSON, CHAPTER, { ideaText: 'otra' }, ESTUDIANTE, 'student'),
      ).rejects.toMatchObject({ status: 429 });
      expect(prisma.lessonIdea.create).not.toHaveBeenCalled();
    });

    it('el tope cuenta por autor, no por IP ni por capítulo', async () => {
      await service.create(LESSON, CHAPTER, { ideaText: 'hola' }, ESTUDIANTE, 'student');

      const where = prisma.lessonIdea.count.mock.calls[0][0].where;
      expect(Object.keys(where).sort()).toEqual(['authorId', 'createdAt']);
      expect(where.authorId).toBe(ESTUDIANTE);
      expect(Date.now() - where.createdAt.gte.getTime()).toBeLessThanOrEqual(60_000 + 1000);
    });

    it('guarda ideaText en la columna text, con lesson y capítulo resueltos', async () => {
      const out = await service.create(
        LESSON,
        CHAPTER,
        { ideaText: 'Hola', linkUrl: 'https://a.com', anchorBlockId: 'b-1' },
        ESTUDIANTE,
        'student',
      );

      expect(prisma.lessonIdea.create.mock.calls[0][0].data).toEqual({
        lessonId: LESSON,
        chapterId: CHAPTER,
        authorId: ESTUDIANTE,
        text: 'Hola',
        linkUrl: 'https://a.com',
        anchorBlockId: 'b-1',
      });
      expect(JSON.stringify(out)).not.toContain('authorId');
    });
  });

  describe('PATCH', () => {
    it('un no autor recibe 403', async () => {
      await expect(
        service.update(LESSON, CHAPTER, 'i-1', { ideaText: 'x' }, OTRO, 'student'),
      ).rejects.toThrow('Solo quien escribió la idea puede editarla');
      expect(prisma.lessonIdea.update).not.toHaveBeenCalled();
    });

    it('el director tampoco edita una idea ajena', async () => {
      await expect(
        service.update(LESSON, CHAPTER, 'i-1', { ideaText: 'x' }, 'u-dir', 'director'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a las 25 h recibe 403', async () => {
      prisma.lessonIdea.findFirst.mockResolvedValue(
        ideaRow({ createdAt: new Date(Date.now() - 25 * HOUR) }),
      );
      await expect(
        service.update(LESSON, CHAPTER, 'i-1', { ideaText: 'x' }, ESTUDIANTE, 'student'),
      ).rejects.toThrow('Una idea solo se puede editar durante las primeras 24 horas');
      expect(prisma.lessonIdea.update).not.toHaveBeenCalled();
    });

    it('dentro de plazo escribe editedAt y linkUrl: null quita el enlace', async () => {
      await service.update(LESSON, CHAPTER, 'i-1', { linkUrl: null }, ESTUDIANTE, 'student');

      const data = prisma.lessonIdea.update.mock.calls[0][0].data;
      expect(data.editedAt).toBeInstanceOf(Date);
      expect(data.linkUrl).toBeNull();
    });
  });

  describe('DELETE', () => {
    it('el autor borra: baja lógica con deletedBy', async () => {
      await service.remove(LESSON, CHAPTER, 'i-1', ESTUDIANTE, 'student');

      const arg = prisma.lessonIdea.update.mock.calls[0][0];
      expect(arg.data.deletedAt).toBeInstanceOf(Date);
      expect(arg.data.deletedBy).toBe(ESTUDIANTE);
    });

    it('quien edita la lección borra una idea ajena', async () => {
      await service.remove(LESSON, CHAPTER, 'i-1', AUTOR, 'institutional');
      expect(prisma.lessonIdea.update.mock.calls[0][0].data.deletedBy).toBe(AUTOR);
    });

    it('otro estudiante recibe 403', async () => {
      await expect(service.remove(LESSON, CHAPTER, 'i-1', OTRO, 'student')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.lessonIdea.update).not.toHaveBeenCalled();
    });
  });

  describe('corazones', () => {
    it('PUT es idempotente (skipDuplicates) y DELETE es deleteMany acotado a la persona', async () => {
      await service.heart(LESSON, CHAPTER, 'i-1', OTRO, 'student');
      await service.unheart(LESSON, CHAPTER, 'i-1', OTRO, 'student');

      expect(prisma.lessonIdeaHeart.createMany).toHaveBeenCalledWith({
        data: [{ ideaId: 'i-1', userId: OTRO }],
        skipDuplicates: true,
      });
      expect(prisma.lessonIdeaHeart.deleteMany).toHaveBeenCalledWith({
        where: { ideaId: 'i-1', userId: OTRO },
      });
    });
  });
});

describe('DTO de ideas', () => {
  const create = (o: object) => plainToInstance(CreateIdeaDto, o);
  const errs = async (o: object) => (await validate(create(o))).map((e) => e.property);

  it('ideaText vacío o de 256 caracteres falla; de 255 pasa', async () => {
    expect(await errs({ ideaText: '   ' })).toContain('ideaText');
    expect(await errs({ ideaText: 'a'.repeat(256) })).toContain('ideaText');
    expect(await errs({ ideaText: 'a'.repeat(255) })).toEqual([]);
  });

  it('ideaText se recorta', () => {
    expect(create({ ideaText: '  hola  ' }).ideaText).toBe('hola');
  });

  it.each(['http://a.com', 'javascript:alert(1)', 'ftp://a.com'])('linkUrl %s falla', async (linkUrl) => {
    expect(await errs({ ideaText: 'x', linkUrl })).toContain('linkUrl');
  });

  it('linkUrl https con query pasa', async () => {
    expect(await errs({ ideaText: 'x', linkUrl: 'https://blog.ejemplo.com/a?b=1&c=2' })).toEqual([]);
  });

  it('anchorBlockId ../x falla', async () => {
    expect(await errs({ ideaText: 'x', anchorBlockId: '../x' })).toContain('anchorBlockId');
    expect(await errs({ ideaText: 'x', anchorBlockId: 'c7b1-e8_a2' })).toEqual([]);
  });

  it('UpdateIdeaDto acepta linkUrl null y rechaza http', async () => {
    const ok = plainToInstance(UpdateIdeaDto, { linkUrl: null });
    const bad = plainToInstance(UpdateIdeaDto, { linkUrl: 'http://a.com' });
    expect(await validate(ok)).toHaveLength(0);
    expect((await validate(bad)).length).toBe(1);
  });
});
