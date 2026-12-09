import { makeBook } from '../foliate/view.js'
import * as CFI from '../foliate/epubcfi.js'
import { Books, db, notifyChange, sha1Id, type AnnotationRecord, type BookRecord } from '../db'
import { textOf } from '../meta'

export const bookTitle = (book: any, fallback = 'Sans titre') => textOf(book?.metadata?.title) || fallback
export const bookAuthor = (book: any) => textOf(book?.metadata?.author)

async function coverOf(file: File): Promise<Blob | null> {
  try {
    return (await (await makeBook(file)).getCover?.()) ?? null
  } catch {
    return null
  }
}

const SUPPORTED = /\.(epub|mobi|azw3?|fb2|fbz|fb2\.zip|cbz|kf8|pdf)$/i
const isPdf = (f: File) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf'

/**
 * Ajoute un fichier à la bibliothèque. Renvoie l'identifiant du livre.
 * `shared` : visible par la famille sur le serveur (oui par défaut ; sans effet si le livre y est déjà).
 */
export async function importBook(file: File, shared = true, onStep?: (step: string) => void): Promise<string> {
  if (!SUPPORTED.test(file.name) && file.type !== 'application/epub+zip' && file.type !== 'application/pdf') {
    throw new Error(`Format non pris en charge : ${file.name}`)
  }
  if (isPdf(file)) return importPdf(file, shared, onStep)
  const id = await sha1Id(file)
  const existing = await Books.get(id)
  const d = await db()
  if (existing && !existing.deleted) {
    // Livre déjà connu (venu d'un autre appareil) mais fichier pas encore ici : on le prend
    // tel quel, en gardant position, notes et date d'ajout.
    if (!(await d.count('files', id))) {
      const cover = await coverOf(file)
      const tx = d.transaction(['files', 'covers'], 'readwrite')
      await tx.objectStore('files').put(file, id)
      if (cover) await tx.objectStore('covers').put(cover, id)
      await tx.done
      notifyChange()
    }
    return id
  }

  const book = await makeBook(file)
  const now = Date.now()
  const rec: BookRecord = {
    id,
    title: bookTitle(book, file.name.replace(/\.[^.]+$/, '')),
    author: bookAuthor(book),
    format: (file.name.split('.').pop() ?? 'epub').toLowerCase(),
    size: file.size,
    addedAt: now,
    updatedAt: now,
    lastReadAt: 0,
    progress: 0,
    shared,
  }
  let cover: Blob | null = null
  try {
    cover = (await book.getCover?.()) ?? null
  } catch {
    cover = null
  }
  const tx = d.transaction(['books', 'files', 'covers'], 'readwrite')
  await tx.objectStore('books').put(rec)
  await tx.objectStore('files').put(file, id)
  if (cover) await tx.objectStore('covers').put(cover, id)
  await tx.done
  notifyChange()
  return id
}

// ------------------------------------------------------------------ PDF
// Un PDF est converti en EPUB à l'import : texte remis en livre (paragraphes, chapitres du
// sommaire, sans en-têtes ni numéros de page). Il se lit, se surligne, s'écoute et se
// synchronise ensuite comme n'importe quel EPUB. Les surlignages faits dans le PDF avec un autre
// lecteur sont repris. Le PDF d'origine est gardé (serveur) pour l'affichage page par page.

async function importPdf(file: File, shared: boolean, onStep?: (step: string) => void): Promise<string> {
  const { convertPdf } = await import('../pdf/convert')
  const conv = await convertPdf(file, onStep)
  onStep?.('Ajout à la bibliothèque')
  const id = await importBook(conv.epub, shared)
  const d = await db()
  // l'EPUB produit n'a pas d'image : la couverture est la première page du PDF
  if (conv.cover && !(await d.count('covers', id))) await d.put('covers', conv.cover, id)
  // l'original reste sur l'appareil jusqu'à son envoi au serveur (voir sync.ts)
  const rec = await Books.get(id)
  if (rec && !rec.original) {
    await d.put('originals', file, id)
    await Books.put({ ...rec, original: { format: 'pdf', size: file.size }, updatedAt: Date.now() })
  }
  if (conv.marks.length) {
    onStep?.('Reprise des surlignages')
    await addPdfHighlights(id, conv)
  }
  notifyChange()
  return id
}

/** Nom de couleur Lirr le plus proche d'une couleur RVB (0..255 ou 0..1). */
function colorName(rgb?: [number, number, number]): string {
  if (!rgb) return 'yellow'
  const [r, g, b] = rgb.map((v) => (v <= 1 ? v * 255 : v))
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 30) return 'yellow'
  let h = max === r ? ((g - b) / (max - min)) * 60 : max === g ? ((b - r) / (max - min)) * 60 + 120 : ((r - g) / (max - min)) * 60 + 240
  if (h < 0) h += 360
  if (h < 20 || h >= 320) return 'pink'
  if (h < 75) return 'yellow'
  if (h < 165) return 'green'
  if (h < 255) return 'blue'
  return 'purple'
}

/** Pages d'une citation reprise du PDF : « 70 », ou « 70-71 » si elle chevauche deux pages. */
function pageSpanOf(conv: import('../pdf/convert').PdfConversion, m: import('../pdf/layout.ts').MarkPlace) {
  const at = (block: number, offset: number) => {
    const pages = conv.chapters[m.chapter]?.blocks[block]?.pages ?? []
    let found = pages[0]?.[1]
    for (const [o, p] of pages) if (o <= offset) found = p
    return found
  }
  const a = at(m.start.block, m.start.offset)
  const b = at(m.end.block, Math.max(0, m.end.offset - 1))
  if (a === undefined) return undefined
  return b !== undefined && b > a ? `${conv.pageLabels[a]}-${conv.pageLabels[b]}` : conv.pageLabels[a]
}

async function addPdfHighlights(bookId: string, conv: import('../pdf/convert').PdfConversion) {
  const { blockId } = await import('../pdf/epub')
  const book = await makeBook(conv.epub)
  const d = await db()
  const now = Date.now()
  const docs = new Map<number, Document>()
  for (const m of conv.marks) {
    // identifiant tiré de la position : un second import du même PDF ne crée pas de doublon,
    // et un surlignage supprimé dans Lirr n'est pas recréé
    const annId = (await sha1Id(new Blob([`${bookId}:${m.chapter}:${m.start.block}:${m.start.offset}:${m.end.block}:${m.end.offset}`]))) + 'pdf'
    if (await d.get('annotations', annId)) continue
    const section = book.sections[m.chapter]
    if (!section) continue
    let doc = docs.get(m.chapter)
    if (!doc) {
      doc = (await section.createDocument()) as Document
      docs.set(m.chapter, doc)
    }
    const startNode = doc.getElementById(blockId(m.start.block))?.firstChild
    const endNode = doc.getElementById(blockId(m.end.block))?.firstChild
    if (!startNode || !endNode) continue
    const range = doc.createRange()
    range.setStart(startNode, Math.min(m.start.offset, startNode.textContent?.length ?? 0))
    range.setEnd(endNode, Math.min(m.end.offset, endNode.textContent?.length ?? 0))
    const rec: AnnotationRecord = {
      id: annId,
      bookId,
      kind: 'highlight',
      cfi: CFI.joinIndir(section.cfi ?? CFI.fake.fromIndex(m.chapter), CFI.fromRange(range)),
      text: m.text,
      color: colorName(m.mark.color),
      style: 'highlight',
      note: m.mark.note ?? '',
      chapter: conv.chapters[m.chapter]?.title ?? '',
      page: pageSpanOf(conv, m),
      progress: m.progress,
      createdAt: m.mark.date ?? now,
      updatedAt: now,
    }
    await d.put('annotations', rec)
  }
  book.destroy?.()
}
