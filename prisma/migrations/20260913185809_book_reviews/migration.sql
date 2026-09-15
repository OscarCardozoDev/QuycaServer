-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateTable
CREATE TABLE "Book" (
    "uid" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "author" VARCHAR(150) NOT NULL,
    "genre" VARCHAR(80),
    "publishedAt" INTEGER,
    "pages" INTEGER,
    "slug" VARCHAR(360) NOT NULL,
    "coverPhotoId" UUID,
    "institutionId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Book_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "BookReview" (
    "uid" UUID NOT NULL,
    "bookId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'DRAFT',
    "rating" SMALLINT,
    "startedAt" DATE,
    "finishedAt" DATE,
    "blocks" JSONB NOT NULL DEFAULT '[]',
    "institutionId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BookReview_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE INDEX "Book_institutionId_idx" ON "Book"("institutionId");

-- CreateIndex
CREATE UNIQUE INDEX "Book_institutionId_slug_key" ON "Book"("institutionId", "slug");

-- CreateIndex
CREATE INDEX "BookReview_institutionId_authorId_isActive_idx" ON "BookReview"("institutionId", "authorId", "isActive");

-- CreateIndex
CREATE INDEX "BookReview_bookId_idx" ON "BookReview"("bookId");

-- CreateIndex
CREATE UNIQUE INDEX "BookReview_authorId_bookId_key" ON "BookReview"("authorId", "bookId");

-- AddForeignKey
ALTER TABLE "Book" ADD CONSTRAINT "Book_coverPhotoId_fkey" FOREIGN KEY ("coverPhotoId") REFERENCES "Photos"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Book" ADD CONSTRAINT "Book_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookReview" ADD CONSTRAINT "BookReview_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookReview" ADD CONSTRAINT "BookReview_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookReview" ADD CONSTRAINT "BookReview_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
