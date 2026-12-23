-- DropIndex
DROP INDEX "LessonStudyItem_lessonId_userId_slug_isRecommendation_key";

-- AlterTable
ALTER TABLE "LessonStudyItem" ADD COLUMN     "config" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "configKey" VARCHAR(64) NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "LessonStudyItem_lessonId_userId_slug_isRecommendation_confi_key" ON "LessonStudyItem"("lessonId", "userId", "slug", "isRecommendation", "configKey");
