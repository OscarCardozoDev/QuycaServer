-- AlterEnum
-- Fase 7, tarea 7.1 (obsidian/Raw/Planes/2026-09-14-productos-por-categoria.md).
-- DRAFT nace antes de PENDING: la subida de un lanzamiento es una pista por
-- request, así que el producto existe unos segundos sin pistas. `submit`
-- valida los invariantes y recién ahí pasa a PENDING.
ALTER TYPE "ProductStatus" ADD VALUE 'DRAFT';
