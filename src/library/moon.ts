// Surlignages exportés par Moon+ Reader (fichier .mrexpt) : lecture du fichier et repérage des
// passages dans le texte. Module pur (aucune dépendance au navigateur), testé à part.

export interface MoonMark {
  id: string
  title: string
  path: string
  chapter: number // indice du fichier HTML du livre dans Moon+ (sert d'indice de recherche)
  position: number // position du passage dans ce fichier, selon Moon+
  length: number
  color: number // ARGB
  time: number
  note: string
  text: string
  underline: boolean
  strike: boolean
}

const unescape = (s: string) => s.replace(/<BR>/gi, '\n').trim()

/**
 * Lit un export Moon+ Reader. Chaque surlignage commence par une ligne « # » suivie de
 * 15 lignes : id, titre, chemin, chemin en minuscules, chapitre, (0), position, longueur, couleur,
 * date, signet, note, texte, souligné, barré, (0).
 */
export function parseMrexpt(content: string): MoonMark[] {
  const lines = content.replace(/^﻿/, '').split(/\r?\n/)
  const marks: MoonMark[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '#') continue
    const f = lines.slice(i + 1, i + 16)
    if (f.length < 13) break
    const text = unescape(f[12] ?? '')
    if (!text) continue // signet sans texte
    marks.push({
      id: f[0].trim(),
      title: f[1].trim(),
      path: f[2].trim(),
      chapter: Number(f[4]) || 0,
      position: Number(f[6]) || 0,
      length: Number(f[7]) || text.length,
      color: Number(f[8]) || 0,
      time: Number(f[9]) || Date.now(),
      note: unescape(f[11] ?? ''),
      text,
      underline: f[13]?.trim() === '1',
      strike: f[14]?.trim() === '1',
    })
    i += 15
  }
  return marks
}

/** Couleur Moon+ (ARGB) vers la couleur Lirr la plus proche, d'après la teinte. */
export function moonColor(argb: number): 'yellow' | 'green' | 'blue' | 'pink' | 'purple' {
  const u = argb >>> 0
  const r = ((u >> 16) & 255) / 255
  const g = ((u >> 8) & 255) / 255
  const b = (u & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 0.08) return 'yellow' // gris : couleur par défaut
  let h: number
  if (max === r) h = ((g - b) / (max - min)) % 6
  else if (max === g) h = (b - r) / (max - min) + 2
  else h = (r - g) / (max - min) + 4
  h = (h * 60 + 360) % 360
  if (h < 15 || h >= 300) return 'pink'
  if (h < 75) return 'yellow' // orangé compris
  if (h < 165) return 'green'
  if (h < 255) return 'blue'
  return 'purple'
}

/** Clé de comparaison : sans espaces, tirets conditionnels ni différences d'apostrophes. */
export const keyOf = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[\s­​⁠﻿]/g, '')
    .replace(/[’‘ʼ]/g, "'")
    .replace(/[“”]/g, '"')

/**
 * Trouve un passage dans le texte (en clés) d'une section. `near` (0 à 1) départage les
 * occurrences multiples. Renvoie [début, fin) en indices de clé, ou null.
 */
export function findPassage(hay: string, needle: string, near = 0): [number, number] | null {
  if (!needle) return null
  const hits: number[] = []
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) hits.push(i)
  if (hits.length) {
    const target = near * hay.length
    const best = hits.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a))
    return [best, best + needle.length]
  }
  // texte légèrement différent (ponctuation, note de bas de page) : on cale le début et la fin
  if (needle.length < 50) return null
  const head = needle.slice(0, 20)
  const tail = needle.slice(-20)
  for (let s = hay.indexOf(head); s >= 0; s = hay.indexOf(head, s + 1)) {
    const e = hay.indexOf(tail, s + head.length)
    if (e >= 0 && e + tail.length - s <= needle.length * 1.3) return [s, e + tail.length]
  }
  return null
}

/** Ordre de recherche des sections : celle indiquée par Moon+, ses voisines, puis toutes. */
export function searchOrder(hint: number, count: number): number[] {
  const order: number[] = []
  for (let d = 0; d <= 3; d++)
    for (const i of d ? [hint + d, hint - d] : [hint]) if (i >= 0 && i < count && !order.includes(i)) order.push(i)
  for (let i = 0; i < count; i++) if (!order.includes(i)) order.push(i)
  return order
}

/** Titre de livre comparable (pour retrouver le livre dans la bibliothèque). */
export const titleKey = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
