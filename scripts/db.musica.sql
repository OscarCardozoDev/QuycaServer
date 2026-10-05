-- server/scripts/db.musica.sql

-- Catálogo de géneros y subgéneros de Música.

-- QUÉ HACE
-- Siembra las categorías/géneros pertenecientes a la categoría `musica`.
-- Un estilo o género pertenece a una categoría y a nada más. Es idempotente:
-- `ON CONFLICT` contra el índice único `(name, categoryId)`.

-- CÓMO SE CORRE
--   docker exec -i Quyca-DB psql -U prisma -d quyca < server/scripts/db.musica.sql
--   sudo podman exec -i quyca_db psql -U prisma -d quyca < QuycaServer/scripts/db.musica.sql

-- ANTES hay que correr el seed estático, que siembra las `GroupCategory`.
-- Sin la categoría `musica` este script no inserta nada y tampoco falla: el JOIN
-- no encuentra a qué colgar los géneros.

-- `Styles.name` es VARCHAR(30): un nombre más largo tumba el INSERT entero.

-- El nombre puede repetirse ENTRE categorías pero no dentro de una. Por eso el
-- conflicto se resuelve contra `(name, categoryId)` y no contra `name` solo.

INSERT INTO "Styles" ("uid", "name", "description", "categoryId", "updatedAt")
SELECT gen_random_uuid(), c.name, c.description, gc.uid, NOW()
FROM (VALUES

  -- MÚSICA CARIBEÑA Y AFROCARIBEÑA
  ('Salsa Dura', 'Estilo de salsa desarrollado en los años 1970 con un marcado énfasis en los arreglos de metales, solos virtuosos y una fuerte presencia de la percusión afrocaribeña.'),
  ('Salsa Romántica', 'Subgénero de la salsa caracterizado por letras enfocadas en el amor y el desamor, tempo más pausado y arreglos melódicos de suave textura armónica.'),
  ('Salsa Choke', 'Fusion urbana del Pacífico colombiano y el Caribe que combina la base rítmica de la salsa tradicional con patrones electrónicos, rap y un baile altamente enérgico.'),
  ('Boogaloo', 'Fusión neoyorquina de los años 60 que integra ritmos afrocubanos como el son y el mambo con el soul y R&B estadounidense, cantado en inglés y español.'),
  ('Son Cubano', 'Género pilar de la música caribeña que combina la métrica y guitarra españolas con la rítmica y percusión africana, caracterizado por el patrón de clave y la estructura de canto y coro.'),
  ('Mambo', 'Ritmo orquestal bailable de origen cubano popularizado en los años 40 y 50, caracterizado por sus síncopas enérgicas y potentes secciones de vientos.'),
  ('Danzón', 'Baile tradicional cubano de ritmo pausado y cadencioso, interpretado originalmente por orquestas típicas o charangas con violines, flauta y percusión suave.'),
  ('Chachachá', 'Ritmo de origen cubano derivado del danzón, de cadencia moderada y tempo accesible, caracterizado por el chasquido rítmico del güiro y el cencerro.'),
  ('Guaguancó', 'Forma tradicional de la rumba cubana de ritmo rápido y complejo, interpretada con tumbadoras, palitos y voz, con un juego lírico y coreográfico de seducción.'),
  ('Timba', 'Evolución contemporánea de la música bailable cubana que combina son, funk, jazz y hip hop con una sección de ritmo virtuosa y cambios de tiempo dinámicos.'),
  ('Merengue Dominicano', 'Ritmo nacional de República Dominicana de tempo rápido y contagioso, estructurado sobre el acordeón, la güira metálica y la tambora.'),
  ('Merengue Urbano', 'Variante moderna del merengue tradicional que incorpora sintetizadores, bases electrónicas, elementos de hip hop y patrones de reggaetón.'),
  ('Bachata Tradicional', 'Género romántico y melancólico de República Dominicana caracterizado por el punteo de la guitarra requinto, el bajo, el güiro y las maracas o bongó.'),
  ('Bachata Urbana', 'Evolución de la bachata que integra arreglos contemporáneos, guitarras procesadas, influencias del R&B y sonoridades pop internacionales.'),
  ('Punta', 'Ritmo y danza tradicional del pueblo Garífuna en el Caribe centroamericano, ejecutado con tambores de madera, caracoles marinos y maracas a ritmo vertiginoso.'),
  ('Bomba', 'Género musical y baile afropuertorriqueño caracterizado por el diálogo improvisado entre el tocador de tambor "subador" y la bailarina.'),
  ('Plena', 'Música folclórica de Puerto Rico de carácter narrativo y popular, interpretada con panderos de mano (pandero de plena), güiro y acordeón o metales.'),
  ('Reggae en Español', 'Pionero movimiento de reggae y dancehall adaptado al idioma español en Panamá a finales de los años 70, antecedente directo del reggaetón.'),

  -- COLOMBIA Y REGIÓN ANDINA / PACÍFICO / ATLÁNTICO
  ('Vallenato Tradicional', 'Música folclórica del caribe colombiano basada en la triada instrumental del acordeón diatónico, la caja vallenata y la guacharaca.'),
  ('Vallenato Nueva Ola', 'Evolución moderna del vallenato que incorpora bajos eléctricos, batería, guitarras procesadas y letras juveniles con ritmo acelerado.'),
  ('Cumbia Colombiana', 'Ritmo folclórico triétnico del Caribe colombiano que combina la flauta de millo o gaitas indígenas, tambores africanos y maracas con vestimentas tradicionales.'),
  ('Cumbia Villera', 'Subgénero popular de la cumbia originado en Argentina que incorpora sintetizadores, letras sobre vivencias marginales y un tempo distintivo.'),
  ('Cumbia Sonidera', 'Variante mexicana de la cumbia que enfatiza el uso de acordeón, guitarras eléctricas con efectos de eco y saludos grabados de los pichones o sonideros.'),
  ('Porro', 'Ritmo cadencioso y alegre de la Costa Caribe colombiana interpretado tradicionalmente por bandas de viento o papayeras y orquestas de salón.'),
  ('Champeta', 'Género urbano del Caribe colombiano (Cartagena y Barranquilla) influenciado por el soukous africano, la soca, el reggae y la percusión electrónica.'),
  ('Joropo', 'Expresión musical de los Llanos orientales de Colombia y Venezuela, caracterizada por la velocidad del arpa, el cuatro, las maracas y el zapateo.'),
  ('Bambuco', 'Género folclórico de la región andina colombiana en compás métrico complejo de 6/8 o 3/4, interpretado tradicionalmente con tiple, guitarra y bandola.'),
  ('Pasillo Colombiano', 'Variante andina del vals europeo adaptada en Colombia y Ecuador, de tempo rápido o pausado, ejecutada con cuerdas pulsadas y armonías melancólicas.'),
  ('Guabina', 'Canto folclórico tradicional de la región andina colombiana de cadencia reposada, acompañado por tiple, requinto y pandereta.'),
  ('Carranga', 'Música festiva y campesina del altiplano cundiboyacense colombiano, creada con tiple, requinto, guitarra y guacharaca.'),
  ('Currulao', 'Ritmo espiritual y ancestral de la Costa Pacífica colombiana dominado por el sonido místico de la marimba de chonta, bombos, cununos y guasás.'),
  ('Bullerengue', 'Ritmo y canto folclórico afrocolombiano ejecutado exclusivamente por mujeres cantadoras acompañadas de tambor alegre, llamador y palmas.'),

  -- MÚSICA REGIONAL MEXICANA Y CENTROAMERICANA
  ('Mariachi', 'Género tradicional mexicano interpretado por ensambles de trompetas, violines, vihuela, guitarra y guitarrón, entonando rancheras, sones y boleros.'),
  ('Ranchera', 'Género popular mexicano enfocado en temáticas del campo, el amor y el desamor, cantado con gran potencia vocal y acompañamiento de mariachi o banda.'),
  ('Banda Sinaloense', 'Agrupación tradicional del norte de México compuesta por instrumentos de viento-metal (tubas, trompetas, trombones) y percusión pesada (tambora).'),
  ('Norteño', 'Música popular del norte de México basada en la combinación del acordeón de botones y el bajo sexto, con ritmos de polka y corrido.'),
  ('Corridos Tumbados', 'Evolución contemporánea del corrido mexicano que fusiona narrativas tradicionales y guitarras acústicas con métricas del hip-hop, trap y la cultura urbana.'),
  ('Huapango', 'Ritmo y baile tradicional de la región Huasteca mexicana, caracterizado por el virtuosismo del falsete vocal y el zapateado sobre tarima.'),
  ('Son Jarocho', 'Tradición musical de Veracruz que combina poesía cantada, zapateado y cuerdas tradicionales como la jarana y el requinto jarocho.'),
  ('Tejano', 'Fusión musical fronteriza entre México y Estados Unidos que combina polkas norteñas con pop, rock, country y elementos electrónicos.'),
  ('Bolero Ranchero', 'Híbrido romántico que une la cadencia pausada del bolero caribeño con la instrumentación y emotividad vocal de la música ranchera mexicana.'),

  -- SUDAMÉRICA (TANGO, BRASIL Y FOLCLORE ANDINO)
  ('Tango', 'Género musical y danza del Río de la Plata (Argentina y Uruguay) de compás binario, marcado por la melancolía del bandoneón, violines y piano.'),
  ('Tango Nuevo', 'Evolución del tango promovida por Astor Piazzolla que incorpora elementos del jazz, la música clásica contemporánea y disonancias armónicas.'),
  ('Milonga', 'Ritmo rioplatense emparentado con el tango pero de cadencia más rápida, ágil y bailable, interpretado con guitarras o orquesta típica.'),
  ('Samba', 'Ritmo estructurado sobre percusión sincopada que constituye el pilar de la música brasilera y los carnavales, con orígenes afrobrasileños.'),
  ('Bossa Nova', 'Evolución sofisticada de la samba surgida en Brasil a finales de los 50, que integra armonías complejas de jazz con guitarra acústica y voz suave.'),
  ('MPB (Música Popular Brasileña)', 'Movimiento y concepto musical que combina la tradición de la samba y bossa nova con rock, pop y vanguardia internacional.'),
  ('Forró', 'Música y danza festiva del nordeste de Brasil basada en el acordeón, el zaformat (zabumba) y el triángulo.'),
  ('Choro', 'Género instrumental brasileño caracterizado por el virtuosismo, las improvisaciones aceleradas y el contrapunto sobre instrumentos de cuerda y flauta.'),
  ('Pagode', 'Subgénero urbano e informal de la samba brasilera con ritmo más lento, uso del cavaquinho, banjo y percusión de mano.'),
  ('Chacarera', 'Música y danza folclórica tradicional del noroeste argentino interpretada con guitarra, bombo legüero y violín en ritmo ternario.'),
  ('Zamba', 'Danza y género lírico romántico del folclore argentino de ritmo pausado y elegante, donde los bailarines interactúan con pañuelos.'),
  ('Cueca', 'Danza tradicional y género musical representativo de Chile y Bolivia, interpretada con guitarras, arpa y pandereta a ritmo festivo.'),
  ('Música Andina', 'Tradición sonoro-espiritual de los Andes (Perú, Bolivia, Ecuador) dominada por aerófonos ancestrales como zampoñas, quenas y el charango.'),
  ('Huayno', 'Género y baile popular de la sierra andina caracterizado por su ritmo alegre en compás binario y el sonido penetrante del arpa andina y violín.'),

  -- GÉNEROS URBANOS Y LATIN POP
  ('Reggaetón Clásico', 'Ritmo urbano nacido en Puerto Rico a mediados de los 90, fundado sobre el patrón rítmico dembow derivado del jamaicano, con bajo pesado y lírica rápida.'),
  ('Trap Latino', 'Subgénero del hip-hop con sintesis sub-bass 808, hi-hats acelerados y temáticas explícitas adaptado al español y al contexto urbano hispano.'),
  ('Dancehall Latino', 'Adaptación hispana del dancehall caribeño con graves profundos, cadencias sincopadas y enfoque bailable para discotecas.'),
  ('Pop Latino', 'Música popular en español que adapta melodías pegajosas e instrumentación pop internacional con ritmos y percusiones iberoamericanas.'),
  ('Latin Jazz', 'Fusión instrumental de complejas estructuras armónicas e improvisación del jazz con ritmos afrocaribeños y afrocubanos.'),
  ('Trova Tradicional', 'Movimiento de canción de autor poética y comprometida socialmente, centrada en la voz y la guitarra acústica (Trova Cubana, Nueva Canción).'),
  ('Latin Alternative', 'Fusión ecléctica que mezcla rock, pop y electrónica con folclore nativo, música tropical y experimentación sonora.'),

  -- ROCK Y METAL
  ('Rock en Español', 'Movimiento del rock producido en Iberoamérica que adaptó la energía del rock and roll a las realidades sociales, culturales y lingüísticas hispanas.'),
  ('Rock and Roll', 'Género pionero nacido en EE.UU. en los años 50 derivado del rhythm and blues y country, caracterizado por guitarras eléctricas y ritmo acelerado.'),
  ('Hard Rock', 'Subgénero del rock caracterizado por el uso intensivo de guitarras eléctricas distorsionadas, solos potentes, bajo pesado y baterías enérgicas.'),
  ('Rock Alternativo', 'Vertiente del rock nacida en los 80 que se distanciaba del mainstream comercial, incorporando guitarras distorsionadas y estéticas independientes.'),
  ('Rock Progresivo', 'Subgénero que combina la energía del rock con la complejidad armónica de la música clásica y el jazz, mediante estructuras extensas y cambios de compás.'),
  ('Rock Psicodélico', 'Estilo de rock influenciado por la cultura psicodélica de los años 60, con efectos de sonido analógicos, solos extensos y ambientes hipnóticos.'),
  ('Punk Rock', 'Estilo de rock directo, acelerado y crudo surgido en los años 70 con espíritu do-it-yourself, canciones cortas y lírica contestataria.'),
  ('Heavy Metal', 'Género caracterizado por riffs de guitarra potentes y amplificados, ritmos contundentes, solos veloces y voces de gran alcance o agudeza.'),
  ('Thrash Metal', 'Subgénero del metal extremo caracterizado por tempos extremadamente rápidos, riffs agresivos de guitarra y temática social o bélica.'),
  ('Death Metal', 'Subgénero de metal extremo con guitarras afinadas en tonos graves y distorsionadas, voces guturales intensas y cambios de ritmo complejos.'),
  ('Black Metal', 'Estilo de metal extremo enfocado en atmósferas oscuras, guitarras con trémolo acelerado, voces raspadas y producción cruda.'),
  ('Nu Metal', 'Fusión de finales de los 90 que combina riffs pesados de heavy metal con ritmos de hip-hop, elementos electrónicos y voces alternadas entre rap y gritos.'),
  ('Indie Rock', 'Enfoque del rock caracterizado por su producción independiente, melodías intrincadas y arreglos de guitarra limpios o con distorsión moderada.'),
  ('Grunge', 'Subgénero del rock alternativo surgido en Seattle en los 90 que mezcla guitarras distorsionadas del punk y heavy metal con letras introspectivas.'),

  -- POP, SOUL, R&B Y HIP-HOP
  ('Pop', 'Música popular orientada al gran público con estructuras estrofa-estribillo pegajosas, énfasis melódico y producción sonora moderna.'),
  ('Synthpop', 'Variante del pop desarrollada a finales de los 70 donde el sintetizador y la caja de ritmos son los instrumentos musicales predominantes.'),
  ('Rhythm and Blues (R&B)', 'Género originado en la comunidad afroestadounidense que combina elementos de jazz, gospel y blues con producción vocal sofisticada.'),
  ('Soul', 'Música afroestadounidense de los años 50 y 60 que combina el fervor del gospel religioso con la laicidad del rhythm and blues y arreglos de viento.'),
  ('Funk', 'Género bailable enfocado en el "groove", marcado por líneas de bajo sincopadas y prominentes, guitarras rítmicas y fuerte percusión.'),
  ('Disco', 'Música bailable de los años 70 caracterizada por un compás Four-on-the-floor de 4/4, líneas de bajo caminantes y arreglos orquestales brillantes.'),
  ('Hip-Hop / Rap', 'Cultura y movimiento musical caracterizado por la recitación rítmica sobre bases de batería y beats (MCing) combinados con turntablism.'),
  ('Boom Bap', 'Subgénero del hip-hop de la costa este de EE.UU. popular en los años 90, caracterizado por una caja de batería acústica contundente y un bombo pesado.'),
  ('Lo-Fi Hip-Hop', 'Subgénero instrumental de hip-hop de ritmo pausado con estética retro, imperfecciones de vinilo añadidas y acordes cálidos de jazz.'),

  -- MÚSICA ELECTRÓNICA
  ('House', 'Género de música electrónica de baile nacido en Chicago en los 80, con ritmo 4/4 sostenido a tempo moderado y líneas de bajo envolventes.'),
  ('Techno', 'Música electrónica de baile nacida en Detroit caracterizada por ritmos repetitivos 4/4, sintetizadores analógicos y sonoridad futurista.'),
  ('Trance', 'Estilo de música electrónica de ritmo rápido que combina frases melódicas repetitivas y desarrollos crecientes para generar un estado hipnótico.'),
  ('Dubstep', 'Música electrónica de origen británico caracterizada por ritmos sincopados a 140 BPM, bajas frecuencias prominentes y líneas de bajo con "wobble".'),
  ('Drum and Bass', 'Género electrónico de tempo muy rápido (160-180 BPM) caracterizado por ritmos de batería rompedores (breakbeats) y pesadas líneas de bajo.'),
  ('Ambient', 'Música electrónica enfocada en crear estados de ánimo o atmósferas sonoras por encima de la estructura melódica o el ritmo tradicional.'),
  ('EDM (Electronic Dance Music)', 'Término general para la música electrónica comercial diseñada para festivales, con marcados contrastes y caídas de ritmo (drops).'),

  -- JAZZ, BLUES Y MÚSICA CLÁSICA / ORQUESTAL
  ('Blues Tradicional', 'Origen de la música moderna afroestadounidense basada en la estructura armónica de 12 compases y el uso de notas "blue" con guitarra y armónica.'),
  ('Dixieland', 'Estilo pionero de jazz originado en Nueva Orleans a principios del siglo XX, caracterizado por la improvisación colectiva de trompeta, clarinete y trombón.'),
  ('Swing', 'Estilo de jazz de los años 30 interpretado por grandes orquestas (Big Bands) con un ritmo cadencioso bailable y seccionado.'),
  ('Bebop', 'Evolución del jazz de los años 40 caracterizada por tempos extremadamente rápidos, armonías complejas y virtuosa improvisación individual.'),
  ('Cool Jazz', 'Subgénero del jazz surgido en los años 50 con un enfoque más relajado, arreglos formales y sonoridades suaves y meditativas.'),
  ('Free Jazz', 'Corriente del jazz surgida en los 60 que rompe con la estructura armónica, el compás tradicional y las reglas de improvisación estandarizadas.'),
  ('Jazz Fusión', 'Combinación de la improvisación y complejidad del jazz con la potencia, ritmos e instrumentos eléctricos del rock y el funk.'),
  ('Música Barroca', 'Período de la música académica (1600-1750) caracterizado por el bajo continuo, el contrapunto complejo y el uso del clavecín y violín.'),
  ('Clasicismo', 'Música académica europea (1750-1820) caracterizada por la claridad, el equilibrio formal, la simetría y el desarrollo de la forma sonata.'),
  ('Música Romántica', 'Período académico del siglo XIX enfocado en la emotividad intensa, la libertad expresiva y la ampliación de las orquestas sinfónicas.'),
  ('Barroco Latinoamericano', 'Música sacra y profana compuesta en Hispanoamérica durante los siglos XVI a XVIII, fusionando la polifonía europea con ritmos e idiomas autóctonos.'),
  ('Música Contemporánea', 'Corriente académica del siglo XX y XXI que explora el atonalismo, el dodecafonismo, la música electroacústica y nuevas técnicas interpretativas.')

) AS c(name, description)
CROSS JOIN "GroupCategory" gc
WHERE gc.slug = 'musica'
ON CONFLICT ("name", "categoryId") DO NOTHING;