// Règles de fusion partagées par le serveur et par l'appli.
// Chaque appareil et le serveur appliquent exactement les mêmes règles : quel que soit
// l'ordre dans lequel les changements arrivent, tout le monde aboutit au même résultat.

const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0)

/** Clés triées : deux enregistrements identiques donnent la même chaîne. */
export function canonical(rec) {
  if (rec === null || typeof rec !== 'object') return JSON.stringify(rec)
  if (Array.isArray(rec)) return `[${rec.map(canonical).join(',')}]`
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(rec[k])}`).join(',')}}`
}

export const sameRecord = (a, b) => canonical(a) === canonical(b)

/** Le plus récent l'emporte ; à égalité, un choix arbitraire mais identique partout. */
function newest(a, b, field) {
  const ta = num(a[field])
  const tb = num(b[field])
  if (ta !== tb) return tb > ta ? b : a
  return canonical(b) > canonical(a) ? b : a
}

/**
 * Livre : les informations générales (titre, terminé, supprimé…) suivent la modification
 * la plus récente ; la position de lecture suit la lecture la plus récente.
 */
export function mergeBook(a, b) {
  if (!a) return b
  if (!b) return a
  const base = newest(a, b, 'updatedAt')
  const pos = newest(a, b, 'positionAt')
  const merged = {
    ...base,
    cfi: pos.cfi,
    progress: pos.progress,
    positionAt: pos.positionAt,
    lastReadAt: Math.max(num(a.lastReadAt), num(b.lastReadAt)),
    updatedAt: Math.max(num(a.updatedAt), num(b.updatedAt)),
  }
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k]
  return merged
}

/** Surlignage, note ou signet : la version la plus récente l'emporte (suppression comprise). */
export function mergeAnnotation(a, b) {
  if (!a) return b
  if (!b) return a
  return newest(a, b, 'updatedAt')
}
