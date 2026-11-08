-- AB#60: `director` reemplaza a `rector` y `coordinator`. Tenían los mismos
-- permisos salvo el plan, que ahora decide cualquier director.

-- El rol `rector` se renombra: conserva su uid y Users.roleId sigue valiendo.
UPDATE "Roles" SET "name" = 'Director', "slug" = 'director', "updatedAt" = now()
WHERE "slug" = 'rector'
  AND NOT EXISTS (SELECT 1 FROM "Roles" WHERE "slug" = 'director');

-- Sin `rector` pero con `coordinator`, el director se crea.
INSERT INTO "Roles" ("uid", "name", "slug", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'Director', 'director', now(), now()
WHERE EXISTS (SELECT 1 FROM "Roles" WHERE "slug" = 'coordinator')
  AND NOT EXISTS (SELECT 1 FROM "Roles" WHERE "slug" = 'director');

UPDATE "Users" SET "roleId" = (SELECT "uid" FROM "Roles" WHERE "slug" = 'director')
WHERE "roleId" IN (SELECT "uid" FROM "Roles" WHERE "slug" IN ('rector', 'coordinator'));

UPDATE "UserInstitution" SET "contextRole" = 'director'
WHERE "contextRole" IN ('rector', 'coordinator');

UPDATE "InstitutionInvitation" SET "targetRole" = 'director'
WHERE "targetRole" IN ('rector', 'coordinator');

DELETE FROM "Roles" WHERE "slug" IN ('rector', 'coordinator');
