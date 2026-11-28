-- CreateTable
CREATE TABLE "LessonChecklistMark" (
    "userId" UUID NOT NULL,
    "chapterId" UUID NOT NULL,
    "blockId" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LessonChecklistMark_pkey" PRIMARY KEY ("userId","chapterId","blockId")
);

-- AddForeignKey
ALTER TABLE "LessonChecklistMark" ADD CONSTRAINT "LessonChecklistMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LessonChecklistMark" ADD CONSTRAINT "LessonChecklistMark_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapters"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
