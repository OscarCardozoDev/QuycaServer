-- CreateTable
CREATE TABLE "LessonStudyItem" (
    "uid" UUID NOT NULL,
    "lessonId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "slug" VARCHAR(40) NOT NULL,
    "isRecommendation" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonStudyItem_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE INDEX "LessonStudyItem_lessonId_slug_idx" ON "LessonStudyItem"("lessonId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "LessonStudyItem_lessonId_userId_slug_isRecommendation_key" ON "LessonStudyItem"("lessonId", "userId", "slug", "isRecommendation");

-- AddForeignKey
ALTER TABLE "LessonStudyItem" ADD CONSTRAINT "LessonStudyItem_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lessons"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonStudyItem" ADD CONSTRAINT "LessonStudyItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
