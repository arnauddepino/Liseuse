import { Icon } from '../ui/Icon'
// Page d'origine d'un livre converti depuis un PDF : le PDF tel qu'il est (images, tableaux,
// mise en page), page après page. Ouvert à la page qu'on lisait dans le texte ; en revenant au
// texte, on retrouve la page qu'on regardait ici.
// Le PDF est lu sur l'appareil s'il y est gardé, sinon à la demande sur le serveur : seules les
// pages affichées sont chargées.

import { useEffect, useRef, useState } from 'preact/hooks'
import { loadPdfjs } from '../pdf/pdfjs.ts'
import { keepOriginal, keptOriginals, originalSource } from '../sync'

type PdfDoc = Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>['getDocument']>['promise']>

const ZOOMS = [1, 1.5, 2, 3]
const KEEP_RENDERED = 4 // pages dessinées gardées de part et d'autre de la page affichée

export function PdfPane({
  bookId,
  title,
  start,
  labels,
  onClose,
}: {
  bookId: string
  title: string
  start: number
  labels: Map<number, string>
  onClose: (page: number) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [pdf, setPdf] = useState<PdfDoc | null>(null)
  const [ratio, setRatio] = useState(1.414) // hauteur / largeur des pages
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState(start)
  const currentRef = useRef(start)
  const [zoom, setZoom] = useState(0)
  const [kept, setKept] = useState(false)
  const [keeping, setKeeping] = useState<string | null>(null)
  const opened = useRef(false)

  // Ouverture du PDF
  useEffect(() => {
    let gone = false
    let task: { destroy: () => Promise<void> } | null = null
    ;(async () => {
      try {
        const src = await originalSource(bookId)
        if (!src) throw new Error("Le PDF d'origine n'est pas sur cet appareil, et la synchronisation n'est pas activée.")
        const pdfjs = await loadPdfjs()
        const t =
          'blob' in src
            ? pdfjs.getDocument({ data: new Uint8Array(await src.blob.arrayBuffer()), verbosity: 0 })
            : pdfjs.getDocument({ url: src.url, httpHeaders: src.headers, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true, verbosity: 0 })
        task = t
        const doc = await t.promise
        const first = await doc.getPage(Math.min(start, doc.numPages - 1) + 1)
        const vp = first.getViewport({ scale: 1 })
        if (gone) return
        setRatio(vp.height / vp.width)
        setPdf(doc)
      } catch (e) {
        if (gone) return
        const msg = (e as Error)?.message ?? ''
        setError(
          /Failed to fetch|NetworkError|Unexpected server response|Load failed|Missing PDF/i.test(msg)
            ? "Le PDF d'origine n'a pas pu être chargé : serveur injoignable. Une fois connecté, active « Garder hors ligne » pour l'avoir sans réseau."
            : msg || 'PDF illisible',
        )
      }
    })()
    keptOriginals().then((k) => !gone && setKept(k.has(bookId)))
    return () => {
      gone = true
      task?.destroy()
    }
  }, [bookId])

  // Pages dessinées à la demande, au fil du défilement
  useEffect(() => {
    const root = scroller.current
    if (!pdf || !root) return
    const pages = [...root.querySelectorAll<HTMLDivElement>('.pdf-page')]
    // ouverture à la page qu'on lisait (une seule fois : ensuite, le zoom garde la page affichée)
    if (!opened.current) {
      opened.current = true
      pages[Math.min(start, pages.length - 1)]?.scrollIntoView({ block: 'start' })
    }
    const drawn = new Map<number, { cancel: () => void }>()
    const draw = async (i: number) => {
      if (drawn.has(i)) return
      let cancelled = false
      let task: { cancel: () => void } | null = null
      drawn.set(i, { cancel: () => ((cancelled = true), task?.cancel()) })
      try {
        const page = await pdf.getPage(i + 1)
        if (cancelled) return
        const el = pages[i]
        const base = page.getViewport({ scale: 1 })
        const scale = (el.clientWidth * (window.devicePixelRatio || 1)) / base.width
        const viewport = page.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(viewport.width)
        canvas.height = Math.round(viewport.height)
        el.style.aspectRatio = `${base.width} / ${base.height}`
        const t = page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport })
        task = t
        await t.promise
        if (!cancelled) el.replaceChildren(canvas)
      } catch {
        drawn.delete(i) // annulé ou échec réseau : redessiné quand la page revient à l'écran
      }
    }
    const forget = (i: number) => {
      drawn.get(i)?.cancel()
      drawn.delete(i)
      pages[i]?.replaceChildren()
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) draw(Number((e.target as HTMLElement).dataset.i))
      },
      { root, rootMargin: '150% 0px' },
    )
    pages.forEach((p) => io.observe(p))
    const onScroll = () => {
      // page affichée : celle qui occupe le haut de l'écran
      const top = root.getBoundingClientRect().top + root.clientHeight * 0.3
      const i = pages.findIndex((p) => p.getBoundingClientRect().bottom > top)
      if (i >= 0 && i !== currentRef.current) {
        currentRef.current = i
        setCurrent(i)
        // mémoire : on efface les pages loin de celle qu'on regarde
        for (const k of [...drawn.keys()]) if (Math.abs(k - i) > KEEP_RENDERED) forget(k)
      }
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      io.disconnect()
      root.removeEventListener('scroll', onScroll)
      for (const k of [...drawn.keys()]) forget(k)
    }
  }, [pdf, zoom])

  // Après un changement de zoom, on reste sur la même page
  useEffect(() => {
    const el = scroller.current?.querySelectorAll('.pdf-page')[currentRef.current]
    el?.scrollIntoView({ block: 'start' })
  }, [zoom])

  async function toggleKeep() {
    try {
      if (kept) {
        await keepOriginal(bookId, false)
        setKept(false)
        return
      }
      setKeeping('Téléchargement…')
      await keepOriginal(bookId, true, (done, total) =>
        setKeeping(total ? `Téléchargement : ${Math.round((done / total) * 100)} %` : `Téléchargement : ${Math.round(done / 1e6)} Mo`),
      )
      setKept(true)
    } catch (e) {
      alert(`Téléchargement impossible : ${(e as Error).message}`)
    } finally {
      setKeeping(null)
    }
  }

  const label = labels.get(current)
  return (
    <div class="pdf-pane" role="dialog" aria-label="Page d'origine">
      <div class="pdf-bar">
        <button class="icon" onClick={() => onClose(currentRef.current)} title="Revenir au texte">
          <Icon name="arrow-left" />
        </button>
        <div class="pdf-title">
          <div>{title}</div>
          <small>
            {pdf ? `${label ? `p. ${label} · ` : ''}page ${current + 1} sur ${pdf.numPages}` : error ? '' : 'Chargement du PDF…'}
          </small>
        </div>
        <button class="icon small" disabled={zoom === 0} onClick={() => setZoom((z) => Math.max(0, z - 1))} title="Réduire">
          <Icon name="magnifying-glass-minus" />
        </button>
        <button class="icon small" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} title="Agrandir">
          <Icon name="magnifying-glass-plus" />
        </button>
      </div>
      {error ? (
        <div class="pdf-error">
          <p>{error}</p>
          <button class="btn-primary" onClick={() => onClose(start)}>
            Revenir au texte
          </button>
        </div>
      ) : (
        <div class="pdf-scroll" ref={scroller}>
          {pdf &&
            Array.from({ length: pdf.numPages }, (_, i) => (
              <div class="pdf-page" data-i={i} key={i} style={{ width: `${ZOOMS[zoom] * 100}%`, aspectRatio: `1 / ${ratio}` }} />
            ))}
        </div>
      )}
      <div class="pdf-foot">
        <label class="pdf-keep">
          <input type="checkbox" checked={kept} disabled={!!keeping} onChange={toggleKeep} />
          {keeping ?? 'Garder hors ligne sur cet appareil'}
        </label>
      </div>
    </div>
  )
}
