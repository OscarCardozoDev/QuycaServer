import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { LessonService } from '../Lesson.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateLessonDto, UpdateLessonDto, ListLessonsDto } from '../Lesson.dto';

const USER = 'u-1';
const d = (n: number) => new Date(2026, 10, n);

describe('Lesson DTOs — level', () => {
  it.each([
    ['CreateLessonDto', CreateLessonDto],
    ['UpdateLessonDto', UpdateLessonDto],
    ['ListLessonsDto', ListLessonsDto],
  ])('%s rechaza un nivel fuera del enum y acepta uno válido', async (_n, Dto) => {
    const base = Dto === CreateLessonDto ? { title: 'x' } : {};
    const bad = await validate(
      plainToInstance(Dto as any, { ...base, level: 'EXPERTO' }) as object,
    );
    expect(bad.map((e) => e.property)).toContain('level');
    const ok = await validate(
      plainToInstance(Dto as any, { ...base, level: 'AVANZADO' }) as object,
    );
    expect(ok).toHaveLength(0);
  });
});

describe('LessonService — level y avance', () => {
  let service: LessonService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      lessons: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ uid: 'l-new' }),
        update: jest.fn().mockResolvedValue({ uid: 'l-1' }),
      },
      chapters: { findMany: jest.fn().mockResolvedValue([]) },
      lessonProgress: { findMany: jest.fn().mockResolvedValue([]) },
      groupCategory: { findUnique: jest.fn().mockResolvedValue({ uid: 'c-1' }) },
      usersGroups: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const module = await Test.createTestingModule({
      providers: [LessonService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(LessonService);
  });

  it('create persiste level', async () => {
    await service.createLesson({
      title: 't',
      categoryId: 'c-1',
      authorId: USER,
      institutionId: 'i',
      level: 'AVANZADO',
    });
    expect(prisma.lessons.create.mock.calls[0][0].data.level).toBe('AVANZADO');
  });

  it('update persiste level', async () => {
    prisma.lessons.findUnique.mockResolvedValue({
      uid: 'l-1',
      authorId: USER,
      institutionStatus: 'DRAFT',
    });
    await service.updateLesson({
      lessonId: 'l-1',
      userId: USER,
      contextRole: 'institutional',
      data: { level: 'INTERMEDIO' },
    });
    expect(prisma.lessons.update.mock.calls[0][0].data.level).toBe('INTERMEDIO');
  });

  it('getAvailable filtra por level y adjunta progress con UNA consulta, solo capítulos activos', async () => {
    prisma.lessons.findMany.mockResolvedValue([
      { uid: 'a', _count: { chapters: 3 } },
      { uid: 'b', _count: { chapters: 2 } },
    ]);
    prisma.lessonProgress.findMany.mockResolvedValue([
      { lessonId: 'a' },
      { lessonId: 'a' },
    ]);

    const res = await service.getAvailable(USER, 'inst', undefined, 'AVANZADO');

    expect(prisma.lessons.findMany.mock.calls[0][0].where.level).toBe('AVANZADO');
    expect(prisma.lessonProgress.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.lessonProgress.findMany.mock.calls[0][0].where).toEqual({
      userId: USER,
      lessonId: { in: ['a', 'b'] },
      chapter: { isActive: true },
    });
    expect(res.map((l) => l.progress)).toEqual([
      { done: 2, total: 3 },
      { done: 0, total: 2 },
    ]);
  });

  it('getGlobalCatalog filtra por level, mantiene isPublic y adjunta progress', async () => {
    prisma.lessons.findMany.mockResolvedValue([{ uid: 'a', _count: { chapters: 4 } }]);
    prisma.lessonProgress.findMany.mockResolvedValue([{ lessonId: 'a' }]);

    const res = await service.getGlobalCatalog(USER, undefined, 'PRINCIPIANTE');

    const where = prisma.lessons.findMany.mock.calls[0][0].where;
    expect(where).toEqual(
      expect.objectContaining({ isPublic: true, level: 'PRINCIPIANTE' }),
    );
    expect(prisma.lessonProgress.findMany).toHaveBeenCalledTimes(1);
    expect(res[0].progress).toEqual({ done: 1, total: 4 });
  });

  describe('getInProgress', () => {
    const lesson = (uid: string) => ({ uid, _count: { chapters: 0 } });
    const ch = (lessonId: string, n: number) => ({
      uid: `${lessonId}-c${n}`,
      lessonId,
      sequence: n,
      title: `Cap ${n}`,
    });

    beforeEach(() => {
      // l-own: 2/3 (última d5). l-new: solo avance sobre un capítulo inactivo
      // (no está en la lista de activos) => done 0. l-full: terminada.
      // l-pub: pública de otra institución, 1/2 (d9).
      prisma.lessonProgress.findMany.mockResolvedValue([
        { lessonId: 'l-own', chapterId: 'l-own-c1', completedAt: d(4) },
        { lessonId: 'l-own', chapterId: 'l-own-c2', completedAt: d(5) },
        { lessonId: 'l-new', chapterId: 'l-new-inactivo', completedAt: d(6) },
        { lessonId: 'l-full', chapterId: 'l-full-c1', completedAt: d(7) },
        { lessonId: 'l-pub', chapterId: 'l-pub-c1', completedAt: d(9) },
      ]);
      prisma.lessons.findMany
        .mockResolvedValueOnce([lesson('l-own'), lesson('l-new'), lesson('l-full')])
        .mockResolvedValueOnce([lesson('l-pub')]);
      prisma.chapters.findMany
        .mockResolvedValueOnce([
          ch('l-own', 1),
          ch('l-own', 2),
          ch('l-own', 3),
          ch('l-new', 1),
          ch('l-full', 1),
        ])
        .mockResolvedValueOnce([ch('l-pub', 1), ch('l-pub', 2)]);
    });

    it('excluye sin empezar y terminadas, ordena por actividad e incluye la pública ajena', async () => {
      const res = await service.getInProgress(USER);

      expect(res.map((l) => l.uid)).toEqual(['l-pub', 'l-own']);
      expect(res[0].progress).toEqual({ done: 1, total: 2 });
      expect(res[0].lastActivityAt).toEqual(d(9));
      expect(res[0].nextChapter).toEqual({ uid: 'l-pub-c2', sequence: 2, title: 'Cap 2' });
      expect(res[1].progress).toEqual({ done: 2, total: 3 });
      expect(res[1].lastActivityAt).toEqual(d(5));
      expect(res[1].nextChapter).toEqual({ uid: 'l-own-c3', sequence: 3, title: 'Cap 3' });
    });

    it('la consulta pública lleva isPublic en el where y el progreso se acota al usuario', async () => {
      await service.getInProgress(USER);

      expect(prisma.lessonProgress.findMany.mock.calls[0][0].where).toEqual({
        userId: USER,
      });
      expect(prisma.lessons.findMany.mock.calls[1][0].where).toEqual({
        uid: { in: ['l-pub'] },
        isPublic: true,
        isActive: true,
      });
      expect(prisma.chapters.findMany).toHaveBeenCalledTimes(2);
      // Los capítulos fuera del tenant se piden SOLO para lecciones que salieron
      // de la consulta con isPublic: true. Si esta lista crece, es una fuga.
      expect(prisma.chapters.findMany.mock.calls[1][0].where.lessonId).toEqual({ in: ['l-pub'] });
    });

    it('sin progreso no consulta lecciones', async () => {
      prisma.lessonProgress.findMany.mockResolvedValue([]);
      expect(await service.getInProgress(USER)).toEqual([]);
      expect(prisma.lessons.findMany).not.toHaveBeenCalled();
    });
  });
});
