ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'DRAFT' BEFORE 'PENDING';
ALTER TYPE "EventStatus" ADD VALUE IF NOT EXISTS 'AWAITING_VENUE' AFTER 'PENDING';
ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'LAUNCH' BEFORE 'OTHER';
CREATE TYPE "LocationKind" AS ENUM ('VENUE', 'EXTERNAL', 'VIRTUAL');

ALTER TABLE "Events"
  ALTER COLUMN "description" DROP NOT NULL,
  ALTER COLUMN "startDate" DROP NOT NULL,
  ADD COLUMN "locationKind" "LocationKind" NOT NULL DEFAULT 'EXTERNAL',
  ADD COLUMN "venueId" UUID,
  ADD COLUMN "placeName" VARCHAR(120),
  ADD COLUMN "address" VARCHAR(200);
UPDATE "Events" SET "locationKind" = 'VIRTUAL' WHERE "isVirtual" = true;
ALTER TABLE "Events" DROP COLUMN "isVirtual";
CREATE INDEX "Events_venueId_startDate_idx" ON "Events"("venueId", "startDate");
CREATE INDEX "Events_createdById_status_idx" ON "Events"("createdById", "status");

CREATE TABLE "EventStatusChange" (
  "uid" UUID NOT NULL,
  "institutionId" UUID NOT NULL,
  "eventId" UUID NOT NULL,
  "from" "EventStatus",
  "to" "EventStatus" NOT NULL,
  "byUserId" UUID,
  "reason" VARCHAR(60),
  "note" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EventStatusChange_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "EventStatusChange_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Events"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "EventStatusChange_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "EventStatusChange_institutionId_idx" ON "EventStatusChange"("institutionId");
CREATE INDEX "EventStatusChange_eventId_createdAt_idx" ON "EventStatusChange"("eventId", "createdAt");
