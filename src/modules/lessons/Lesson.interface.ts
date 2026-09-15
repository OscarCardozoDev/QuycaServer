export interface CreateLessonUseCase {
  title: string;
  summary?: string;
  categoryId?: string;
  groupId?: string;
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
  };
}

export interface ReviewLessonUseCase {
  lessonId: string;
  reviewerId: string;
  approve: boolean;
  feedback?: string;
}
