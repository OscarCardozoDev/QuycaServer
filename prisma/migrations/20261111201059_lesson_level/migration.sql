-- CreateEnum
CREATE TYPE "LessonLevel" AS ENUM ('PRINCIPIANTE', 'INTERMEDIO', 'AVANZADO');

-- AlterTable
ALTER TABLE "Lessons" ADD COLUMN     "level" "LessonLevel";
