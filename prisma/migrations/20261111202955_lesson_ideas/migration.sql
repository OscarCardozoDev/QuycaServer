-- CreateTable
CREATE TABLE "LessonIdea" (
    "uid" UUID NOT NULL,
    "lessonId" UUID NOT NULL,
    "chapterId" UUID NOT NULL,
    "anchorBlockId" VARCHAR(64),
    "authorId" UUID NOT NULL,
    "text" VARCHAR(255) NOT NULL,
    "linkUrl" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "editedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,

    CONSTRAINT "LessonIdea_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "LessonIdeaHeart" (
    "ideaId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonIdeaHeart_pkey" PRIMARY KEY ("ideaId","userId")
);

-- CreateIndex
CREATE INDEX "LessonIdea_chapterId_createdAt_idx" ON "LessonIdea"("chapterId", "createdAt");

-- AddForeignKey
ALTER TABLE "LessonIdea" ADD CONSTRAINT "LessonIdea_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lessons"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonIdea" ADD CONSTRAINT "LessonIdea_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapters"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonIdea" ADD CONSTRAINT "LessonIdea_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonIdeaHeart" ADD CONSTRAINT "LessonIdeaHeart_ideaId_fkey" FOREIGN KEY ("ideaId") REFERENCES "LessonIdea"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonIdeaHeart" ADD CONSTRAINT "LessonIdeaHeart_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
