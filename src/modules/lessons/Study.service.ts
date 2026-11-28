import { BadRequestException, Injectable, Inject } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { LessonService } from './Lesson.service';
import {
  MAX_STUDY_MINE,
  MAX_STUDY_RECOMMENDATIONS,
  MIN_STUDY_STUDENTS,
} from './Lesson.constants';

@Injectable()
export class StudyService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly lessonService: LessonService,
  ) {}

  async read(lessonId: string, userId: string, contextRole: string) {
    // Primero el acceso: un lessonId que no salió de aquí nunca llega a la tabla.
    const lesson = await this.lessonService.getReadableLesson(lessonId, userId, contextRole);

    const recs = await this.prisma.lessonStudyItem.findMany({
      where: { lessonId: lesson.uid, isRecommendation: true },
      orderBy: { createdAt: 'asc' },
      select: { slug: true },
    });
    const recommendations = recs.map((r) => r.slug);

    const mineRows = await this.prisma.lessonStudyItem.findMany({
      where: { lessonId: lesson.uid, userId, isRecommendation: false },
      orderBy: { createdAt: 'asc' },
      select: { slug: true },
    });

    const groups = await this.prisma.lessonStudyItem.groupBy({
      by: ['slug'],
      where: {
        lessonId: lesson.uid,
        isRecommendation: false,
        slug: { notIn: recommendations },
      },
      _count: { slug: true },
      having: { slug: { _count: { gte: MIN_STUDY_STUDENTS } } },
    });
    const others = groups
      .map((g) => ({ slug: g.slug, students: g._count.slug }))
      .sort((a, b) => b.students - a.students);

    return { recommendations, others, mine: mineRows.map((r) => r.slug) };
  }

  async addMine(lessonId: string, slug: string, userId: string, contextRole: string) {
    const lesson = await this.lessonService.getReadableLesson(lessonId, userId, contextRole);
    const where = { lessonId: lesson.uid, userId, isRecommendation: false };
    const existing = await this.prisma.lessonStudyItem.findFirst({ where: { ...where, slug } });
    if (!existing) {
      const count = await this.prisma.lessonStudyItem.count({ where });
      if (count >= MAX_STUDY_MINE) {
        throw new BadRequestException(
          `Solo puedes tener ${MAX_STUDY_MINE} herramientas en tu lista por lección. Quita una para agregar otra.`,
        );
      }
      // skipDuplicates: un doble clic manda dos PUT que pasan juntos el findFirst; el segundo no hace nada.
      await this.prisma.lessonStudyItem.createMany({ data: { ...where, slug }, skipDuplicates: true });
    }
    return { success: true };
  }

  async removeMine(lessonId: string, slug: string, userId: string, contextRole: string) {
    const lesson = await this.lessonService.getReadableLesson(lessonId, userId, contextRole);
    await this.prisma.lessonStudyItem.deleteMany({
      where: { lessonId: lesson.uid, userId, slug, isRecommendation: false },
    });
    return { success: true };
  }

  // Recomendar no pasa por markForReview: no cambia el contenido que se aprueba.
  async addRecommendation(lessonId: string, slug: string, userId: string, contextRole: string) {
    const lesson = await this.lessonService.assertCanEditLesson(lessonId, userId, contextRole);
    const where = { lessonId: lesson.uid, isRecommendation: true };
    const existing = await this.prisma.lessonStudyItem.findFirst({ where: { ...where, slug } });
    if (!existing) {
      const count = await this.prisma.lessonStudyItem.count({ where });
      if (count >= MAX_STUDY_RECOMMENDATIONS) {
        throw new BadRequestException(
          `Una lección recomienda como máximo ${MAX_STUDY_RECOMMENDATIONS} herramientas. Quita una para agregar otra.`,
        );
      }
      await this.prisma.lessonStudyItem.createMany({ data: { ...where, slug, userId }, skipDuplicates: true });
    }
    return { success: true };
  }

  async removeRecommendation(lessonId: string, slug: string, userId: string, contextRole: string) {
    const lesson = await this.lessonService.assertCanEditLesson(lessonId, userId, contextRole);
    await this.prisma.lessonStudyItem.deleteMany({
      where: { lessonId: lesson.uid, slug, isRecommendation: true },
    });
    return { success: true };
  }
}
