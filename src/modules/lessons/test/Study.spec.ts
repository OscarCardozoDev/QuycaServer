import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from 'src/prisma/prisma.service';
import { LessonService } from '../Lesson.service';
import { StudyService } from '../Study.service';
import { StudySlugParamsDto } from '../Study.dto';

const LESSON = 'l-1';
const USER = 'u-lector';

describe('StudyService', () => {
  let service: StudyService;
  let prisma: any;
  let lessons: { getReadableLesson: jest.Mock; assertCanEditLesson: jest.Mock; markForReview: jest.Mock };

  beforeEach(async () => {
    prisma = {
      lessonStudyItem: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    lessons = {
      getReadableLesson: jest.fn().mockResolvedValue({ uid: LESSON }),
      assertCanEditLesson: jest.fn().mockResolvedValue({ uid: LESSON }),
      markForReview: jest.fn(),
    };
    const module = await Test.createTestingModule({
      providers: [
        StudyService,
        { provide: PrismaService, useValue: prisma },
        { provide: LessonService, useValue: lessons },
      ],
    }).compile();
    service = module.get(StudyService);
  });

  it('un slug fuera de la lista da 400 en el DTO', async () => {
    const bad = plainToInstance(StudySlugParamsDto, { lessonId: LESSON, slug: 'hackeo' });
    const ok = plainToInstance(StudySlugParamsDto, { lessonId: LESSON, slug: 'metronomo' });
    expect((await validate(bad)).length).toBe(1);
    expect(await validate(ok)).toHaveLength(0);
  });

  describe('others', () => {
    it('pide al motor solo slugs con 3+ estudiantes, sin los recomendados, y no filtra userIds', async () => {
      prisma.lessonStudyItem.findMany
        .mockResolvedValueOnce([{ slug: 'metronomo' }]) // recomendaciones
        .mockResolvedValueOnce([{ slug: 'escalera' }]); // mine
      prisma.lessonStudyItem.groupBy.mockResolvedValue([
        { slug: 'sing-along', _count: { slug: 3 } },
        { slug: 'color-mixing', _count: { slug: 7 } },
      ]);

      const res = await service.read(LESSON, USER, 'student');

      const args = prisma.lessonStudyItem.groupBy.mock.calls[0][0];
      expect(args.having).toEqual({ slug: { _count: { gte: 3 } } });
      expect(args.where).toEqual({
        lessonId: LESSON,
        isRecommendation: false,
        slug: { notIn: ['metronomo'] },
      });
      expect(res.others).toEqual([
        { slug: 'color-mixing', students: 7 },
        { slug: 'sing-along', students: 3 },
      ]);
      expect(res.recommendations).toEqual(['metronomo']);
      expect(res.mine).toEqual(['escalera']);
      expect(JSON.stringify(res)).not.toMatch(/userId|"u-/);
    });

    it('"mine" siempre lleva userId', async () => {
      await service.read(LESSON, USER, 'student');
      const mineWhere = prisma.lessonStudyItem.findMany.mock.calls[1][0].where;
      expect(mineWhere).toEqual({ lessonId: LESSON, userId: USER, isRecommendation: false });
    });
  });

  describe('recomendar', () => {
    it('propaga el error de assertCanEditLesson y no escribe', async () => {
      lessons.assertCanEditLesson.mockRejectedValue(new NotFoundException());
      await expect(service.addRecommendation(LESSON, 'metronomo', USER, 'student')).rejects.toThrow(NotFoundException);
      await expect(service.removeRecommendation(LESSON, 'metronomo', USER, 'student')).rejects.toThrow(NotFoundException);
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
      expect(prisma.lessonStudyItem.deleteMany).not.toHaveBeenCalled();
    });

    it('con el tope de 8 da 400', async () => {
      prisma.lessonStudyItem.count.mockResolvedValue(8);
      await expect(service.addRecommendation(LESSON, 'metronomo', USER, 'director')).rejects.toThrow(BadRequestException);
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
    });

    it('no llama a markForReview y guarda quién recomienda', async () => {
      await service.addRecommendation(LESSON, 'metronomo', USER, 'director');
      await service.removeRecommendation(LESSON, 'metronomo', USER, 'director');
      expect(lessons.markForReview).not.toHaveBeenCalled();
      expect(prisma.lessonStudyItem.createMany).toHaveBeenCalledWith({
        data: { lessonId: LESSON, isRecommendation: true, slug: 'metronomo', userId: USER },
        skipDuplicates: true,
      });
    });

    it('PUT repetido no duplica ni cuenta contra el tope', async () => {
      prisma.lessonStudyItem.findFirst.mockResolvedValue({ uid: 'x' });
      prisma.lessonStudyItem.count.mockResolvedValue(8);
      await expect(service.addRecommendation(LESSON, 'metronomo', USER, 'director')).resolves.toEqual({ success: true });
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
    });
  });

  describe('mine', () => {
    it('con el tope de 12 da 400', async () => {
      prisma.lessonStudyItem.count.mockResolvedValue(12);
      await expect(service.addMine(LESSON, 'escalera', USER, 'student')).rejects.toThrow(BadRequestException);
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
    });

    it('PUT repetido es idempotente aunque la lista esté llena', async () => {
      prisma.lessonStudyItem.findFirst.mockResolvedValue({ uid: 'x' });
      prisma.lessonStudyItem.count.mockResolvedValue(12);
      await expect(service.addMine(LESSON, 'escalera', USER, 'student')).resolves.toEqual({ success: true });
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
    });

    it('DELETE de algo que no existe responde igual y filtra por userId', async () => {
      await expect(service.removeMine(LESSON, 'escalera', USER, 'student')).resolves.toEqual({ success: true });
      expect(prisma.lessonStudyItem.deleteMany).toHaveBeenCalledWith({
        where: { lessonId: LESSON, userId: USER, slug: 'escalera', isRecommendation: false },
      });
    });
  });

  describe('lección no legible', () => {
    it('da 404 en todos los endpoints sin tocar lessonStudyItem', async () => {
      lessons.getReadableLesson.mockRejectedValue(new NotFoundException());
      lessons.assertCanEditLesson.mockRejectedValue(new NotFoundException());
      const calls = [
        () => service.read(LESSON, USER, 'student'),
        () => service.addMine(LESSON, 'escalera', USER, 'student'),
        () => service.removeMine(LESSON, 'escalera', USER, 'student'),
        () => service.addRecommendation(LESSON, 'escalera', USER, 'student'),
        () => service.removeRecommendation(LESSON, 'escalera', USER, 'student'),
      ];
      for (const c of calls) await expect(c()).rejects.toThrow(NotFoundException);
      for (const fn of Object.values(prisma.lessonStudyItem) as jest.Mock[]) {
        expect(fn).not.toHaveBeenCalled();
      }
    });
  });
});
