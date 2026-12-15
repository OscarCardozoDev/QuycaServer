const LOWER = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'en']);

/**
 * Nombre de municipio para mostrar: el catálogo viene en mayúsculas y con el nombre
 * oficial del distrito ("SANTA MARTA (DISTRITO TURISTICO ...)"). Tipo título, conectores
 * en minúscula y sin el paréntesis del distrito: "Santa Marta", "Carmen de Viboral".
 */
export function placeName(raw: string): string {
  return raw
    .replace(/\s*\(DISTRITO[^)]*\)\s*$/i, '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) =>
      i > 0 && LOWER.has(w)
        ? w
        : w.replace(
            /^(\(?)(\p{L})/u,
            (_, p: string, c: string) => p + c.toUpperCase(),
          ),
    )
    .join(' ');
}
