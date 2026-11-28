-- AlterTable
ALTER TABLE "Products" ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Products_institutionId_status_submittedAt_idx" ON "Products"("institutionId", "status", "submittedAt");

-- Backfill APROXIMADO: no se guardaba cuándo se envió cada obra, así que las
-- que ya están en PENDING toman su updatedAt (la última edición). Puede ser
-- posterior al envío real; solo afecta a la cola existente.
UPDATE "Products" SET "submittedAt" = "updatedAt" WHERE status = 'PENDING';
