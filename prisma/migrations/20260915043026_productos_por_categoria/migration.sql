
-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('IMAGE', 'AUDIO', 'VIDEO', 'TEXT');

-- CreateEnum
CREATE TYPE "ReleaseType" AS ENUM ('SINGLE', 'EP', 'ALBUM');

-- AlterTable
ALTER TABLE "GroupCategory" ADD COLUMN     "mediaKinds" "MediaKind"[] DEFAULT ARRAY['IMAGE']::"MediaKind"[],
ADD COLUMN     "metadataSchema" VARCHAR(30);

-- AlterTable
ALTER TABLE "Products" ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "releaseType" "ReleaseType",
ADD COLUMN     "videoUrl" VARCHAR(500);

-- CreateTable
CREATE TABLE "Track" (
    "uid" UUID NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "trackNo" INTEGER NOT NULL,
    "audioUrl" VARCHAR(500) NOT NULL,
    "durationSec" INTEGER,
    "lyrics" TEXT,
    "productId" UUID NOT NULL,
    "institutionId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Track_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "TrackAuthor" (
    "uid" UUID NOT NULL,
    "trackId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "isAuthor" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TrackAuthor_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE INDEX "Track_institutionId_idx" ON "Track"("institutionId");

-- CreateIndex
CREATE INDEX "Track_productId_trackNo_idx" ON "Track"("productId", "trackNo");

-- CreateIndex
CREATE UNIQUE INDEX "TrackAuthor_trackId_userId_key" ON "TrackAuthor"("trackId", "userId");

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Products"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackAuthor" ADD CONSTRAINT "TrackAuthor_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackAuthor" ADD CONSTRAINT "TrackAuthor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Users"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

