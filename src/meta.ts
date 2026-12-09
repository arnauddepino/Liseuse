// Fiche d'un livre (ISBN, sujets, éditeur…) tirée des métadonnées lues par foliate.
// Envoyée au serveur une fois par livre : la famille et les outils autour de Lirr (fiches de
// lecture Obsidian) s'en servent sans avoir à ouvrir le fichier.
// Module sans dépendance au navigateur, pour pouvoir le tester seul.

export interface BookMeta {
  isbn?: string // ISBN-13, sans tirets
  subtitle?: string
  subjects?: string[]
  publisher?: string
  language?: string
  published?: string
  series?: string
  seriesIndex?: number
  description?: string
}

/** Texte d'un champ foliate : chaîne, tableau, carte de langues ({ fr: …, en: … }) ou contributeur ({ name }). */
export const textOf = (x: unknown): string => {
  if (!x) return ''
  if (typeof x === 'string') return x
  if (Array.isArray(x)) return x.map(textOf).filter(Boolean).join(', ')
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>
    if ('name' in o) return textOf(o.name)
    const first = Object.values(o)[0]
    return textOf(first)
  }
  return String(x)
}

const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : x ? [x] : [])

function isbn13Valid(d: string) {
  if (!/^97[89]\d{10}$/.test(d)) return false
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 ? 3 : 1)
  return (10 - (sum % 10)) % 10 === Number(d[12])
}

function isbn10To13(d: string): string | null {
  if (!/^\d{9}[\dX]$/i.test(d)) return null
  let sum = 0
  for (let i = 0; i < 10; i++) sum += (d[i].toUpperCase() === 'X' ? 10 : Number(d[i])) * (10 - i)
  if (sum % 11) return null
  const core = `978${d.slice(0, 9)}`
  let s = 0
  for (let i = 0; i < 12; i++) s += Number(core[i]) * (i % 2 ? 3 : 1)
  return core + ((10 - (s % 10)) % 10)
}

/** ISBN-13 valide trouvé dans un identifiant (« urn:isbn:978-2-07-… », « ISBN 2070368…», etc.), ou null. */
export function isbnFrom(value: unknown): string | null {
  const raw = typeof value === 'object' && value ? (value as { value?: unknown }).value : value
  if (typeof raw !== 'string') return null
  // on enlève préfixes et séparateurs, puis on cherche 13 ou 10 caractères d'affilée
  const compact = raw.replace(/^urn:isbn:/i, '').replace(/[\s\-–.]/g, '')
  for (const m of compact.matchAll(/97[89]\d{10}/g)) if (isbn13Valid(m[0])) return m[0]
  for (const m of compact.matchAll(/(?<![\d])\d{9}[\dXx](?![\d])/g)) {
    const d = isbn10To13(m[0])
    if (d) return d
  }
  return null
}

const clean = (s: string, max: number) =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

/** Fiche du livre à partir de `book.metadata` (EPUB, MOBI, FB2…). Les champs absents sont omis. */
export function extractMeta(metadata: any): BookMeta {
  const m = metadata ?? {}
  const meta: BookMeta = {}

  // ISBN : l'identifiant principal d'abord, puis les autres ; la source (édition papier) en dernier
  for (const id of [...list(m.identifier), ...list(m.altIdentifier), ...list(m.isbn), ...list(m.source)]) {
    const isbn = isbnFrom(id)
    if (isbn) {
      meta.isbn = isbn
      break
    }
  }

  const subjects = [...new Set(list(m.subject).map((s) => clean(textOf(s), 120)).filter(Boolean))]
  // certains éditeurs mettent tous les sujets dans un seul champ, séparés par des virgules ou points-virgules
  const split = subjects.length === 1 && /[;,]/.test(subjects[0]) ? subjects[0].split(/\s*[;,]\s*/).filter(Boolean) : subjects
  if (split.length) meta.subjects = split.slice(0, 30)

  const subtitle = clean(textOf(m.subtitle), 300)
  if (subtitle) meta.subtitle = subtitle
  const publisher = clean(textOf(m.publisher), 200)
  if (publisher) meta.publisher = publisher
  const language = clean(textOf(list(m.language)[0]), 20)
  if (language) meta.language = language
  const published = clean(textOf(m.published), 40)
  if (published) meta.published = published

  const series = list(m.belongsTo?.series)[0] as { name?: unknown; position?: unknown } | undefined
  const seriesName = clean(textOf(series?.name), 200)
  if (seriesName) {
    meta.series = seriesName
    const pos = Number(series?.position)
    if (Number.isFinite(pos)) meta.seriesIndex = pos
  }

  const description = clean(textOf(m.description), 2000)
  if (description) meta.description = description
  return meta
}
