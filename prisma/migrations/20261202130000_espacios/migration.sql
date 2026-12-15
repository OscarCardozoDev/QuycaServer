ALTER TYPE "InstitutionType" ADD VALUE IF NOT EXISTS 'VENUE';
CREATE TYPE "VenueKind" AS ENUM ('AUDITORIUM', 'CAFE', 'MUSEUM', 'GALLERY', 'THEATER', 'HALL', 'OTHER');
CREATE TYPE "VenueAmenity" AS ENUM ('SOUND', 'LIGHTING', 'PROJECTOR', 'STAGE', 'DRESSING_ROOM', 'PIANO', 'ACCESSIBILITY', 'ACCESSIBLE_RESTROOM', 'PARKING', 'WIFI');
CREATE TYPE "VenuePhotoKind" AS ENUM ('PHOTO', 'FLOOR_PLAN');
CREATE TYPE "BookingStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'EXPIRED');

CREATE TABLE "Venue" (
  "uid" UUID NOT NULL,
  "institutionId" UUID NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "slug" VARCHAR(60) NOT NULL,
  "kind" "VenueKind" NOT NULL,
  "description" VARCHAR(1000) NOT NULL,
  "city" VARCHAR(80) NOT NULL,
  "address" VARCHAR(200) NOT NULL,
  "latitude" DOUBLE PRECISION NOT NULL,
  "longitude" DOUBLE PRECISION NOT NULL,
  "seats" INTEGER,
  "standingCapacity" INTEGER,
  "areaM2" INTEGER,
  "layout" VARCHAR(1000),
  "amenities" "VenueAmenity"[],
  "contactPhone" VARCHAR(30) NOT NULL,
  "contactEmail" VARCHAR(120),
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "isBookable" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Venue_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "Venue_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Venue_slug_key" ON "Venue"("slug");
CREATE INDEX "Venue_institutionId_idx" ON "Venue"("institutionId");
CREATE INDEX "Venue_city_isPublished_isBookable_isActive_idx" ON "Venue"("city", "isPublished", "isBookable", "isActive");

CREATE TABLE "VenuePhoto" (
  "uid" UUID NOT NULL,
  "venueId" UUID NOT NULL,
  "photoId" UUID NOT NULL,
  "kind" "VenuePhotoKind" NOT NULL DEFAULT 'PHOTO',
  "order" INTEGER NOT NULL,
  CONSTRAINT "VenuePhoto_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "VenuePhoto_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenuePhoto_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "Photos"("uid") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "VenuePhoto_venueId_photoId_key" ON "VenuePhoto"("venueId", "photoId");

CREATE TABLE "VenueSchedule" (
  "uid" UUID NOT NULL,
  "venueId" UUID NOT NULL,
  "dayOfWeek" INTEGER NOT NULL,
  "opensMin" INTEGER NOT NULL,
  "closesMin" INTEGER NOT NULL,
  CONSTRAINT "VenueSchedule_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "VenueSchedule_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenueSchedule_range" CHECK ("dayOfWeek" BETWEEN 0 AND 6 AND "opensMin" >= 0 AND "closesMin" <= 1440 AND "closesMin" > "opensMin")
);
CREATE INDEX "VenueSchedule_venueId_dayOfWeek_idx" ON "VenueSchedule"("venueId", "dayOfWeek");

CREATE TABLE "VenueBlock" (
  "uid" UUID NOT NULL,
  "institutionId" UUID NOT NULL,
  "venueId" UUID NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "reason" VARCHAR(200),
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VenueBlock_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "VenueBlock_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenueBlock_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenueBlock_range" CHECK ("endsAt" > "startsAt")
);
CREATE INDEX "VenueBlock_institutionId_idx" ON "VenueBlock"("institutionId");
CREATE INDEX "VenueBlock_venueId_startsAt_endsAt_idx" ON "VenueBlock"("venueId", "startsAt", "endsAt");

CREATE TABLE "VenueBooking" (
  "uid" UUID NOT NULL,
  "institutionId" UUID NOT NULL,
  "venueId" UUID NOT NULL,
  "requesterId" UUID NOT NULL,
  "eventId" UUID,
  "title" VARCHAR(100) NOT NULL,
  "activityType" "EventType" NOT NULL,
  "description" VARCHAR(1000) NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "contactName" VARCHAR(80) NOT NULL,
  "contactEmail" VARCHAR(120) NOT NULL,
  "contactPhone" VARCHAR(30) NOT NULL,
  "status" "BookingStatus" NOT NULL DEFAULT 'PENDING',
  "responseNote" VARCHAR(500),
  "respondedAt" TIMESTAMP(3),
  "cancelledBy" UUID,
  "cancelReason" VARCHAR(500),
  "cancelledAt" TIMESTAMP(3),
  "isLate" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VenueBooking_pkey" PRIMARY KEY ("uid"),
  CONSTRAINT "VenueBooking_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenueBooking_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("uid") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "VenueBooking_range" CHECK ("endsAt" > "startsAt")
);
CREATE INDEX "VenueBooking_institutionId_idx" ON "VenueBooking"("institutionId");
CREATE INDEX "VenueBooking_venueId_status_startsAt_idx" ON "VenueBooking"("venueId", "status", "startsAt");
CREATE INDEX "VenueBooking_requesterId_startsAt_idx" ON "VenueBooking"("requesterId", "startsAt");
CREATE INDEX "VenueBooking_eventId_idx" ON "VenueBooking"("eventId");
CREATE INDEX "VenueBooking_status_startsAt_idx" ON "VenueBooking"("status", "startsAt");
CREATE INDEX "VenueBooking_status_createdAt_idx" ON "VenueBooking"("status", "createdAt");

-- Una franja aceptada queda ocupada aunque un servicio escriba por otro camino (diseño de datos § 9, fila 3).
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "VenueBooking" ADD CONSTRAINT "venue_booking_no_overlap"
  EXCLUDE USING gist ("venueId" WITH =, tsrange("startsAt", "endsAt") WITH &&) WHERE ("status" = 'ACCEPTED');
