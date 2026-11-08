-- AB#173: los correos se guardan en minúsculas y sin espacios. Desde esta
-- versión los DTO normalizan la entrada; acá se normalizan los guardados.
--
-- Si dos cuentas solo difieren en mayúsculas, ninguna se toca y se avisa: unir
-- cuentas es una decisión de soporte, no de una migración. Con la entrada
-- normalizada, la variante en mayúsculas deja de poder iniciar sesión.
DO $$
DECLARE
  dup record;
BEGIN
  FOR dup IN
    SELECT lower(trim("mail")) AS normalizado, count(*) AS cuentas
    FROM "Credentials" GROUP BY 1 HAVING count(*) > 1
  LOOP
    RAISE NOTICE 'Correo duplicado sin normalizar: % (% cuentas)', dup.normalizado, dup.cuentas;
  END LOOP;
END $$;

UPDATE "Credentials" c
SET "mail" = lower(trim(c."mail"))
WHERE c."mail" <> lower(trim(c."mail"))
  AND NOT EXISTS (
    SELECT 1 FROM "Credentials" o
    WHERE o."uid" <> c."uid" AND lower(trim(o."mail")) = lower(trim(c."mail"))
  );

UPDATE "InstitutionInvitation"
SET "toEmail" = lower(trim("toEmail"))
WHERE "toEmail" <> lower(trim("toEmail"));
