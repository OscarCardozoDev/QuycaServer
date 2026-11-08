-- AB#218: el director nacía con teléfono '0000000000' y género 'N/A' inventados.
-- Ahora los dos quedan vacíos hasta que la persona los cargue en el onboarding.
ALTER TABLE "Users" ALTER COLUMN "gender" DROP NOT NULL;
ALTER TABLE "Users" ALTER COLUMN "telNumber" DROP NOT NULL;

-- Solo el par que escribía el servidor: 'N/A' solo también es una respuesta real.
UPDATE "Users" SET "telNumber" = NULL, "gender" = NULL
WHERE "telNumber" = '0000000000' AND "gender" = 'N/A';
