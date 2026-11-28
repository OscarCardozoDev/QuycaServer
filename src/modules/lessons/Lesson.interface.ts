import type { LessonLevel } from 'src/generated/prisma/client';

export interface CreateLessonUseCase {
  title: string;
  summary?: string;
  categoryId?: string;
  groupId?: string;
  level?: LessonLevel;
  authorId: string;
  institutionId: string;
}

export interface UpdateLessonUseCase {
  lessonId: string;
  userId: string;
  contextRole: string;
  data: {
    title?: string;
    summary?: string;
    categoryId?: string;
    coverPhotoId?: string;
    level?: LessonLevel;
  };
}

export interface ReviewLessonUseCase {
  lessonId: string;
  reviewerId: string;
  approve: boolean;
  feedback?: string;
}
