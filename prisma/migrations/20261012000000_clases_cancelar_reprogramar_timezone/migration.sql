-- Ventana de Clases (obsidian/Raw/Planes/2026-10-12-ventana-de-clases.md).
-- Cancelar / reprogramar clases y zona horaria por institución.

ALTER TABLE "Classes" ADD COLUMN "cancelledAt" TIMESTAMP(3),
ADD COLUMN "cancelReason" VARCHAR(300),
ADD COLUMN "cancelledById" UUID,
ADD COLUMN "rescheduledFrom" TIMESTAMP(3);

ALTER TABLE "Classes" ADD CONSTRAINT "Classes_cancelledById_fkey"
  FOREIGN KEY ("cancelledById") REFERENCES "Users"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- timezone en tres pasos. El relleno es un dato de las instituciones que ya
-- existen (todas en Colombia), NO un default del esquema: una institución
-- nueva declara la suya al crearse.
ALTER TABLE "Institution" ADD COLUMN "timezone" VARCHAR(64);
UPDATE "Institution" SET "timezone" = 'America/Bogota' WHERE "timezone" IS NULL;
ALTER TABLE "Institution" ALTER COLUMN "timezone" SET NOT NULL;
