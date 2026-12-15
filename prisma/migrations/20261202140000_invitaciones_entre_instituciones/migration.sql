-- La invitación vive en la institución del GRUPO invitado (diseño de datos § 6, operación 4).
ALTER TABLE "EventInvitation" ADD COLUMN "institutionId" UUID, ADD COLUMN "remindedAt" TIMESTAMP(3);
UPDATE "EventInvitation" i SET "institutionId" = g."institutionId" FROM "Groups" g WHERE g."uid" = i."groupId";
ALTER TABLE "EventInvitation" ALTER COLUMN "institutionId" SET NOT NULL;
ALTER TABLE "EventInvitation" ADD CONSTRAINT "EventInvitation_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "Institution"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "EventInvitation_institutionId_status_idx" ON "EventInvitation"("institutionId", "status");

ALTER TABLE "Groups" ADD COLUMN "acceptsExternalInvites" BOOLEAN NOT NULL DEFAULT true;

-- Obligatoria sin default: las filas existentes quedan vacías, no en Tunja (diseño de datos § 8).
ALTER TABLE "Institution" ADD COLUMN "city" VARCHAR(80) NOT NULL DEFAULT '';
ALTER TABLE "Institution" ALTER COLUMN "city" DROP DEFAULT;
