import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ChapterService } from '../Chapter.service';
import { LessonService } from '../Lesson.service';
import { ChapterCheckParamsDto } from '../Chapter.dto';
import { PrismaService } from 'src/prisma/prisma.service';

const LESSON = 'l-guitarra';
const LECTOR = 'u-estudiante';

describe('LessonService.readChapter — checkedBlocks', () => {
  let service: LessonService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      lessons: {
        findUnique: jest.fn().mockResolvedValue({
          uid: LESSON,
          authorId: 'u-autor',
          institutionStatus: 'APPROVED',
        }),
        findFirst: jest.fn(),
      },
      chapters: {
        findMany: jest.fn().mockResolvedValue([{ uid: 'cap-1' }, { uid: 'cap-2' }]),
      },
      lessonProgress: { findMany: jest.fn().mockResolvedValue([]) },
      lessonChecklistMark: {
        findMany: jest.fn().mockResolvedValue([{ blockId: 'b-1' }, { blockId: 'b-2' }]),
      },
    };
    const module = await Test.createTestingModule({
      providers: [LessonService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(LessonService);
  });

  it('devuelve los blockId marcados por quien lee', async () => {
    const result = await service.readChapter(LESSON, 'cap-2', LECTOR, 'student');
    expect(result.checkedBlocks).toEqual(['b-1', 'b-2']);
  });

  // Sin userId la consulta devolvería las casillas de todo el mundo.
  it('la consulta lleva userId y chapterId explícitos, una sola vez', async () => {
    await service.readChapter(LESSON, 'cap-2', LECTOR, 'student');
    expect(prisma.lessonChecklistMark.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.lessonChecklistMark.findMany.mock.calls[0][0].where).toEqual({
      userId: LECTOR,
      chapterId: 'cap-2',
    });
  });

  it('readChapters no consulta las casillas', async () => {
    await service.readChapters(LESSON, LECTOR, 'student');
    expect(prisma.lessonChecklistMark.findMany).not.toHaveBeenCalled();
  });
});

describe('ChapterService.check / uncheck', () => {
  let service: ChapterService;
  let prisma: any;
  let lessonService: any;

  beforeEach(async () => {
    prisma = {
      lessonChecklistMark: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      lessonProgress: { upsert: jest.fn() },
    };
    lessonService = {
      readChapter: jest.fn().mockResolvedValue({ chapter: { uid: 'cap-uid-real' } }),
    };
    const module = await Test.createTestingModule({
      providers: [
        ChapterService,
        { provide: PrismaService, useValue: prisma },
        { provide: LessonService, useValue: lessonService },
      ],
    }).compile();
    service = module.get(ChapterService);
  });

  it('PUT guarda con chapter.uid resuelto y skipDuplicates', async () => {
    await service.check(LESSON, 'param-crudo', 'b-1', LECTOR, 'student');

    expect(lessonService.readChapter).toHaveBeenCalledWith(
      LESSON, 'param-crudo', LECTOR, 'student',
    );
    expect(prisma.lessonChecklistMark.createMany).toHaveBeenCalledWith({
      data: [{ userId: LECTOR, chapterId: 'cap-uid-real', blockId: 'b-1' }],
      skipDuplicates: true,
    });
  });

  it('DELETE borra con deleteMany y no falla si no había fila', async () => {
    await expect(
      service.uncheck(LESSON, 'param-crudo', 'b-1', LECTOR, 'student'),
    ).resolves.toEqual({ success: true });
    expect(prisma.lessonChecklistMark.deleteMany).toHaveBeenCalledWith({
      where: { userId: LECTOR, chapterId: 'cap-uid-real', blockId: 'b-1' },
    });
  });

  it('capítulo no legible o ajeno: 404 y no escribe nada', async () => {
    lessonService.readChapter.mockRejectedValue(new NotFoundException());

    await expect(
      service.check(LESSON, 'cap-x', 'b-1', LECTOR, 'student'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.uncheck(LESSON, 'cap-x', 'b-1', LECTOR, 'student'),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(prisma.lessonChecklistMark.createMany).not.toHaveBeenCalled();
    expect(prisma.lessonChecklistMark.deleteMany).not.toHaveBeenCalled();
  });

  it('marcar no toca lessonProgress', async () => {
    await service.check(LESSON, 'cap-1', 'b-1', LECTOR, 'student');
    await service.uncheck(LESSON, 'cap-1', 'b-1', LECTOR, 'student');
    expect(prisma.lessonProgress.upsert).not.toHaveBeenCalled();
  });
});

describe('ChapterCheckParamsDto.blockId', () => {
  const check = async (blockId: string) =>
    validate(plainToInstance(ChapterCheckParamsDto, { lessonId: 'l', uid: 'c', blockId }));

  it('acepta UUIDs y ids con guiones', async () => {
    expect(await check('c7b1e8a2-0f34-4d6e-9a51-2b7d3f1e4a90')).toHaveLength(0);
    expect(await check('todo_1-a')).toHaveLength(0);
    expect(await check('a'.repeat(64))).toHaveLength(0);
  });

  it.each([['../x'], ['a'.repeat(65)], [''], ['a b'], ['a/b']])(
    'rechaza %j',
    async (bad) => {
      expect((await check(bad)).length).toBeGreaterThan(0);
    },
  );
});
