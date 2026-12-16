// Découpe le livre en phrases, avec la position exacte (CFI) de chacune dans le texte.
// C'est ce découpage qui est envoyé au générateur : l'audio de chaque phrase revient avec
// son minutage, ce qui permet de surligner la phrase lue et de tourner les pages au bon moment.

import * as CFI from '../foliate/epubcfi.js'

export interface Unit {
  c: string // CFI de la phrase
  t: string // texte
  p?: 1 // première phrase d'un paragraphe (pause plus longue avant)
}

export interface SectionUnits {
  index: number
  units: Unit[]
}

interface FoliateSection {
  cfi?: string
  linear?: string
  createDocument?: () => Promise<Document>
}

interface FoliateBook {
  sections: FoliateSection[]
}

// Éléments dont le contenu n'est pas lu
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'MATH', 'RT', 'RP', 'HEAD', 'TITLE'])
// Éléments « bloc » : chacun forme un paragraphe pour la lecture
const BLOCK = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'DT', 'DD',
  'FIGCAPTION', 'CAPTION', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'BODY', 'TR', 'TABLE',
])

// Appels de note : le petit chiffre (ou astérisque) qui renvoie à une note. Lu à voix haute, il
// donnerait « un mot étrange douze » ; on ne le lit pas. Les notes placées dans le texte
// (encadrés de note de bas de page) ne sont pas lues non plus, pour ne pas couper le récit.
const EPUB_NS = 'http://www.idpf.org/2007/ops'
const NOTE_MARK = /^[\[(]?[\d*†‡§¶]{1,4}[\])]?$/
const NOTE_TYPES = /\b(noteref|footnote|rearnote)\b/
const NOTE_ROLES = /\bdoc-(noteref|footnote|backlink)\b/

interface ElementLike {
  tagName: string
  textContent: string | null
  parentElement: ElementLike | null
  getAttribute(name: string): string | null
  getAttributeNS?(ns: string, name: string): string | null
  querySelector?(sel: string): unknown
}

/** Vrai si l'élément est un appel de note (ou une note insérée dans le texte) à ne pas lire. */
export function isNote(e: ElementLike): boolean {
  const type = e.getAttributeNS?.(EPUB_NS, 'type') || e.getAttribute('epub:type') || ''
  if (NOTE_TYPES.test(type)) return true
  if (NOTE_ROLES.test(e.getAttribute('role') ?? '')) return true
  const tag = e.tagName.toUpperCase()
  const mark = NOTE_MARK.test((e.textContent ?? '').trim())
  if (!mark) return false
  // un lien dont le texte n'est qu'un numéro de note : « [12] », « 12 », « * »
  if (tag === 'A' && e.getAttribute('href')) return true
  // un exposant numérique dans un lien, ou qui contient un lien (« 1<sup>er</sup> » reste lu)
  if (tag === 'SUP') {
    if (e.querySelector?.('a[href]')) return true
    for (let p = e.parentElement; p; p = p.parentElement) if (p.tagName.toUpperCase() === 'A' && p.getAttribute('href')) return true
  }
  return false
}

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('fr', { granularity: 'sentence' }) : null

// Abréviations qui ne terminent jamais une phrase : le découpage ne coupe pas après elles
// (« voir chap. | IV », « M. | Dupont »). Sinon la voix reçoit des bouts de phrase et les lit mal.
const ABREV_FIN = /(?:^|[\s(«“'’-])(?:M|MM|Mlle|Mlles|Mme|Mmes|Me|Mgr|Dr|Pr|chap|pp?|vol|t|éd|art|fig|n°|v|av|apr|cf|Cf|op)\.\s*$/

/** Phrases d'un texte : [début, fin] en caractères. */
export function sentences(text: string): [number, number][] {
  if (segmenter) {
    const out: [number, number][] = []
    for (const s of segmenter.segment(text)) {
      const last = out[out.length - 1]
      if (last && ABREV_FIN.test(text.slice(last[0], last[1]))) last[1] = s.index + s.segment.length
      else out.push([s.index, s.index + s.segment.length])
    }
    return out
  }
  // repli : découpe sur la ponctuation forte
  const out: [number, number][] = []
  const re = /[^.!?…]+(?:[.!?…]+["»”)\]]*\s*|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) && m[0]) out.push([m.index, m.index + m[0].length])
  return out
}

const hasWords = (t: string) => /[\p{L}\p{N}]/u.test(t)

/** Regroupe les nœuds texte d'un document par bloc (paragraphe). */
function blocks(doc: Document): Text[][] {
  const groups: Text[][] = []
  let current: Text[] = []
  let currentBlock: Element | null = null
  const blockOf = (n: Node): Element | null => {
    let e = n.parentElement
    while (e && !BLOCK.has(e.tagName.toUpperCase())) e = e.parentElement
    return e
  }
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      for (let e = n.parentElement; e; e = e.parentElement)
        if (SKIP.has(e.tagName.toUpperCase()) || isNote(e)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const b = blockOf(n)
    if (b !== currentBlock) {
      if (current.length) groups.push(current)
      current = []
      currentBlock = b
    }
    current.push(n)
  }
  if (current.length) groups.push(current)
  return groups
}

/** Phrases d'un chapitre, avec leurs CFI. */
export function sectionUnits(doc: Document, baseCFI: string): Unit[] {
  const units: Unit[] = []
  for (const nodes of blocks(doc)) {
    // texte du bloc et correspondance caractère -> (nœud, décalage)
    let text = ''
    const starts: number[] = []
    for (const n of nodes) {
      starts.push(text.length)
      text += n.data
    }
    if (!hasWords(text)) continue
    const locate = (pos: number, end: boolean): [Text, number] => {
      let i = starts.length - 1
      while (i > 0 && (end ? starts[i] >= pos : starts[i] > pos)) i--
      return [nodes[i], Math.min(pos - starts[i], nodes[i].data.length)]
    }
    let first = true
    for (let [a, b] of sentences(text)) {
      const seg = text.slice(a, b)
      if (!hasWords(seg)) continue
      // on retire les espaces autour de la phrase
      a += seg.length - seg.trimStart().length
      b -= seg.length - seg.trimEnd().length
      const range = doc.createRange()
      const [sn, so] = locate(a, false)
      const [en, eo] = locate(b, true)
      range.setStart(sn, so)
      range.setEnd(en, eo)
      const t = text.slice(a, b).replace(/\s+/g, ' ')
      units.push({ c: CFI.joinIndir(baseCFI, CFI.fromRange(range)), t, ...(first ? { p: 1 as const } : {}) })
      first = false
    }
  }
  return units
}

/** Toutes les phrases du livre, chapitre par chapitre (les chapitres sans texte sont ignorés). */
export async function extractBook(book: FoliateBook, onProgress?: (done: number, total: number) => void) {
  const out: SectionUnits[] = []
  const total = book.sections.length
  for (let i = 0; i < total; i++) {
    const s = book.sections[i]
    onProgress?.(i, total)
    if (!s.createDocument || s.linear === 'no') continue
    try {
      const doc = await s.createDocument()
      const units = sectionUnits(doc, s.cfi ?? CFI.fake.fromIndex(i))
      if (units.length) out.push({ index: i, units })
    } catch {
      // chapitre illisible : on passe
    }
  }
  onProgress?.(total, total)
  return out
}
