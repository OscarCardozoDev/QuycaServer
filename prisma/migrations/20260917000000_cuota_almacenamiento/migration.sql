-- Fase 8, tarea 8.1 (obsidian/Raw/Planes/2026-09-14-productos-por-categoria.md).
-- Tope de almacenamiento por plan y contador acumulado por institución --
-- ver los comentarios de SubscriptionPlan.maxStorageMb e
-- Institution.storageUsedBytes en schema.prisma para el porqué de un
-- contador y no un `du` por request.
ALTER TABLE "SubscriptionPlan" ADD COLUMN "maxStorageMb" INTEGER;
ALTER TABLE "Institution" ADD COLUMN "storageUsedBytes" BIGINT NOT NULL DEFAULT 0;
