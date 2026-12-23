import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import type { Prisma } from 'src/generated/prisma/client';
import { LessonService } from './Lesson.service';
import {
  MAX_STUDY_MINE,
  MAX_STUDY_RECOMMENDATIONS,
  MIN_STUDY_STUDENTS,
} from './Lesson.constants';
import { configKeyOf, type StudyConfig } from './Study.config';
import type { StudyItemDto } from './Study.dto';

const ITEM_SELECT = { uid: true, slug: true, config: true } as const;

/** Lista sobre la que se escribe: la lección ya verificada y, en la propia, la persona. */
type StudyList = {
  lessonId: string;
  isRecommendation: boolean;
  userId?: string;
};

const DUPLICATE = 'Ya tienes esa herramienta con los mismos ajustes.';

@Injectable()
export class StudyService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly lessonService: LessonService,
  ) {}

  async read(lessonId: string, userId: string, contextRole: string) {
    // Primero el acceso: un lessonId que no salió de aquí nunca llega a la tabla.
    const lesson = await this.lessonService.getReadableLesson(
      lessonId,
      userId,
      contextRole,
    );

    const recommendations = await this.prisma.lessonStudyItem.findMany({
      where: { lessonId: lesson.uid, isRecommendation: true },
      orderBy: { createdAt: 'asc' },
      select: ITEM_SELECT,
    });

    const mine = await this.prisma.lessonStudyItem.findMany({
      where: { lessonId: lesson.uid, userId, isRecommendation: false },
      orderBy: { createdAt: 'asc' },
      select: ITEM_SELECT,
    });

    // Una fila por par (slug, persona): repetir un ítem no infla el conteo.
    // ponytail: se cuenta en memoria; SQL crudo con count(distinct) si una lección junta miles.
    const pairs = await this.prisma.lessonStudyItem.groupBy({
      by: ['slug', 'userId'],
      where: {
        lessonId: lesson.uid,
        isRecommendation: false,
        slug: { notIn: recommendations.map((r) => r.slug) },
      },
    });
    const students = new Map<string, number>();
    for (const { slug } of pairs)
      students.set(slug, (students.get(slug) ?? 0) + 1);
    const others = [...students]
      .filter(([, n]) => n >= MIN_STUDY_STUDENTS)
      .map(([slug, n]) => ({ slug, students: n }))
      .sort((a, b) => b.students - a.students);

    return { recommendations, others, mine };
  }

  async addMine(
    lessonId: string,
    item: StudyItemDto,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.getReadableLesson(
      lessonId,
      userId,
      contextRole,
    );
    return this.add(
      { lessonId: lesson.uid, userId, isRecommendation: false },
      userId,
      item,
      MAX_STUDY_MINE,
      `Solo puedes tener ${MAX_STUDY_MINE} herramientas en tu lista por lección. Quita una para agregar otra.`,
    );
  }

  async updateMine(
    lessonId: string,
    itemId: string,
    config: StudyConfig,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.getReadableLesson(
      lessonId,
      userId,
      contextRole,
    );
    return this.update(
      { lessonId: lesson.uid, userId, isRecommendation: false },
      itemId,
      config,
    );
  }

  async removeMine(
    lessonId: string,
    itemId: string,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.getReadableLesson(
      lessonId,
      userId,
      contextRole,
    );
    return this.remove(
      { lessonId: lesson.uid, userId, isRecommendation: false },
      itemId,
    );
  }

  // Recomendar no pasa por markForReview: no cambia el contenido que se aprueba.
  async addRecommendation(
    lessonId: string,
    item: StudyItemDto,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.assertCanEditLesson(
      lessonId,
      userId,
      contextRole,
    );
    // La lista es de la lección, no de quien recomienda: `userId` solo queda como autor.
    return this.add(
      { lessonId: lesson.uid, isRecommendation: true },
      userId,
      item,
      MAX_STUDY_RECOMMENDATIONS,
      `Una lección recomienda como máximo ${MAX_STUDY_RECOMMENDATIONS} herramientas. Quita una para agregar otra.`,
    );
  }

  async updateRecommendation(
    lessonId: string,
    itemId: string,
    config: StudyConfig,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.assertCanEditLesson(
      lessonId,
      userId,
      contextRole,
    );
    return this.update(
      { lessonId: lesson.uid, isRecommendation: true },
      itemId,
      config,
    );
  }

  async removeRecommendation(
    lessonId: string,
    itemId: string,
    userId: string,
    contextRole: string,
  ) {
    const lesson = await this.lessonService.assertCanEditLesson(
      lessonId,
      userId,
      contextRole,
    );
    return this.remove(
      { lessonId: lesson.uid, isRecommendation: true },
      itemId,
    );
  }

  private async add(
    list: StudyList,
    userId: string,
    item: StudyItemDto,
    max: number,
    full: string,
  ) {
    const config = item.config ?? {};
    const configKey = configKeyOf(config);
    const existing = await this.prisma.lessonStudyItem.findFirst({
      where: { ...list, slug: item.slug, configKey },
    });
    if (!existing) {
      if ((await this.prisma.lessonStudyItem.count({ where: list })) >= max) {
        throw new BadRequestException(full);
      }
      // skipDuplicates: un doble clic manda dos POST que pasan juntos el findFirst; el segundo no hace nada.
      await this.prisma.lessonStudyItem.createMany({
        data: { ...list, userId, slug: item.slug, config, configKey },
        skipDuplicates: true,
      });
    }
    return { success: true };
  }

  private async update(list: StudyList, itemId: string, config: StudyConfig) {
    const where: Prisma.LessonStudyItemWhereInput = { ...list, uid: itemId };
    const item = await this.prisma.lessonStudyItem.findFirst({
      where,
      select: ITEM_SELECT,
    });
    if (!item) throw new NotFoundException('Herramienta no encontrada.');

    const configKey = configKeyOf(config);
    const twin = await this.prisma.lessonStudyItem.findFirst({
      where: { ...list, slug: item.slug, configKey, uid: { not: itemId } },
    });
    if (twin) throw new ConflictException(DUPLICATE);

    try {
      const { count } = await this.prisma.lessonStudyItem.updateMany({
        where,
        data: { config, configKey },
      });
      if (count === 0)
        throw new NotFoundException('Herramienta no encontrada.');
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(DUPLICATE);
      throw e;
    }
    return { success: true };
  }

  private async remove(list: StudyList, itemId: string) {
    const { count } = await this.prisma.lessonStudyItem.deleteMany({
      where: { ...list, uid: itemId },
    });
    if (count === 0) throw new NotFoundException('Herramienta no encontrada.');
    return { success: true };
  }
}
