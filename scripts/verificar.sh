#!/usr/bin/env bash
#
# Verificación MECÁNICA del backend — lo que no necesita criterio.
#
# Reemplaza la parte del `verifier` que solo re-corría comandos. NO reemplaza la
# revisión de criterio: los tres defectos que la verificación encontró en este
# plan (guarda G2 mal calibrada, `--` dando 403 en metadata, TRACK_INCLUDE en un
# endpoint público sin guards) tenían la suite EN VERDE. Un script dice si lo que
# alguien probó sigue pasando; no dice si falta probar algo.
#
#   bash scripts/verificar.sh            # suite + build + chequeos
#   bash scripts/verificar.sh --baseline # además, fija el conteo actual como base
#
# Salida: 0 si todo pasa, 1 si algo falla. Imprime un resumen corto.

set -uo pipefail

CONTENEDOR="Quyca-Backend"
BASE_FILE="$(dirname "$0")/.verificacion-baseline"
FIJAR_BASE=0
[ "${1:-}" = "--baseline" ] && FIJAR_BASE=1

fallos=0
paso()  { printf '  \033[32mOK\033[0m   %s\n' "$1"; }
falla() { printf '  \033[31mFALLA\033[0m %s\n' "$1"; fallos=$((fallos + 1)); }

echo "== Verificación mecánica =="

# ── 0. El contenedor tiene que estar arriba ──────────────────────────────────
if ! docker exec "$CONTENEDOR" true 2>/dev/null; then
  falla "el contenedor $CONTENEDOR no responde (¿Docker Desktop arriba?)"
  echo "Nada más que hacer sin contenedor."
  exit 1
fi
paso "contenedor $CONTENEDOR arriba"

# ── 1. Suite de jest ─────────────────────────────────────────────────────────
# Jest escribe el resumen en stderr, de ahí el 2>&1.
salida_jest="$(docker exec "$CONTENEDOR" node node_modules/jest/bin/jest.js 2>&1)"
codigo_jest=$?

suites="$(printf '%s' "$salida_jest" | grep -oE 'Test Suites:.*' | grep -oE '[0-9]+ total' | grep -oE '[0-9]+' | head -1)"
tests="$(printf '%s' "$salida_jest" | grep -oE 'Tests:.*' | grep -oE '[0-9]+ total' | grep -oE '[0-9]+' | head -1)"
suites="${suites:-0}"
tests="${tests:-0}"

if [ "$codigo_jest" -eq 0 ]; then
  paso "jest verde — $suites suites / $tests tests"
else
  falla "jest en rojo — $suites suites / $tests tests"
  printf '%s\n' "$salida_jest" | grep -E '●|✕|failed' | head -20
fi

# ── 2. Regresión de conteo ───────────────────────────────────────────────────
# Una suite verde con MENOS tests que antes suele ser un test borrado para que
# algo pase. Verde no alcanza: tiene que ser verde y no haber encogido.
if [ -f "$BASE_FILE" ]; then
  # shellcheck disable=SC1090
  . "$BASE_FILE"
  base_suites="${BASE_SUITES:-0}"
  base_tests="${BASE_TESTS:-0}"
  if [ "$tests" -lt "$base_tests" ] || [ "$suites" -lt "$base_suites" ]; then
    falla "el conteo BAJÓ: $suites/$tests contra la base $base_suites/$base_tests — ¿se borró algún test?"
  else
    paso "sin regresión de conteo (base $base_suites/$base_tests)"
  fi
else
  echo "  --   sin base previa; corré con --baseline para fijarla"
fi

# ── 3. Build ─────────────────────────────────────────────────────────────────
# `nest build` falla con ENOTEMPTY limpiando dist/ por el bind mount de Windows;
# limpiarlo antes es más barato que interpretar el error después.
docker exec "$CONTENEDOR" rm -rf /app/dist 2>/dev/null
if docker exec "$CONTENEDOR" sh -c 'node node_modules/.bin/nest build && node node_modules/.bin/tsc-alias' >/dev/null 2>&1; then
  paso "build limpio (nest build + tsc-alias)"
else
  falla "el build no compila"
  docker exec "$CONTENEDOR" sh -c 'node node_modules/.bin/nest build' 2>&1 | tail -15
fi

# ── 4. Ningún secreto en el stage ────────────────────────────────────────────
# `env/` está gitignoreado pero `seed.static.ts` vive ahí y SÍ está trackeado, así
# que la carpeta se toca de vez en cuando. Un `git add -f` distraído commitea
# JWT_SECRET y la clave de Resend.
cd "$(dirname "$0")/.." || exit 1
if git diff --cached --name-only 2>/dev/null | grep -qE '\.env$'; then
  falla "hay un archivo .env en el stage — NO commitear, trae secretos reales"
else
  paso "sin archivos .env en el stage"
fi

# ── Cierre ───────────────────────────────────────────────────────────────────
if [ "$FIJAR_BASE" -eq 1 ] && [ "$codigo_jest" -eq 0 ]; then
  printf 'BASE_SUITES=%s\nBASE_TESTS=%s\n' "$suites" "$tests" > "$BASE_FILE"
  echo "  --   base fijada en $suites/$tests"
fi

echo
if [ "$fallos" -eq 0 ]; then
  echo "TODO VERDE ($suites suites / $tests tests)"
  echo "Recordá: esto NO revisa criterio — que la suite pase no dice que lo que falta probar esté bien."
  exit 0
fi
echo "$fallos chequeo(s) en rojo"
exit 1
