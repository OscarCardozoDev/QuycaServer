-- Audio pertenece a Track desde que un lanzamiento puede tener N pistas.
-- `metadata.isSold` reemplaza la columna plana y ya es la única entrada que
-- valida Product.metadata.validator.ts. Ambas columnas llevaban tiempo como
-- espejos de compatibilidad; quitarlas evita que vuelvan a divergir.
--
-- El traspaso de datos va DENTRO de esta migración, no en un script aparte que
-- alguien tenga que acordarse de correr antes: una migración que borra una
-- columna sin llevarse su contenido primero destruye la obra que ya existe en
-- producción, y no avisa. Prisma corre cada archivo en una transacción, así
-- que o pasa todo o no pasa nada.
--
-- Los dos pasos de datos van dentro de un DO con SQL dinámico y una guarda de
-- catálogo: así el archivo es válido tanto si las columnas existen como si ya
-- no —una base donde esto ya corrió no vuelve a tocar nada— y el SQL no falla
-- al parsear por nombrar una columna que fue borrada.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'Products' AND column_name = 'audioUrl'
  ) THEN
    -- Una obra con audio se vuelve un lanzamiento de una sola pista.
    -- Idempotente: el NOT EXISTS salta las que ya tienen pistas (las que
    -- nacieron con el modelo nuevo, o una corrida previa del backfill).
    EXECUTE $sql$
      INSERT INTO "Track" (
        "uid", "title", "trackNo", "audioUrl",
        "productId", "institutionId", "isActive", "createdAt", "updatedAt"
      )
      SELECT
        gen_random_uuid(), p."name", 1, p."audioUrl",
        p."uid", p."institutionId", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "Products" p
      WHERE p."audioUrl" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "Track" t WHERE t."productId" = p."uid")
    $sql$;

    -- Un lanzamiento de una sola pista es un sencillo. Sin esto la obra
    -- migrada no pasa `submit`: el backend exige releaseType donde la
    -- categoría acepta AUDIO, y quedaría sin poder editarse nunca más.
    EXECUTE $sql$
      UPDATE "Products"
      SET "releaseType" = 'SINGLE'
      WHERE "audioUrl" IS NOT NULL AND "releaseType" IS NULL
    $sql$;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'Products' AND column_name = 'isSold'
  ) THEN
    -- Solo las vendidas: la ausencia de la clave ya significa "no vendida",
    -- así que copiar los `false` llenaría de ruido la ficha de toda la galería.
    EXECUTE $sql$
      UPDATE "Products"
      SET "metadata" = COALESCE("metadata", '{}'::jsonb) || jsonb_build_object('isSold', true)
      WHERE "isSold" = true
    $sql$;
  END IF;
END $$;

-- Recién ahora, las columnas.
ALTER TABLE "Products"
  DROP COLUMN IF EXISTS "audioUrl",
  DROP COLUMN IF EXISTS "isSold";
