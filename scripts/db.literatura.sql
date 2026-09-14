-- QuycaServer/scripts/db.literatura.sql
--
-- Catálogo de géneros y subgéneros de Literatura.
--
-- QUÉ HACE
-- Siembra las categorías/géneros pertenecientes a la categoría `literatura`.
-- Un estilo o género pertenece a una categoría y a nada más. Es idempotente:
-- `ON CONFLICT` contra el índice único `(name, categoryId)`.
--
-- CÓMO SE CORRE
--   docker exec -i Quyca-DB psql -U prisma -d quyca < QuycaServer/scripts/db.literatura.sql
--   sudo podman exec -i quyca_db psql -U prisma -d quyca < QuycaServer/scripts/db.literatura.sql
--
-- ANTES hay que correr el seed estático, que siembra las `GroupCategory`.
-- Sin la categoría `literatura` este script no inserta nada y tampoco falla: el JOIN
-- no encuentra a qué colgar los géneros.
--
-- El nombre puede repetirse ENTRE categorías pero no dentro de una. Por eso el
-- conflicto se resuelve contra `(name, categoryId)` y no contra `name` solo.
--
-- 27 géneros en cuatro grupos: narrativa, poesía, dramaturgia y no ficción,
-- más los subgéneros narrativos. `name` entra en VarChar(30) y `description`
-- en VarChar(300) — el más largo mide 23 y 168. Si se agrega uno que se pase,
-- Postgres aborta el INSERT entero, no la fila sola.

INSERT INTO "Styles" ("uid", "name", "description", "categoryId", "updatedAt")
SELECT gen_random_uuid(), c.name, c.description, gc.uid, NOW()
FROM (VALUES

  -- NARRATIVA / FICCIÓN GENERAL
  ('Novela', 'Obra narrativa en prosa de extensión considerable que desarrolla una trama compleja con múltiples personajes, subtramas y una exploración profunda de temas o contextos.'),
  ('Cuento', 'Narración breve de ficción centrada en un número reducido de personajes y un conflicto único, orientada a lograr un efecto de intensidad emocional o temática.'),
  ('Microficción', 'Texto narrativo de extrema brevedad que sintetiza una historia completa empleando la elipsis, la ironía, la intertextualidad y la sugerencia visual.'),
  ('Fábula', 'Relato breve en prosa o verso protagonizado habitualmente por animales humanizados, orientada a transmitir una lección moral o enseñanza pragmática.'),
  ('Leyenda', 'Narración de tradición oral o escrita que combina hechos históricos reales con elementos fantásticos o sobrenaturales, arraigada en el folclore de una comunidad.'),
  ('Mito', 'Relato tradicional que narra los orígenes del mundo, seres sagrados o fenómenos naturales a través de símbolos, cosmogonías y figuras divinas o heroicas.'),
  ('Crónica Literaria', 'Género híbrido entre el periodismo y la narrativa que relata hechos reales utilizando recursos estilísticos de la ficción y una perspectiva autoral explícita.'),

  -- POESÍA Y LÍRICA
  ('Poesía Lírica', 'Expresión poética centrada en la subjetividad del autor, sus sentimientos, emociones e introspección mediante el ritmo, la métrica y las figuras literarias.'),
  ('Poesía Épica', 'Composición poética extensa que canta en estilo elevado las hazañas heroicas, guerras o gestas históricas y míticas de un pueblo o civilización.'),
  ('Poema en Prosa', 'Forma poética escrita en párrafos de prosa que prescinde de la rima y el verso tradicional manteniendo la intensidad lírica, las imágenes y la musicalidad.'),
  ('Haiku', 'Forma poética breve de origen japonés que sintetiza en pocas sílabas la contemplación de la naturaleza, un instante fugaz o una revelación sensorial.'),
  ('Caligrama', 'Composición poética visual donde la disposición tipográfica de los versos dibuja una figura o imagen relacionada con el tema central del poema.'),

  -- DRAMATURGIA Y TEATRO
  ('Tragedia', 'Obra dramática protagonizada por personajes enfrentados a un destino adverso o conflicto moral insuperable, cuya resolución desencadena un desenlace funesto.'),
  ('Comedia', 'Obra teatral de tono festivo o satírico que expone los vicios y debilidades humanas buscando la hilaridad y concluyendo generalmente con un desenlace favorable.'),
  ('Drama', 'Obra dramática que representa conflictos humanos serios de la vida cotidiana sin caer necesariamente en el fatalismo trágico ni en la comicidad.'),
  ('Guion Teatral', 'Texto dramático concebido específicamente como estructura y guía técnica para ser representado en un escenario por actores.'),

  -- ENSAYO Y NO FICCIÓN
  ('Ensayo', 'Texto en prosa en el cual el autor reflexiona, analiza, evalúa o interpreta un tema específico desde una perspectiva subjetiva y rigurosa.'),
  ('Biografía', 'Obra narrativa de no ficción que reconstruye y documenta objetiva o interpretativamente la vida de una persona real a lo largo de sus distintas etapas.'),
  ('Autobiografía', 'Relato en primera persona donde el autor narra su propia vida, ofreciendo una mirada retrospectiva sobre sus experiencias, decisiones y contexto.'),
  ('Memoria', 'Texto autobiográfico enfocado en un periodo específico, acontecimiento histórico o vivencia concreta en lugar de abarcar la totalidad de la vida del autor.'),
  ('Diario Personal', 'Registro cronológico y privado de reflexiones, vivencias e impresiones diarias redactado en primera persona de forma continua.'),

  -- GÉNEROS ESPECÍFICOS / SUBGÉNEROS NARRATIVOS
  ('Ciencia Ficción', 'Género narrativo especulativo basado en avances científicos o tecnológicos, viajes espaciales, futuros utópicos o distópicos y realidades alternas.'),
  ('Fantasía', 'Narrativa ambientada en mundos ficticios que incorpora elementos mágicos, criaturas mitológicas y leyes que escapan a la realidad empírica.'),
  ('Terror y Horror', 'Narrativa diseñada para provocar miedo, desasosiego o inquietud en el lector mediante fenómenos sobrenaturales, psicológicos o monstruosos.'),
  ('Novela Negra y Policial', 'Relato enfocado en la investigación de un crimen, el enigma deductivo o la inmersión en los ambientes oscuros del crimen organizado y la corrupción.'),
  ('Realismo Mágico', 'Corriente narrativa que integra elementos fantásticos o extraordinarios como parte de la cotidianidad y percepción normal de los personajes.'),
  ('Novela Histórica', 'Ficción narrativa ambientada en una época pasada que recrea acontecimientos, escenarios y costumbres reales combinados con personajes ficcionales.')

) AS c(name, description)
CROSS JOIN "GroupCategory" gc
WHERE gc.slug = 'literatura'
ON CONFLICT ("name", "categoryId") DO NOTHING;