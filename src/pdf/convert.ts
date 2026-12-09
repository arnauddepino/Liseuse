// Conversion d'un PDF en EPUB à l'import : lecture des pages avec pdf.js, texte remis en livre
// (layout.ts), identité du livre (identify.ts), EPUB (epub.ts), couverture et surlignages.
// pdf.js n'est chargé qu'ici, à la première importation d'un PDF.

import { isbnFrom } from '../meta.ts'
import { buildBook, type Chapter, type MarkPlace, type PdfMark, type PdfPage } from './layout.ts'
import { buildEpub } from './epub.ts'
import { bnfUrl, fromFileName, isbnInText, parseBnfRecord, type Identity } from './identify.ts'

export interface PdfConversion {
  epub: File
  cover: Blob | null
  identity: Identity
  chapters: Chapter[]
  marks: MarkPlace[]
}

async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  const { default: workerSrc } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc
  return pdfjs
}

// caractères de contrôle et de remplacement : bruit de reconnaissance de caractères, interdits en XML
const NOISE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f�￾￿]/g

/** Date PDF (« D:20261111183601+01'00' ») en millisecondes. */
function pdfDate(s: unknown): number | undefined {
  const m = typeof s === 'string' ? /D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?([+-Z])?(\d{2})?'?(\d{2})?/.exec(s) : null
  if (!m) return undefined
  const [, y, mo, d, h = '00', mi = '00', se = '00', sign, oh = '00', om = '00'] = m
  const t = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se)
  const off = (+oh * 60 + +om) * 60_000
  return sign === '+' ? t - off : sign === '-' ? t + off : t
}

/** Titre de métadonnées PDF exploitable (souvent vide, ou nom du logiciel qui l'a produit). */
const usable = (s: unknown): s is string =>
  typeof s === 'string' && s.trim().length > 2 && !/^(untitled|sans titre|microsoft word|document\d*)/i.test(s.trim()) && !/\.(docx?|indd|pdf|qxd)$/i.test(s.trim())

async function sha1Hex(data: BufferSource) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', data)), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function lookupBnf(isbn: string): Promise<Identity | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const r = await fetch(bnfUrl(isbn), { signal: ctrl.signal })
    return r.ok ? parseBnfRecord(await r.text(), isbn) : null
  } catch {
    return null // hors ligne : on se contente de ce que dit le PDF
  } finally {
    clearTimeout(timer)
  }
}

export async function convertPdf(file: File, onStep?: (s: string) => void): Promise<PdfConversion> {
  onStep?.('Ouverture du PDF')
  const pdfjs = await loadPdfjs()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const hash = await sha1Hex(bytes)
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 })
  const pdf = await task.promise
  try {
    const pages: PdfPage[] = []
    const marks: PdfMark[] = []
    for (let i = 1; i <= pdf.numPages; i++) {
      if (i === 1 || i % 10 === 0) onStep?.(`Lecture du PDF : page ${i} sur ${pdf.numPages}`)
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      pages.push({
        items: content.items
          .filter((it) => 'str' in it)
          .map((it) => {
            const t = (it as { transform: number[] }).transform
            const str = (it as { str: string }).str.replace(NOISE, '')
            return { str, x: t[4], y: t[5], w: (it as { width: number }).width, h: Math.hypot(t[2], t[3]) }
          }),
      })
      for (const a of await page.getAnnotations()) {
        if (a.subtype !== 'Highlight' && a.subtype !== 'Underline') continue
        const q = Array.from((a.quadPoints ?? []) as ArrayLike<number>)
        const rects: [number, number, number, number][] = []
        for (let k = 0; k + 7 < q.length; k += 8) {
          const xs = [q[k], q[k + 2], q[k + 4], q[k + 6]]
          const ys = [q[k + 1], q[k + 3], q[k + 5], q[k + 7]]
          rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
        }
        if (!rects.length && a.rect) rects.push(a.rect as [number, number, number, number])
        marks.push({
          page: i - 1,
          rects,
          color: a.color ? (Array.from(a.color as ArrayLike<number>) as [number, number, number]) : undefined,
          note: (a.contentsObj?.str as string | undefined)?.trim() || undefined,
          date: pdfDate(a.modificationDate),
        })
      }
      page.cleanup()
    }

    // Chapitres : sommaire du PDF
    const starts: { page: number; title: string }[] = []
    for (const o of (await pdf.getOutline()) ?? []) {
      try {
        const dest = typeof o.dest === 'string' ? await pdf.getDestination(o.dest) : o.dest
        if (dest?.[0]) starts.push({ page: await pdf.getPageIndex(dest[0]), title: o.title })
      } catch {
        // entrée de sommaire cassée : ignorée
      }
    }

    onStep?.('Mise en forme du texte')
    const book = buildBook(pages, starts, marks)

    // Identité : ISBN du texte (pages de début et de fin), puis notice BnF
    onStep?.('Recherche du livre')
    const edgeText = [...pages.slice(0, 12), ...pages.slice(-6)].map((p) => p.items.map((i) => i.str).join(' ')).join('\n')
    const fromName = fromFileName(file.name)
    const info = (await pdf.getMetadata().catch(() => null))?.info as Record<string, unknown> | undefined
    const isbn = isbnInText(edgeText) ?? fromName.isbn ?? isbnFrom(info?.Subject) ?? undefined
    let identity: Identity = (isbn && (await lookupBnf(isbn))) || {
      title: usable(info?.Title) ? info.Title.trim() : fromName.title,
      authors: usable(info?.Author) ? [info.Author.trim()] : fromName.authors,
      isbn,
    }
    if (!identity.title) identity = { ...identity, title: fromName.title || 'Sans titre' }

    const all = book.chapters.flatMap((c) => c.blocks.map((b) => b.text)).join(' ').slice(0, 20000)
    const fr = (all.match(/\b(le|la|les|des|et|une|est|que|dans)\b/gi) ?? []).length
    const en = (all.match(/\b(the|and|of|is|that|in|to)\b/gi) ?? []).length
    const epubBytes = buildEpub(book.chapters, {
      id: isbn ? `urn:isbn:${isbn}` : `urn:lirr:pdf:${hash}`,
      title: identity.title,
      subtitle: identity.subtitle,
      authors: identity.authors,
      language: fr >= en ? 'fr' : 'en',
      publisher: identity.publisher,
      date: identity.date,
      subjects: identity.subjects,
    })
    const name = `${identity.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80).trim() || 'livre'}.epub`
    const epub = new File([epubBytes as BlobPart], name, { type: 'application/epub+zip' })

    // Couverture : la première page, à taille raisonnable
    onStep?.('Couverture')
    let cover: Blob | null = null
    try {
      const first = await pdf.getPage(1)
      const base = first.getViewport({ scale: 1 })
      const viewport = first.getViewport({ scale: Math.min(3, 700 / base.width) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      await first.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise
      cover = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
    } catch {
      cover = null
    }
    return { epub, cover, identity, chapters: book.chapters, marks: book.marks }
  } finally {
    await task.destroy()
  }
}
