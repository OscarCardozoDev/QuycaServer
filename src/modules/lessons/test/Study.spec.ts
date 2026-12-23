import 'reflect-metadata';
import {
  ArgumentMetadata,
  BadRequestException,
  ConflictException,
  ExecutionContext,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from 'src/prisma/prisma.service';
import { SqlInjectionGuard } from 'src/guards/sql.guard';
import { LessonService } from '../Lesson.service';
import { StudyService } from '../Study.service';
import { configKeyOf, StudyConfigGuard } from '../Study.config';
import { StudyConfigDto, StudyItemDto, StudyItemParamsDto } from '../Study.dto';

const LESSON = 'l-1';
const USER = 'u-lector';
const ITEM = 'i-1';

// Las mismas opciones que el pipe global de main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});
const http = (request: object) =>
  ({
    switchToHttp: () => ({ getRequest: () => request }),
  }) as unknown as ExecutionContext;
// Como la ruta real: guard y después el pipe.
const body = async (
  metatype: ArgumentMetadata['metatype'],
  value: unknown,
): Promise<StudyItemDto> => {
  new StudyConfigGuard().canActivate(http({ body: value }));
  return (await pipe.transform(value, {
    type: 'body',
    metatype,
  })) as StudyItemDto;
};
// JSON.parse, como express: `__proto__` queda como llave propia.
const item = (config: string) =>
  JSON.parse(`{"slug":"metronomo","config":${config}}`) as unknown;

describe('StudyService', () => {
  let service: StudyService;
  let prisma: any;
  let lessons: {
    getReadableLesson: jest.Mock;
    assertCanEditLesson: jest.Mock;
    markForReview: jest.Mock;
  };

  beforeEach(async () => {
    prisma = {
      lessonStudyItem: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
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

  describe('forma de config', () => {
    const twelve = JSON.stringify(
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i])),
    );
    const thirteen = JSON.stringify(
      Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, i])),
    );
    const heavy = JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`k${i}`, 'ñ'.repeat(40)]),
      ),
    );

    it.each([
      '{}',
      '{"toString":1}',
      '{"bpm":80,"meter":"3/4","patron":"1-2-3-2-1","notacion":"Do Re Mi","nivel":""}',
      `{"a":"${'x'.repeat(40)}"}`,
      twelve,
    ])('acepta %s sin transformarla', async (config) => {
      const dto = await body(StudyItemDto, item(config));
      expect(dto.config).toEqual(JSON.parse(config));
      await expect(
        body(StudyConfigDto, { config: JSON.parse(config) as object }),
      ).resolves.toBeDefined();
    });

    it.each([
      'null',
      '[]',
      '"a"',
      '5',
      '{"a":null}',
      '{"a":true}',
      '{"a":[1]}',
      '{"a":{"b":1}}',
      '{"a":1e400}',
      `{"a":"${'x'.repeat(41)}"}`,
      `{"${'k'.repeat(41)}":1}`,
      '{"__proto__":"x"}',
      '{"constructor":"x"}',
      '{"prototype":1}',
      '{"a":"\\u0000"}',
      '{"a":"\\ud800"}',
      thirteen,
      heavy,
    ])('rechaza %s con 400', async (config) => {
      await expect(body(StudyItemDto, item(config))).rejects.toThrow(
        BadRequestException,
      );
    });

    it('POST admite omitirla y PATCH la exige', async () => {
      await expect(
        body(StudyItemDto, { slug: 'metronomo' }),
      ).resolves.toBeDefined();
      await expect(body(StudyConfigDto, {})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('un slug fuera de la lista, un campo de más o un id que no es uuid dan 400', async () => {
      await expect(body(StudyItemDto, { slug: 'hackeo' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        body(StudyItemDto, { slug: 'metronomo', userId: USER }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        pipe.transform(
          { lessonId: 'l-1', itemId: 'x' },
          { type: 'param', metatype: StudyItemParamsDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('SqlInjectionGuard deja pasar configuraciones legítimas', () => {
      const request = {
        query: {},
        params: {},
        body: {
          slug: 'escalera',
          config: {
            patron: '1-2-3-2-1',
            meter: '3/4',
            notas: 'Do Re Mi',
            nivel: '',
          },
        },
      };
      expect(new SqlInjectionGuard().canActivate(http(request))).toBe(true);
    });
  });

  it('configKey no depende del orden de las llaves y es "" sin ajustes', () => {
    expect(configKeyOf({ bpm: 80, meter: '3/4' })).toBe(
      configKeyOf({ meter: '3/4', bpm: 80 }),
    );
    expect(configKeyOf({ bpm: 80 })).not.toBe(configKeyOf({ bpm: 85 }));
    expect(configKeyOf({ bpm: 80 })).toMatch(/^[0-9a-f]{64}$/);
    expect(configKeyOf({})).toBe('');
  });

  describe('others', () => {
    it('cuenta personas por slug, desde 3, sin los recomendados y sin userIds', async () => {
      prisma.lessonStudyItem.findMany
        .mockResolvedValueOnce([{ uid: 'r', slug: 'metronomo', config: {} }])
        .mockResolvedValueOnce([{ uid: 'm', slug: 'escalera', config: {} }]);
      const pairs = (slug: string, n: number) =>
        Array.from({ length: n }, (_, i) => ({ slug, userId: `u-${i}` }));
      // Una sola persona con 3 configuraciones llega como un único par (slug, userId).
      prisma.lessonStudyItem.groupBy.mockResolvedValue([
        ...pairs('brazo-guitarra', 1),
        ...pairs('un-solo-aire', 2),
        ...pairs('sing-along', 3),
        ...pairs('color-mixing', 7),
      ]);

      const res = await service.read(LESSON, USER, 'student');

      expect(prisma.lessonStudyItem.groupBy.mock.calls[0][0]).toEqual({
        by: ['slug', 'userId'],
        where: {
          lessonId: LESSON,
          isRecommendation: false,
          slug: { notIn: ['metronomo'] },
        },
      });
      expect(res.others).toEqual([
        { slug: 'color-mixing', students: 7 },
        { slug: 'sing-along', students: 3 },
      ]);
      expect(res.recommendations).toEqual([
        { uid: 'r', slug: 'metronomo', config: {} },
      ]);
      expect(res.mine).toEqual([{ uid: 'm', slug: 'escalera', config: {} }]);
      expect(prisma.lessonStudyItem.findMany.mock.calls[1][0].where).toEqual({
        lessonId: LESSON,
        userId: USER,
        isRecommendation: false,
      });
      expect(JSON.stringify(res)).not.toMatch(/userId|"u-/);
    });
  });

  describe('agregar', () => {
    it('el mismo ítem con otra configuración busca y guarda su propia configKey', async () => {
      const config = { bpm: 80 };
      await service.addMine(
        LESSON,
        { slug: 'metronomo', config },
        USER,
        'student',
      );
      const where = { lessonId: LESSON, userId: USER, isRecommendation: false };
      expect(prisma.lessonStudyItem.findFirst).toHaveBeenCalledWith({
        where: { ...where, slug: 'metronomo', configKey: configKeyOf(config) },
      });
      expect(prisma.lessonStudyItem.createMany).toHaveBeenCalledWith({
        data: {
          ...where,
          slug: 'metronomo',
          config,
          configKey: configKeyOf(config),
        },
        skipDuplicates: true,
      });
    });

    it('el repetido exacto no crea fila ni cuenta contra el tope', async () => {
      prisma.lessonStudyItem.findFirst.mockResolvedValue({ uid: ITEM });
      prisma.lessonStudyItem.count.mockResolvedValue(12);
      await expect(
        service.addMine(LESSON, { slug: 'escalera' }, USER, 'student'),
      ).resolves.toEqual({ success: true });
      await expect(
        service.addRecommendation(
          LESSON,
          { slug: 'escalera' },
          USER,
          'director',
        ),
      ).resolves.toEqual({ success: true });
      expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
    });

    it.each([
      [
        'addMine',
        12,
        { lessonId: LESSON, userId: USER, isRecommendation: false },
      ],
      ['addRecommendation', 8, { lessonId: LESSON, isRecommendation: true }],
    ] as const)(
      '%s: el tope de %i cuenta filas, repeticiones incluidas',
      async (method, max, where) => {
        prisma.lessonStudyItem.count.mockResolvedValue(max);
        await expect(
          service[method](
            LESSON,
            { slug: 'metronomo', config: { bpm: 90 } },
            USER,
            'director',
          ),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.lessonStudyItem.count).toHaveBeenCalledWith({ where });
        expect(prisma.lessonStudyItem.createMany).not.toHaveBeenCalled();
      },
    );

    it('recomendar detecta el repetido por lección, guarda el autor y no llama a markForReview', async () => {
      await service.addRecommendation(
        LESSON,
        { slug: 'metronomo' },
        USER,
        'director',
      );
      expect(prisma.lessonStudyItem.findFirst).toHaveBeenCalledWith({
        where: {
          lessonId: LESSON,
          isRecommendation: true,
          slug: 'metronomo',
          configKey: '',
        },
      });
      expect(
        prisma.lessonStudyItem.createMany.mock.calls[0][0].data.userId,
      ).toBe(USER);
      expect(lessons.markForReview).not.toHaveBeenCalled();
    });
  });

  describe.each([
    [
      'updateMine',
      'removeMine',
      { lessonId: LESSON, userId: USER, isRecommendation: false },
    ],
    [
      'updateRecommendation',
      'removeRecommendation',
      { lessonId: LESSON, isRecommendation: true },
    ],
  ] as const)('%s / %s', (update, remove, list) => {
    const run = () =>
      service[update](LESSON, ITEM, { bpm: 90 }, USER, 'director');

    it('itemId de otra lección o de otra persona: 404 sin escribir', async () => {
      await expect(run()).rejects.toThrow(NotFoundException);
      expect(prisma.lessonStudyItem.findFirst.mock.calls[0][0].where).toEqual({
        ...list,
        uid: ITEM,
      });
      expect(prisma.lessonStudyItem.updateMany).not.toHaveBeenCalled();

      prisma.lessonStudyItem.deleteMany.mockResolvedValue({ count: 0 });
      await expect(
        service[remove](LESSON, ITEM, USER, 'director'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.lessonStudyItem.deleteMany).toHaveBeenCalledWith({
        where: { ...list, uid: ITEM },
      });
    });

    it('cambia y borra filtrando por la lista', async () => {
      prisma.lessonStudyItem.findFirst.mockResolvedValueOnce({
        uid: ITEM,
        slug: 'metronomo',
      });
      await expect(run()).resolves.toEqual({ success: true });
      expect(prisma.lessonStudyItem.updateMany).toHaveBeenCalledWith({
        where: { ...list, uid: ITEM },
        data: { config: { bpm: 90 }, configKey: configKeyOf({ bpm: 90 }) },
      });
      await expect(
        service[remove](LESSON, ITEM, USER, 'director'),
      ).resolves.toEqual({ success: true });
    });

    it('409 si ya hay otro igual', async () => {
      prisma.lessonStudyItem.findFirst
        .mockResolvedValueOnce({ uid: ITEM, slug: 'metronomo' })
        .mockResolvedValueOnce({ uid: 'otro' });
      await expect(run()).rejects.toThrow(ConflictException);
      expect(prisma.lessonStudyItem.findFirst.mock.calls[1][0].where).toEqual({
        ...list,
        slug: 'metronomo',
        configKey: configKeyOf({ bpm: 90 }),
        uid: { not: ITEM },
      });
      expect(prisma.lessonStudyItem.updateMany).not.toHaveBeenCalled();
    });

    it('409 si la carrera la detecta la clave única (P2002)', async () => {
      prisma.lessonStudyItem.findFirst.mockResolvedValueOnce({
        uid: ITEM,
        slug: 'metronomo',
      });
      prisma.lessonStudyItem.updateMany.mockRejectedValue({ code: 'P2002' });
      await expect(run()).rejects.toThrow(ConflictException);
    });
  });

  it('sin acceso a la lección no toca la tabla', async () => {
    lessons.getReadableLesson.mockRejectedValue(new NotFoundException());
    lessons.assertCanEditLesson.mockRejectedValue(new NotFoundException());
    const data = { slug: 'escalera' };
    const calls = [
      () => service.read(LESSON, USER, 'student'),
      () => service.addMine(LESSON, data, USER, 'student'),
      () => service.updateMine(LESSON, ITEM, {}, USER, 'student'),
      () => service.removeMine(LESSON, ITEM, USER, 'student'),
      () => service.addRecommendation(LESSON, data, USER, 'student'),
      () => service.updateRecommendation(LESSON, ITEM, {}, USER, 'student'),
      () => service.removeRecommendation(LESSON, ITEM, USER, 'student'),
    ];
    for (const c of calls) await expect(c()).rejects.toThrow(NotFoundException);
    for (const fn of Object.values<jest.Mock>(prisma.lessonStudyItem)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});
