-- AB#62: revisión de instituciones aparte de la facturación, y los tres roles
-- del equipo de Quyca.
CREATE TYPE "InstitutionReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED');

ALTER TABLE "Institution"
  ADD COLUMN "reviewStatus" "InstitutionReviewStatus" NOT NULL DEFAULT 'PENDING';

-- Las que ya existen están en uso: quedan aprobadas, salvo las suspendidas,
-- que pasan su suspensión al campo nuevo y vuelven a ACTIVE en facturación.
UPDATE "Institution" SET "reviewStatus" = 'APPROVED' WHERE "status" <> 'SUSPENDED';
UPDATE "Institution" SET "reviewStatus" = 'SUSPENDED', "status" = 'ACTIVE' WHERE "status" = 'SUSPENDED';

INSERT INTO "Roles" ("uid", "name", "slug", "createdAt", "updatedAt")
SELECT gen_random_uuid(), r.name, r.slug, now(), now()
FROM (VALUES ('Curador', 'quyca_curator'),
             ('Gestor cultural', 'quyca_manager'),
             ('Superadministrador', 'quyca_admin')) AS r(name, slug)
WHERE NOT EXISTS (SELECT 1 FROM "Roles" WHERE "slug" = r.slug);
