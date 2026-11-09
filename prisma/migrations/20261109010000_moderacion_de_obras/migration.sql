-- Moderación de obras (AB#64): ocultar no cambia el estado de revisión.
ALTER TABLE "Products" ADD COLUMN "hiddenAt" TIMESTAMP(3),
ADD COLUMN "hiddenBy" UUID;
