// Correspondance entre le texte d'un livre converti depuis un PDF et les pages du PDF d'origine.
// Chaque paragraphe de l'EPUB porte l'attribut data-pages (voir pdf/epub.ts) : on sait donc à
// quelle page correspond un passage, et quel passage ouvre une page.

import * as CFI from '../foliate/epubcfi.js'
import { parsePages } from '../pdf/epub.ts'

export interface PageRef {
  index: number // page du fichier (0 = première)
  label: string // numéro imprimé
}

/** Page du PDF d'un point du texte (nœud et rang), ou null. */
function pageAtPoint(node: Node, offset: number): PageRef | null {
  const el = (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('[data-pages]')
  if (el) {
    const pages = parsePages(el.getAttribute('data-pages'))
    // rang du caractère dans le paragraphe (un seul nœud de texte par paragraphe)
    const at = node.nodeType === 3 && node.parentElement === el ? offset : 0
    let found = pages[0]
    for (const p of pages) if (p[0] <= at) found = p
    return found ? { index: found[1], label: found[2] } : null
  }
  // titre ou élément sans pages : le paragraphe suivant fait foi
  let next: Element | null = (node.nodeType === 1 ? (node as Element) : node.parentElement) ?? null
  while (next && !next.hasAttribute?.('data-pages')) next = next.nextElementSibling ?? next.parentElement?.nextElementSibling ?? null
  const p = next ? parsePages(next.getAttribute('data-pages'))[0] : undefined
  return p ? { index: p[1], label: p[2] } : null
}

/** Page du PDF d'où vient le début d'un passage (sélection, écran affiché), ou null. */
export const pageAt = (range: Range | null | undefined) => (range ? pageAtPoint(range.startContainer, range.startOffset) : null)

/**
 * Pages couvertes par un passage, pour l'affichage et les citations : « 69 », ou « 71-72 » quand
 * l'écran ou la citation chevauche deux pages. Null hors des livres convertis depuis un PDF.
 */
export function pageSpan(range: Range | null | undefined): string | null {
  if (!range) return null
  const a = pageAtPoint(range.startContainer, range.startOffset)
  if (!a) return null
  const b = pageAtPoint(range.endContainer, Math.max(0, range.endOffset - 1))
  return b && b.index > a.index ? `${a.label}-${b.label}` : a.label
}

interface Entry {
  section: number
  id: string
  offset: number
  page: number
  label: string
}

type Book = { sections: { cfi?: string; createDocument?: () => Promise<Document> }[] }

const indexes = new WeakMap<object, Promise<Entry[]>>()

/** Début de chaque page dans le texte (calculé une fois par livre ouvert). */
function pageIndex(book: Book): Promise<Entry[]> {
  let p = indexes.get(book)
  if (!p) {
    p = (async () => {
      const out: Entry[] = []
      for (const [section, s] of book.sections.entries()) {
        const doc = await s.createDocument?.()
        if (!doc) continue
        for (const el of doc.querySelectorAll('[data-pages]'))
          for (const [offset, page, label] of parsePages(el.getAttribute('data-pages'))) out.push({ section, id: el.id, offset, page, label })
      }
      return out
    })()
    indexes.set(book, p)
  }
  return p
}

/** Position (CFI) du texte qui ouvre une page du PDF, ou de la plus proche qui la précède. */
export async function cfiForPage(book: Book, page: number): Promise<string | null> {
  const entries = await pageIndex(book)
  if (!entries.length) return null
  // première entrée de cette page ; sinon la dernière avant elle (page d'image, page blanche)
  const target = entries.find((e) => e.page === page) ?? [...entries].reverse().find((e) => e.page < page) ?? entries[0]
  const section = book.sections[target.section]
  const doc = await section.createDocument?.()
  const el = doc?.getElementById(target.id)
  const text = el?.firstChild
  if (!doc || !el || !text) return null
  const range = doc.createRange()
  range.setStart(text, Math.min(target.offset, text.textContent?.length ?? 0))
  range.collapse(true)
  return CFI.joinIndir(section.cfi ?? CFI.fake.fromIndex(target.section), CFI.fromRange(range))
}

/** Numéro imprimé de chaque page du PDF présente dans le texte. */
export async function pageLabels(book: Book): Promise<Map<number, string>> {
  return new Map((await pageIndex(book)).map((e) => [e.page, e.label]))
}
