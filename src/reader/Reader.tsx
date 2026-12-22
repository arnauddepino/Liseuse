import { useBackClose } from '../ui/backstack'
import { Icon } from '../ui/Icon'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import '../foliate/view.js'
import type { View } from '../foliate/view.js'
import { Overlayer } from '../foliate/overlayer.js'
import { Annotations, Books, KV, uid, type AnnotationRecord, type AudioUnitTiming, type BookRecord } from '../db'
import * as CFI from '../foliate/epubcfi.js'
import { Listen } from '../audio/Listen'
import { getCatalog, getStatus, onStatus, syncNow } from '../sync'
import { PdfPane } from './PdfPane'
import { getSafe, onSafe } from '../immersive'
import { cfiForPage, pageAt, pageLabels, pageSpan } from './pdfPages'
import {
  HIGHLIGHT_COLORS,
  THEMES,
  applyThemeVars,
  bookCSS,
  loadBookStyle,
  loadSettings,
  pickBookStyle,
  saveBookStyle,
  saveSettings,
  type BookStyle,
  type ReaderSettings,
  type TapAction,
} from './settings'
import { textBase } from './textBase'
import { TextPanel } from './TextPanel'
import { PlusPanel } from './PlusPanel'
import { SidePanel, type PanelTab } from './SidePanel'
import type { IconName } from '../ui/icons'
import { blockOf, extractNote, isBacklink, noteRef, type Note } from './footnote'
import { BackPill, NotePanel, type Origin } from './ReturnNav'
import { AnnotationPopup, NoteEditor, SelectionPopup, type Selection } from './Popups'

export interface Loc {
  cfi: string
  fraction: number
  tocLabel: string
  tocHref?: string
  sectionIndex: number
  page: number
  pages: number
  location?: { current: number; next: number; total: number }
  range?: Range
}

interface Speed {
  secPerPage: number
  secPerLoc: number
}

/** Au-delà de cette durée, un appui n'est plus un tap mais le début d'un appui prolongé. */
const QUICK_TAP_MS = 350
/** Déplacement du doigt toléré pour un tap (au-delà, c'est un glissement). */
const MOVE_TOLERANCE_PX = 10
/** Une sélection apparue dans ce délai après un tap est considérée comme involontaire. */
const ACCIDENTAL_SELECTION_MS = 800

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

/** Panneau ouvert au-dessus de la barre d'outils du bas. */
type DockId = PanelTab | 'texte' | 'ecoute' | 'plus'

/** Barre d'outils du bas : une icône par intention. */
const TOOLS: { id: DockId; label: string; icon: IconName | 'Aa' }[] = [
  { id: 'toc', label: 'Sommaire', icon: 'list-bullets' },
  { id: 'notes', label: 'Notes', icon: 'note-pencil' },
  { id: 'texte', label: 'Texte', icon: 'Aa' },
  { id: 'ecoute', label: 'Écouter', icon: 'headphones' },
  { id: 'plus', label: 'Plus', icon: 'dots-three' },
]

const fmtMinutes = (min: number) => {
  if (!isFinite(min) || min <= 0) return ''
  if (min < 1) return '< 1 min'
  if (min < 60) return `${Math.round(min)} min`
  const h = Math.floor(min / 60)
  return `${h} h ${String(Math.round(min % 60)).padStart(2, '0')}`
}

export function Reader({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const [settings, setSettingsState] = useState<ReaderSettings | null>(null)
  // défilement automatique : en cours (et en pause ou non) ; null = arrêté
  const [auto, setAuto] = useState<{ paused: boolean } | null>(null)
  const autoRef = useRef<{ paused: boolean } | null>(null)
  autoRef.current = auto
  const [autoBar, setAutoBar] = useState(false)
  const autoBarTimer = useRef<number>()
  const settingsRef = useRef<ReaderSettings | null>(null)
  // réglages communs à tous les livres, et réglages de texte propres à ce livre (s'il en a)
  const globalRef = useRef<ReaderSettings | null>(null)
  const bookStyleRef = useRef<BookStyle | null>(null)
  // taille du corps du texte prévue par ce livre, mesurée à l'ouverture
  const baseRef = useRef<number | undefined>(undefined)
  const [bookOnly, setBookOnly] = useState(false)
  const [record, setRecord] = useState<BookRecord | null>(null)
  const [loc, setLoc] = useState<Loc | null>(null)
  const locRef = useRef<Loc | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false) // fichier du livre pas encore sur cet appareil
  const [attempt, setAttempt] = useState(0)
  const [chrome, setChrome] = useState(false)
  const [dock, setDock] = useState<DockId | null>(null)
  // d'un panneau à l'autre (Notes → Texte) : pas d'animation d'entrée, le panneau change sur place
  const prevDock = useRef<DockId | null>(null)
  const dockSwitch = !!dock && !!prevDock.current
  useEffect(() => {
    prevDock.current = dock
  }, [dock])
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  // livre converti depuis un PDF : l'original s'affiche page par page
  const [hasOriginal, setHasOriginal] = useState(false)
  // hauteur de la bande de l'appareil photo (plein écran) : la ligne d'information s'y place
  const [band, setBand] = useState(getSafe().top)
  useEffect(() => onSafe((s) => setBand(s.top)), [])
  const [pdfOpen, setPdfOpen] = useState<{ start: number; labels: Map<number, string> } | null>(null)
  // note de bas de page affichée sur place, et lien qui l'a ouverte
  const [note, setNote] = useState<{ note: Note; href: string; mark?: string } | null>(null)
  const noteOpen = useRef(false)
  noteOpen.current = !!note
  // positions quittées par un lien, le sommaire, la recherche… : la pastille ramène à la dernière
  const [origins, setOriginsState] = useState<Origin[]>([])
  const originsRef = useRef<Origin[]>([])
  const setOrigins = (o: Origin[]) => {
    originsRef.current = o
    setOriginsState(o)
  }
  // lecture reprise après le saut : la pastille se réduit en bouton rond
  const [away, setAwayState] = useState(false)
  const awayRef = useRef(false)
  const setAway = (v: boolean) => {
    awayRef.current = v
    setAwayState(v)
  }
  const jumping = useRef(0)
  const landed = useRef<{ section: number; page: number } | null>(null)
  // passage montré un instant après un saut
  const flashCfi = useRef<string | null>(null)
  const flashTimer = useRef<number>()
  // phrase en cours de lecture à voix haute (surlignée, les pages la suivent)
  const ttsCfi = useRef<string | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [activeAnn, setActiveAnn] = useState<{ ann: AnnotationRecord; rect: DOMRect } | null>(null)
  const [noteEdit, setNoteEdit] = useState<AnnotationRecord | null>(null)
  const [anns, setAnns] = useState<AnnotationRecord[]>([])
  const annsRef = useRef<Map<string, AnnotationRecord>>(new Map())
  const [clock, setClock] = useState(() => new Date())
  const [battery, setBattery] = useState<{ level: number; charging: boolean } | null>(null)
  const [brightnessHint, setBrightnessHint] = useState<number | null>(null)
  const ignoreTapUntil = useRef(0)
  // Heure du dernier appui bref (tap) : une sélection qui apparaît juste après n'est pas voulue
  const quickTapAt = useRef(0)
  // La position n'est enregistrée qu'une fois que l'utilisateur a bougé : ouvrir un livre sur un
  // appareil en retard ne doit pas écraser la position plus récente lue sur un autre appareil.
  const userMoved = useRef(false)
  const localPosAt = useRef(0)
  const [remotePos, setRemotePos] = useState<{ cfi: string; progress: number } | null>(null)

  // retour Android : ferme d'abord le panneau ouvert, puis le menu, avant de quitter le livre
  useBackClose(!!auto, () => stopAuto())
  useBackClose(chrome, () => setChrome(false))
  useBackClose(!!dock, () => setDock(null))
  useBackClose(!!pdfOpen, () => setPdfOpen(null))
  useBackClose(!!activeAnn, () => setActiveAnn(null))
  useBackClose(!!note, () => setNote(null))
  useBackClose(!!noteEdit, () => setNoteEdit(null))
  useBackClose(!!selection, () => {
    selection?.doc.getSelection()?.removeAllRanges()
    setSelection(null)
  })
  const speed = useRef<Speed>({ secPerPage: 0, secPerLoc: 0 })
  const lastTurn = useRef<{ t: number; loc: number; page: number } | null>(null)

  // ------------------------------------------------------------------ réglages

  const applySettings = useCallback((s: ReaderSettings) => {
    const view = viewRef.current
    const theme = THEMES[s.theme]
    applyThemeVars(s)
    if (!view?.renderer) return
    const r = view.renderer
    // le défilement automatique passe en mode défilement le temps de la lecture
    r.setAttribute('flow', autoRef.current ? 'scrolled' : s.flow)
    r.setAttribute('margin', `${s.marginV}px`)
    r.setAttribute('max-inline-size', `${s.maxWidth}px`)
    r.setAttribute('max-column-count', s.columns === '1' ? '1' : '2')
    const w = host.current?.clientWidth || window.innerWidth
    r.setAttribute('gap', `${clamp(((2 * s.marginH) / w) * 100, 0, 30).toFixed(2)}%`)
    if (s.animated) r.setAttribute('animated', '')
    else r.removeAttribute('animated')
    r.setStyles?.(bookCSS(s, baseRef.current))
    view.style.setProperty('--overlayer-highlight-opacity', theme.dark ? '0.4' : '0.35')
    view.style.setProperty('--overlayer-highlight-blend-mode', theme.dark ? 'screen' : 'multiply')
  }, [])

  /**
   * Enregistre les réglages affichés : ceux du texte vont au livre s'il garde les siens
   * (« Uniquement pour ce livre »), tout le reste aux réglages communs.
   */
  const persist = useCallback(
    (s: ReaderSettings) => {
      const bs = bookStyleRef.current
      let global = s
      if (bs) {
        const own = pickBookStyle(s)
        bookStyleRef.current = own
        saveBookStyle(bookId, own)
        global = { ...s, ...pickBookStyle(globalRef.current ?? s) }
      }
      globalRef.current = global
      saveSettings(global)
    },
    [bookId],
  )

  const setSettings = useCallback(
    (s: ReaderSettings) => {
      settingsRef.current = s
      setSettingsState(s)
      persist(s)
      applySettings(s)
    },
    [applySettings, persist],
  )

  const toggleBookOnly = useCallback(
    (on: boolean) => {
      const cur = settingsRef.current
      if (!cur) return
      setBookOnly(on)
      if (on) {
        const own = pickBookStyle(cur)
        bookStyleRef.current = own
        saveBookStyle(bookId, own)
        return
      }
      // retour aux réglages communs : le livre reprend leur police, leur taille, etc.
      bookStyleRef.current = null
      saveBookStyle(bookId, null)
      setSettings({ ...cur, ...pickBookStyle(globalRef.current ?? cur) })
    },
    [bookId, setSettings],
  )

  // ------------------------------------------------------------------ navigation

  const turn = useCallback((dir: 'prev' | 'next') => {
    const v = viewRef.current
    if (!v) return
    userMoved.current = true
    if (dir === 'next') v.next()
    else v.prev()
  }, [])

  // ------------------------------------------------------------------ défilement automatique

  const lineHeightPx = (s: ReaderSettings) => (16 * s.fontSize * s.lineHeight) / 100
  const autoSpeed = (s: ReaderSettings) => (s.autoScrollLpm * lineHeightPx(s)) / 60

  const showAutoBar = (ms = 3500) => {
    window.clearTimeout(autoBarTimer.current)
    setAutoBar(true)
    autoBarTimer.current = window.setTimeout(() => {
      // reste affichée tant que c'est en pause
      if (!autoRef.current?.paused) setAutoBar(false)
    }, ms)
  }

  const startAuto = () => {
    const view = viewRef.current
    const s = settingsRef.current
    if (!view?.renderer || !s) return
    setChrome(false)
    setDock(null)
    const st = { paused: false }
    autoRef.current = st
    setAuto(st)
    const r = view.renderer as any
    const go = () => r.startAutoScroll(autoSpeed(s))
    if (s.flow !== 'scrolled') {
      r.setAttribute('flow', 'scrolled') // le temps du défilement ; le mode pages revient à l'arrêt
      setTimeout(go, 400)
    } else go()
    showAutoBar()
  }

  const stopAuto = () => {
    const r = viewRef.current?.renderer as any
    r?.stopAutoScroll?.()
    autoRef.current = null
    setAuto(null)
    setAutoBar(false)
    const s = settingsRef.current
    if (r && s && s.flow !== 'scrolled') r.setAttribute('flow', s.flow)
  }

  function toggleAutoPause() {
    const cur = autoRef.current
    if (!cur) return
    const st = { paused: !cur.paused }
    autoRef.current = st
    setAuto(st)
    ;(viewRef.current?.renderer as any)?.pauseAutoScroll?.(st.paused)
    if (st.paused) {
      window.clearTimeout(autoBarTimer.current)
      setAutoBar(true)
    } else showAutoBar(2000)
  }

  const setAutoLpm = (lpm: number) => {
    const s = settingsRef.current
    if (!s) return
    const next = { ...s, autoScrollLpm: Math.round(clamp(lpm, 2, 200)) }
    settingsRef.current = next
    setSettingsState(next)
    persist(next)
    ;(viewRef.current?.renderer as any)?.setAutoScrollSpeed?.(autoSpeed(next))
    if (!autoRef.current?.paused) showAutoBar()
  }

  useEffect(() => () => window.clearTimeout(autoBarTimer.current), [])

  const doTap = useCallback(
    (x: number) => {
      const s = settingsRef.current
      if (!s) return
      if (noteOpen.current) {
        setNote(null)
        return
      }
      if (chromeRef.current || dockRef.current) {
        setChrome(false)
        setDock(null)
        return
      }
      // défilement automatique : un appui met en pause ou relance, et montre les réglages
      if (autoRef.current) {
        toggleAutoPause()
        return
      }
      // mode défilement : on avance en faisant défiler, pas en touchant ; tout appui ouvre le menu
      if (s.flow === 'scrolled') {
        setChrome(true)
        return
      }
      const w = window.innerWidth
      const zone = x < w * 0.3 ? 'left' : x > w * 0.7 ? 'right' : 'center'
      let action: TapAction
      if (s.tapAllNext) action = x < w * 0.2 ? 'prev' : zone === 'center' && x > w * 0.4 && x < w * 0.6 ? 'menu' : 'next'
      else action = zone === 'left' ? s.tapLeft : zone === 'right' ? s.tapRight : s.tapCenter
      if (action === 'menu') setChrome(true)
      else if (action === 'prev' || action === 'next') turn(action)
    },
    [turn],
  )

  const chromeRef = useRef(false)
  const dockRef = useRef<DockId | null>(null)
  chromeRef.current = chrome
  dockRef.current = dock

  // ------------------------------------------------------------------ sauts et retour

  const where = () => {
    const r = viewRef.current?.renderer
    return { section: r?.getContents?.()[0]?.index ?? 0, page: r?.page ?? 0 }
  }

  /** Montre un instant un passage (la note visée, ou la ligne retrouvée). */
  const flash = async (cfi?: string) => {
    const v = viewRef.current
    if (!v) return
    const clear = () => {
      const c = flashCfi.current
      flashCfi.current = null
      if (c) v.deleteAnnotation({ value: c }).catch(() => {})
    }
    window.clearTimeout(flashTimer.current)
    clear()
    if (!cfi || annsRef.current.has(cfi) || cfi === ttsCfi.current) return
    flashCfi.current = cfi
    await v.addAnnotation({ value: cfi }).catch(() => {})
    flashTimer.current = window.setTimeout(clear, 1600)
  }

  /** CFI du paragraphe qui contient un élément de la page affichée. */
  const blockCfi = (el: Element | null | undefined) => {
    const v = viewRef.current
    const c = v?.renderer?.getContents?.().find((x: { doc: Document }) => x.doc === el?.ownerDocument)
    if (!v || !c || !el) return undefined
    const block = blockOf(el)
    if ((block.textContent?.length ?? 0) > 3000) return undefined
    // bornes posées dans le texte : sur l'élément lui-même, la CFI se réduirait à un point
    const walker = el.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    const first = walker.nextNode() as Text | null
    if (!first) return undefined
    let end = first
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) end = n
    const range = el.ownerDocument.createRange()
    range.setStart(first, 0)
    range.setEnd(end, end.length)
    return v.getCFI(c.index, range)
  }

  /** Déplacement sans lecture : ne compte ni pour la vitesse de lecture, ni comme « lecture reprise ». */
  const travel = async (move: () => Promise<unknown> | undefined) => {
    const id = ++jumping.current
    lastTurn.current = null
    userMoved.current = true
    landed.current = null
    setAway(false)
    try {
      await move()
    } finally {
      if (id === jumping.current) landed.current = where()
      lastTurn.current = null
    }
  }

  /** Saut ailleurs dans le livre : la position quittée est retenue pour la pastille « Revenir ». */
  const jump = async (move: () => Promise<unknown> | undefined, kind: Origin['kind'], mark?: string) => {
    const l = locRef.current
    const list = originsRef.current
    const last = list[list.length - 1]
    // la page qu'on quitte est enregistrée tout de suite, sans attendre le regroupement
    flushPosition()
    // sommaire, recherche ou curseur plusieurs fois de suite : on garde la page de départ
    const same = kind === 'browse' && last?.kind === 'browse' && !awayRef.current
    if (l?.cfi && !same)
      setOrigins([...list, { cfi: l.cfi, section: l.sectionIndex, label: l.tocLabel, percent: l.fraction * 100, kind, mark }].slice(-20))
    await travel(move)
    // saut sur place (lien vers la page affichée) : rien à retrouver
    const cur = originsRef.current[originsRef.current.length - 1]
    if (cur && cur.cfi === locRef.current?.cfi) setOrigins(originsRef.current.slice(0, -1))
  }

  const goBack = async () => {
    const list = originsRef.current
    const o = list[list.length - 1]
    if (!o) return
    setOrigins(list.slice(0, -1))
    await travel(() => viewRef.current?.goTo(o.cfi))
    flash(o.mark)
  }

  const goTo = (target: unknown) => jump(() => viewRef.current?.goTo(target as never), 'browse')

  const followLink = async (href: string, mark?: string) => {
    setNote(null)
    setChrome(false)
    setDock(null)
    let target: { index: number; anchor?: (doc: Document) => unknown } | undefined
    await jump(async () => (target = await viewRef.current?.goTo(href)), 'link', mark)
    const doc = viewRef.current?.renderer?.getContents?.().find((x: { index: number }) => x.index === target?.index)?.doc as Document | undefined
    const el = doc && typeof target?.anchor === 'function' ? target.anchor(doc) : null
    if (el && (el as Node).nodeType === 1 && (el as Element).textContent?.trim()) flash(blockCfi(el as Element))
  }

  /** Lien touché dans le livre : note affichée sur place si on la trouve, sinon saut avec retour. */
  const onLink = async (e: CustomEvent) => {
    e.preventDefault()
    ignoreTapUntil.current = Date.now() + 400
    const v = viewRef.current
    const { a, href } = e.detail as { a: Element; href: string }
    if (!v) return
    const mark = blockCfi(a)
    try {
      const target = v.resolveNavigation(href)
      if (isBacklink(a)) {
        // numéro en tête de note : c'est le retour au texte d'où l'on vient
        const o = originsRef.current[originsRef.current.length - 1]
        if (o?.kind === 'link' && o.section === target?.index) return void goBack()
      } else {
        const kind = noteRef(a, (el) => /super|top|^\d/.test(el.ownerDocument.defaultView?.getComputedStyle(el).verticalAlign ?? ''))
        const section = kind && target ? v.book.sections[target.index] : null
        if (section?.createDocument) {
          const doc: Document = await section.createDocument()
          const el = target.anchor?.(doc)
          const found = extractNote(a, kind === 'sure', el?.nodeType === 1 ? el : null, (h) => section.resolveHref?.(h) ?? h)
          if (found) {
            setChrome(false)
            setDock(null)
            setNote({ note: found, href, mark })
            return
          }
        }
      }
    } catch {
      // note illisible : on suit le lien
    }
    followLink(href, mark)
  }

  // ------------------------------------------------------------------ lecture à voix haute

  useEffect(() => {
    let url: string | null = null
    Books.cover(bookId).then((b) => {
      if (b) setCoverUrl((url = URL.createObjectURL(b)))
    })
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [bookId])

  const onUnit = useCallback(async (u: AudioUnitTiming | null, section: number | null, follow = true) => {
    const v = viewRef.current
    if (!v) return
    const prev = ttsCfi.current
    ttsCfi.current = u?.c ?? null
    if (prev && prev !== u?.c && !annsRef.current.has(prev)) await v.deleteAnnotation({ value: prev }).catch(() => {})
    if (!u || section === null) return
    userMoved.current = true
    KV.set(`audioPos:${bookId}`, { index: section, cfi: u.c })
    if (document.visibilityState !== 'visible') return
    // tourne la page si la phrase n'est pas affichée
    try {
      const l = locRef.current
      let visible = false
      if (l && l.sectionIndex === section && l.range?.startContainer?.isConnected) {
        const end = l.range.cloneRange()
        end.collapse(false)
        const endCfi = v.getCFI(section, end)
        visible = CFI.compare(u.c, l.cfi) >= 0 && CFI.compare(u.c, endCfi) <= 0
      }
      // « Suivre le texte » désactivé : la phrase est surlignée, mais la page ne bouge pas
      if (!visible && !follow) return
      if (!visible) {
        const target = await v.resolveNavigation(u.c)
        if (target) await v.renderer.goTo(target)
      }
      await v.addAnnotation({ value: u.c })
    } catch {
      // passage pas encore affiché (changement de chapitre en cours) : la phrase suivante rattrapera
    }
  }, [bookId])

  const getListenStart = useCallback(() => {
    const l = locRef.current
    return { index: l?.sectionIndex ?? 0, cfi: l?.cfi }
  }, [])

  // ------------------------------------------------------------------ annotations

  const refreshAnns = useCallback(async () => {
    const list = await Annotations.forBook(bookId)
    annsRef.current = new Map(list.map((a) => [a.cfi, a]))
    setAnns(list)
    return list
  }, [bookId])

  const drawAll = useCallback(async () => {
    const v = viewRef.current
    if (!v) return
    for (const a of annsRef.current.values()) {
      if (a.kind === 'highlight') await v.addAnnotation({ value: a.cfi }).catch(() => {})
    }
  }, [])

  const saveAnn = useCallback(
    async (a: AnnotationRecord) => {
      await Annotations.put(a)
      await refreshAnns()
      if (a.kind === 'highlight') await viewRef.current?.addAnnotation({ value: a.cfi }).catch(() => {})
    },
    [refreshAnns],
  )

  const [pull, setPull] = useState<{ dir: 1 | -1; progress: number } | null>(null)
  const pullTimer = useRef<number>()
  const [undo, setUndo] = useState<AnnotationRecord[] | null>(null)
  const undoTimer = useRef<number>()
  const restoreAnns = async (list: AnnotationRecord[]) => {
    window.clearTimeout(undoTimer.current)
    setUndo(null)
    for (const x of list) await Annotations.put({ ...x, deleted: false })
    await refreshAnns()
    const a = list[0]
    if (a?.kind === 'highlight') await viewRef.current?.addAnnotation({ value: a.cfi }).catch(() => {})
  }

  const deleteAnn = useCallback(
    async (a: AnnotationRecord) => {
      // Le même passage surligné sur deux appareils donne deux enregistrements : on retire les deux,
      // sinon le surlignage disparaîtrait de la page mais reviendrait à la réouverture.
      const twins = (await Annotations.forBook(bookId)).filter((x) => x.id !== a.id && x.kind === a.kind && x.cfi === a.cfi)
      for (const x of [a, ...twins]) await Annotations.remove(x)
      if (a.kind === 'highlight') await viewRef.current?.deleteAnnotation({ value: a.cfi }).catch(() => {})
      await refreshAnns()
      // « Annuler » pendant quelques secondes plutôt qu'une demande de confirmation
      window.clearTimeout(undoTimer.current)
      setUndo([a, ...twins])
      undoTimer.current = window.setTimeout(() => setUndo(null), 6000)
    },
    [bookId, refreshAnns],
  )

  const createHighlight = useCallback(
    async (sel: Selection, color: string, style: AnnotationRecord['style'] = 'highlight', openNote = false) => {
      const existing = annsRef.current.get(sel.cfi)
      const now = Date.now()
      const a: AnnotationRecord = existing
        ? { ...existing, color, style, kind: 'highlight' }
        : {
            id: uid(),
            bookId,
            kind: 'highlight',
            cfi: sel.cfi,
            text: sel.text,
            color,
            style,
            note: '',
            chapter: locRef.current?.tocLabel ?? '',
            // numéro de page imprimé du PDF d'origine, pour citer le livre (livres convertis)
            ...(pageSpan(sel.range) ? { page: pageSpan(sel.range)! } : {}),
            progress: locRef.current?.fraction ?? 0,
            createdAt: now,
            updatedAt: now,
          }
      await saveAnn(a)
      sel.doc.getSelection()?.removeAllRanges()
      setSelection(null)
      if (openNote) setNoteEdit(a)
    },
    [bookId, saveAnn],
  )

  // ------------------------------------------------------------------ signets

  const bookmarkHere = useMemo(() => {
    if (!loc?.range) return null
    const v = viewRef.current
    if (!v) return null
    for (const a of anns) {
      if (a.kind !== 'bookmark') continue
      try {
        const { index, anchor } = v.resolveCFI(a.cfi)
        if (index !== loc.sectionIndex) continue
        const doc = loc.range.startContainer.ownerDocument
        if (!doc) continue
        const r = anchor(doc)
        if (loc.range.isPointInRange(r.startContainer, r.startOffset)) return a
      } catch {
        /* position illisible */
      }
    }
    return null
  }, [anns, loc])

  const toggleBookmark = useCallback(async () => {
    const l = locRef.current
    if (!l) return
    if (bookmarkHere) {
      await deleteAnn(bookmarkHere)
      return
    }
    const now = Date.now()
    await saveAnn({
      id: uid(),
      bookId,
      kind: 'bookmark',
      cfi: l.cfi,
      text: (l.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
      color: 'yellow',
      style: 'highlight',
      note: '',
      chapter: l.tocLabel,
      progress: l.fraction,
      createdAt: now,
      updatedAt: now,
    })
  }, [bookId, bookmarkHere, deleteAnn, saveAnn])

  // ------------------------------------------------------------------ ouverture du livre

  useEffect(() => {
    let cancelled = false
    let view: View | null = null
    ;(async () => {
      const g = await loadSettings()
      const own = await loadBookStyle(bookId)
      globalRef.current = g
      bookStyleRef.current = own
      setBookOnly(!!own)
      const s = own ? { ...g, ...own } : g
      settingsRef.current = s
      setSettingsState(s)
      applySettings(s)
      const rec = await Books.get(bookId)
      const file = await Books.file(bookId)
      if (cancelled) return
      if (!rec || rec.deleted) {
        setError('Ce livre ne fait plus partie de la bibliothèque.')
        return
      }
      if (!file) {
        // livre ajouté sur un autre appareil : son fichier arrive avec la synchronisation
        setError(null)
        setMissing(true)
        syncNow()
        return
      }
      setMissing(false)
      setRecord(rec)
      if (rec?.original) setHasOriginal(true)
      else getCatalog().then((c) => setHasOriginal(!!c.books.find((e) => e.id === bookId)?.original))
      localPosAt.current = rec.positionAt ?? 0
      speed.current = await KV.get<Speed>('speed', { secPerPage: 0, secPerLoc: 0 })
      await refreshAnns()
      if (cancelled) return
      view = document.createElement('foliate-view') as View
      viewRef.current = view
      host.current!.append(view)
      try {
        await view.open(file)
      } catch (e) {
        setError(`Impossible d'ouvrir ce livre : ${(e as Error).message}`)
        return
      }
      baseRef.current = view.isFixedLayout ? undefined : await textBase(bookId, view.book.sections)
      if (cancelled) return
      view.addEventListener('relocate', onRelocate as EventListener)
      view.addEventListener('load', onLoad as EventListener)
      view.addEventListener('draw-annotation', onDraw as EventListener)
      view.addEventListener('show-annotation', onShowAnn as EventListener)
      view.renderer.addEventListener('autoscroll', () => stopAuto())
      // mode défilement : traction en butée de chapitre (voir paginator.js)
      view.renderer.addEventListener('overscroll', ((e: CustomEvent<{ dir: 1 | -1; progress: number; done: boolean }>) => {
        window.clearTimeout(pullTimer.current)
        const { dir, progress } = e.detail
        setPull(progress > 0 ? { dir, progress } : null)
        // molette : pas d'événement de fin, on efface l'indication après un moment sans mouvement
        if (progress > 0) pullTimer.current = window.setTimeout(() => setPull(null), 700)
      }) as EventListener)
      view.addEventListener('create-overlay', () => drawAll())
      view.addEventListener('link', (e: Event) => void onLinkRef.current(e as CustomEvent))
      view.addEventListener('external-link', (e: Event) => {
        e.preventDefault()
        window.open((e as CustomEvent).detail.a.href, '_blank', 'noopener')
      })
      applySettings(settingsRef.current!)
      document.title = rec.title
      await view.init({ lastLocation: rec.cfi, showTextStart: !rec.cfi })
    })()
    return () => {
      cancelled = true
      view?.close()
      view?.remove()
      viewRef.current = null
      document.title = 'Lirr'
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, attempt])

  // Fichier attendu : on réessaie dès que la synchronisation l'a apporté
  useEffect(() => {
    if (!missing) return
    const onSynced = (e: Event) => {
      if ((e as CustomEvent).detail.books.includes(bookId)) setAttempt((a) => a + 1)
    }
    window.addEventListener('liseuse:synced', onSynced)
    return () => window.removeEventListener('liseuse:synced', onSynced)
  }, [missing, bookId])

  const onLinkRef = useRef(onLink)
  onLinkRef.current = onLink
  useEffect(() => () => window.clearTimeout(flashTimer.current), [])

  const saveTimer = useRef<number>()
  // Enregistrement de position en attente (on regroupe les pages tournées rapidement)
  const pendingSave = useRef<(() => void) | null>(null)
  const flushPosition = useCallback(() => {
    window.clearTimeout(saveTimer.current)
    const f = pendingSave.current
    pendingSave.current = null
    f?.()
  }, [])
  // Téléphone posé, changement d'appli, fermeture : la dernière page lue part tout de suite
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && flushPosition()
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flushPosition)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', flushPosition)
      flushPosition() // retour à la bibliothèque
    }
  }, [flushPosition])

  function onRelocate(e: CustomEvent) {
    const d = e.detail
    const r = viewRef.current?.renderer
    const sectionIndex = r?.getContents?.()[0]?.index ?? d.section?.current ?? 0
    const pages = Math.max(1, (r?.pages ?? 3) - 2)
    const page = clamp(r?.page ?? 1, 1, pages)
    const l: Loc = {
      cfi: d.cfi,
      fraction: d.fraction ?? 0,
      tocLabel: d.tocItem?.label?.trim() ?? '',
      tocHref: d.tocItem?.href,
      sectionIndex,
      page,
      pages,
      location: d.location,
      range: d.range,
    }
    // vitesse de lecture : temps passé sur chaque page lue en avançant
    const now = Date.now()
    const prev = lastTurn.current
    if (prev && l.location && (l.location.current > prev.loc || (l.page > prev.page && l.location.current >= prev.loc))) {
      const dt = (now - prev.t) / 1000
      if (dt > 2 && dt < 300) {
        const sp = speed.current
        sp.secPerPage = sp.secPerPage ? sp.secPerPage * 0.85 + dt * 0.15 : dt
        const dl = l.location.current - prev.loc
        if (dl > 0) {
          const perLoc = dt / dl
          sp.secPerLoc = sp.secPerLoc ? sp.secPerLoc * 0.85 + perLoc * 0.15 : perLoc
        }
        KV.set('speed', sp)
      }
    }
    lastTurn.current = { t: now, loc: l.location?.current ?? 0, page: l.page }
    // un simple appui sur la page déclenche aussi « relocate » (recalage de la page, sans
    // déplacement) : on ne ferme le menu de sélection ou d'un surlignage que si la page a changé
    const moved = locRef.current?.cfi !== l.cfi
    locRef.current = l
    setLoc(l)
    // pour l'accueil : chapitre en cours et temps restant pour le finir
    {
      const sp = speed.current
      const chapterMin = sp.secPerPage && l.pages ? ((l.pages - l.page) * sp.secPerPage) / 60 : undefined
      KV.set(`readState:${bookId}`, { chapter: l.tocLabel, chapterMin, at: Date.now() })
    }
    if (moved) {
      setSelection(null)
      setActiveAnn(null)
    }
    // on lit (ou on feuillette) là où le saut a mené : la pastille se fait discrète
    const at = landed.current
    if (at && !awayRef.current && originsRef.current.length) {
      const here = where()
      if (here.section !== at.section || here.page !== at.page) setAway(true)
    }
    window.clearTimeout(saveTimer.current)
    if (!userMoved.current) return
    // simple aller-retour vers une note : la position de lecture enregistrée reste celle du texte
    if (originsRef.current[originsRef.current.length - 1]?.kind === 'link' && !awayRef.current) return
    setRemotePos(null)
    pendingSave.current = () => {
      if (!l.cfi) return
      localPosAt.current = Date.now()
      Books.savePosition(bookId, l.cfi, l.fraction)
    }
    saveTimer.current = window.setTimeout(flushPosition, 800)
  }

  function onDraw(e: CustomEvent) {
    const { draw, annotation } = e.detail
    if (annotation.value === ttsCfi.current && !annsRef.current.has(annotation.value)) {
      draw(Overlayer.highlight, { color: 'rgba(80, 145, 235, 0.45)' })
      return
    }
    if (annotation.value === flashCfi.current && !annsRef.current.has(annotation.value)) {
      draw(Overlayer.highlight, { color: '#FF700F' })
      return
    }
    const a = annsRef.current.get(annotation.value)
    if (!a) return
    const color = HIGHLIGHT_COLORS[a.color]?.color ?? '#F4D03F'
    const fn =
      a.style === 'underline'
        ? Overlayer.underline
        : a.style === 'squiggly'
          ? Overlayer.squiggly
          : a.style === 'strikethrough'
            ? Overlayer.strikethrough
            : Overlayer.highlight
    draw(fn, { color, width: 2 })
  }

  function frameRect(doc: Document) {
    const fe = doc.defaultView?.frameElement as HTMLElement | null
    return fe?.getBoundingClientRect() ?? new DOMRect()
  }

  function onShowAnn(e: CustomEvent) {
    ignoreTapUntil.current = Date.now() + 400
    const { value, range } = e.detail
    const a = annsRef.current.get(value)
    if (!a || !range) return
    const doc = (range as Range).startContainer.ownerDocument!
    const fr = frameRect(doc)
    const rr = (range as Range).getBoundingClientRect()
    setSelection(null)
    setActiveAnn({ ann: a, rect: new DOMRect(fr.left + rr.left, fr.top + rr.top, rr.width, rr.height) })
  }

  function onLoad(e: CustomEvent) {
    const { doc, index } = e.detail as { doc: Document; index: number }
    const v = viewRef.current

    // « Toucher pour rechercher » de Chrome Android : un appui bref sur un mot ouvre une barre de
    // recherche Google. Chrome ne le fait pas sur un élément pouvant recevoir le focus, ni quand
    // la page traite l'appui (preventDefault, voir plus bas). La sélection par appui prolongé, qui
    // sert aux surlignages, n'est pas touchée.
    if (doc.body) {
      doc.body.setAttribute('tabindex', '-1')
      doc.body.style.outline = 'none'
    }

    // Appui bref ou appui prolongé ?
    // Un appui bref sert uniquement à l'interface (menu, tourner la page) : s'il provoque une
    // sélection de mot (Chrome Android le fait parfois), elle est annulée. Seul l'appui
    // prolongé sélectionne du texte et ouvre le menu de surlignage.
    let touchStart: { x: number; y: number; t: number } | null = null
    doc.addEventListener(
      'touchstart',
      (ev: TouchEvent) => {
        if (ev.touches.length !== 1) {
          touchStart = null
          return
        }
        const t = ev.touches[0]
        touchStart = { x: t.clientX, y: t.clientY, t: Date.now() }
      },
      { capture: true, passive: true },
    )
    doc.addEventListener(
      'touchmove',
      (ev: TouchEvent) => {
        if (!touchStart) return
        const t = ev.touches[0]
        if (Math.hypot(t.clientX - touchStart.x, t.clientY - touchStart.y) > MOVE_TOLERANCE_PX) {
          touchStart = null
          userMoved.current = true // glissement : page tournée ou défilement
        }
      },
      { capture: true, passive: true },
    )
    doc.addEventListener(
      'touchend',
      () => {
        if (touchStart && Date.now() - touchStart.t < QUICK_TAP_MS) quickTapAt.current = Date.now()
        touchStart = null
      },
      { capture: true, passive: true },
    )
    const afterQuickTap = () => Date.now() - quickTapAt.current < ACCIDENTAL_SELECTION_MS

    // Sélection de texte (appui prolongé) → menu de surlignage
    let selTimer: number | undefined
    const checkSelection = () => {
      const sel = doc.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection((cur) => (cur && cur.doc === doc ? null : cur))
        return
      }
      if (afterQuickTap()) {
        sel.removeAllRanges()
        setSelection((cur) => (cur && cur.doc === doc ? null : cur))
        return
      }
      const range = sel.getRangeAt(0)
      const text = sel.toString().replace(/\s+/g, ' ').trim()
      if (!text || !v) return
      const fr = frameRect(doc)
      const rr = range.getBoundingClientRect()
      setActiveAnn(null)
      setSelection({
        doc,
        index,
        range,
        text,
        cfi: v.getCFI(index, range),
        rect: new DOMRect(fr.left + rr.left, fr.top + rr.top, rr.width, rr.height),
      })
    }
    doc.addEventListener('pointerup', () => window.setTimeout(checkSelection, 20))
    doc.addEventListener('selectionchange', () => {
      guardSelection()
      window.clearTimeout(selTimer)
      selTimer = window.setTimeout(checkSelection, 350)
    })

    // Sélection qui « s'échappe » : quand le doigt passe sur un blanc (retrait de première ligne,
    // espace entre paragraphes), Chrome Android rattache ce point à la fin du chapitre (le texte
    // est mis en colonnes, une page n'en est qu'une). Une extrémité saute alors hors de l'écran
    // pendant que l'autre ne bouge pas : on annule ce saut et on garde la dernière sélection
    // correcte. « Tout sélectionner » (les deux extrémités bougent) n'est pas concerné.
    type Ends = { an: Node; ao: number; fn: Node; fo: number }
    let lastGood: Ends | null = null
    let fixing = false
    const onScreen = (node: Node, offset: number): boolean | null => {
      const r = doc.createRange()
      try {
        r.setStart(node, offset)
        r.setEnd(node, offset)
        let rect: DOMRect | undefined = r.getClientRects()[0]
        if (!rect && node.nodeType === Node.TEXT_NODE) {
          const len = (node as Text).length
          if (len) {
            r.setStart(node, Math.max(0, Math.min(offset, len - 1)))
            r.setEnd(node, Math.min(len, Math.max(offset, 1)))
            rect = r.getClientRects()[0]
          }
        }
        if (!rect || (!rect.width && !rect.height && !rect.left && !rect.top)) return null // inconnu
        const fr = frameRect(doc)
        const x = fr.left + rect.left
        const y = fr.top + rect.top
        return x > -8 && x < window.innerWidth + 8 && y > -8 && y < window.innerHeight + 8
      } catch {
        return null
      }
    }
    const guardSelection = () => {
      if (fixing) return
      const sel = doc.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) {
        lastGood = null
        return
      }
      const cur: Ends = { an: sel.anchorNode, ao: sel.anchorOffset, fn: sel.focusNode, fo: sel.focusOffset }
      const aIn = onScreen(cur.an, cur.ao)
      const fIn = onScreen(cur.fn, cur.fo)
      const fled = (aIn === false && fIn !== false) || (fIn === false && aIn !== false)
      if (!fled) {
        lastGood = cur
        return
      }
      fixing = true
      try {
        if (lastGood) {
          const kept = (n: Node, o: number) => (n === lastGood!.an && o === lastGood!.ao) || (n === lastGood!.fn && o === lastGood!.fo)
          // une seule extrémité a bougé, et c'est elle qui est sortie de l'écran : on revient en arrière
          if (kept(cur.an, cur.ao) || kept(cur.fn, cur.fo)) sel.setBaseAndExtent(lastGood.an, lastGood.ao, lastGood.fn, lastGood.fo)
        } else {
          // appui prolongé dans un blanc : on sélectionne le mot à l'extrémité restée à l'écran
          const [n, o] = aIn === false ? [cur.fn, cur.fo] : [cur.an, cur.ao]
          sel.collapse(n, o)
          const m = sel as unknown as { modify?: (a: string, d: string, g: string) => void }
          m.modify?.('move', 'forward', 'word')
          m.modify?.('move', 'backward', 'word')
          m.modify?.('extend', 'forward', 'word')
          if (sel.isCollapsed) sel.removeAllRanges()
          else lastGood = { an: sel.anchorNode!, ao: sel.anchorOffset, fn: sel.focusNode!, fo: sel.focusOffset }
        }
      } catch {
        /* sélection impossible à rétablir : on laisse faire Chrome */
      } finally {
        // l'événement « selectionchange » de notre propre correction arrive après coup
        window.setTimeout(() => (fixing = false), 0)
      }
    }

    // Tap : zones de l'écran
    doc.addEventListener('click', (ev: MouseEvent) => {
      const target = ev.target as Element | null
      if (target?.closest?.('a[href]')) return
      const sel = doc.getSelection()
      if (sel && !sel.isCollapsed) {
        // sélection involontaire créée par un appui bref : on l'efface et on traite le tap
        if (afterQuickTap()) sel.removeAllRanges()
        else return
      }
      const x = frameRect(doc).left + ev.clientX
      // l'appui est traité par Lirr (page, menu) : Chrome ne lance pas sa recherche
      ev.preventDefault()
      window.setTimeout(() => {
        if (Date.now() < ignoreTapUntil.current) return
        doTap(x)
      }, 0)
    })

    // Glissement vertical sur le bord gauche : luminosité (mode pages)
    let bright: { y: number; start: number; active: boolean } | null = null
    doc.addEventListener(
      'touchstart',
      (ev: TouchEvent) => {
        const s = settingsRef.current
        if (!s?.brightnessGesture || s.flow !== 'paginated' || ev.touches.length !== 1) return
        const t = ev.touches[0]
        const x = frameRect(doc).left + t.clientX
        if (x < window.innerWidth * 0.12) bright = { y: t.clientY, start: s.brightness, active: false }
      },
      { capture: true, passive: true },
    )
    doc.addEventListener(
      'touchmove',
      (ev: TouchEvent) => {
        if (!bright) return
        const t = ev.touches[0]
        const dy = bright.y - t.clientY
        if (!bright.active && Math.abs(dy) < 12) return
        bright.active = true
        ev.preventDefault()
        ev.stopImmediatePropagation()
        const s = settingsRef.current!
        const b = clamp(bright.start + dy / (window.innerHeight * 0.8), 0.15, 1)
        settingsRef.current = { ...s, brightness: b }
        setSettingsState(settingsRef.current)
        setBrightnessHint(b)
      },
      { capture: true, passive: false },
    )
    doc.addEventListener(
      'touchend',
      (ev: TouchEvent) => {
        if (bright?.active) {
          ev.stopImmediatePropagation()
          ignoreTapUntil.current = Date.now() + 400
          persist(settingsRef.current!)
          window.setTimeout(() => setBrightnessHint(null), 600)
        }
        bright = null
      },
      { capture: true },
    )

    doc.addEventListener('wheel', () => (userMoved.current = true), { passive: true })
    doc.addEventListener('keydown', onKey)
  }

  // ------------------------------------------------------------------ synchronisation reçue pendant la lecture

  useEffect(() => {
    const onSynced = async (e: Event) => {
      const { books, annotations } = (e as CustomEvent).detail as { books: string[]; annotations: boolean }
      if (!books.includes(bookId)) return
      const v = viewRef.current
      if (annotations && v) {
        // surlignages ajoutés, modifiés ou supprimés sur un autre appareil
        const before = new Map(annsRef.current)
        await refreshAnns()
        for (const a of before.values())
          if (a.kind === 'highlight' && !annsRef.current.has(a.cfi)) await v.deleteAnnotation({ value: a.cfi }).catch(() => {})
        await drawAll()
      }
      // position plus récente lue sur un autre appareil
      const rec = await Books.get(bookId)
      if (!rec?.cfi || (rec.positionAt ?? 0) <= localPosAt.current || rec.cfi === locRef.current?.cfi) return
      localPosAt.current = rec.positionAt ?? 0
      if (!userMoved.current) await v?.goTo(rec.cfi)
      else setRemotePos({ cfi: rec.cfi, progress: rec.progress })
    }
    window.addEventListener('liseuse:synced', onSynced)
    return () => window.removeEventListener('liseuse:synced', onSynced)
  }, [bookId, refreshAnns, drawAll])

  // ------------------------------------------------------------------ clavier, veille, horloge, batterie

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      const v = viewRef.current
      if (!v) return
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      switch (e.key) {
        case 'ArrowLeft':
          v.goLeft()
          break
        case 'ArrowRight':
          v.goRight()
          break
        case 'ArrowUp':
        case 'PageUp':
          if (settingsRef.current?.flow === 'paginated') v.prev()
          else return
          break
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
          if (settingsRef.current?.flow === 'paginated' || e.key !== ' ') v.next()
          else return
          break
        case 'AudioVolumeDown':
          if (settingsRef.current?.volumeKeys) v.next()
          else return
          break
        case 'AudioVolumeUp':
          if (settingsRef.current?.volumeKeys) v.prev()
          else return
          break
        case 'Escape':
          if (autoRef.current) stopAuto()
          setActiveAnn(null)
          setChrome(false)
          setDock(null)
          setNote(null)
          setSelection(null)
          e.preventDefault()
          return
        default:
          return
      }
      userMoved.current = true
      e.preventDefault()
    },
    [],
  )

  useEffect(() => {
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onKey])

  useEffect(() => {
    const t = window.setInterval(() => setClock(new Date()), 20_000)
    const nav = navigator as Navigator & { getBattery?: () => Promise<any> }
    let bat: any
    const upd = () => bat && setBattery({ level: bat.level, charging: bat.charging })
    nav.getBattery?.().then((b) => {
      bat = b
      upd()
      b.addEventListener('levelchange', upd)
      b.addEventListener('chargingchange', upd)
    })
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    if (!(settings?.keepAwake || (auto && !auto.paused)) || !('wakeLock' in navigator)) return
    let lock: any = null
    const acquire = async () => {
      try {
        lock = await (navigator as any).wakeLock.request('screen')
      } catch {
        /* refusé : ce n'est pas bloquant */
      }
    }
    const onVis = () => document.visibilityState === 'visible' && acquire()
    acquire()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      lock?.release?.()
    }
  }, [settings?.keepAwake, !!auto && !auto.paused])

  useEffect(() => {
    // seule la largeur compte pour la mise en page : une barre système qui apparaît un instant
    // (hauteur) ne doit pas faire recalculer les pages
    let width = window.innerWidth
    const onResize = () => {
      if (window.innerWidth === width) return
      width = window.innerWidth
      if (settingsRef.current) applySettings(settingsRef.current)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [applySettings])

  // ------------------------------------------------------------------ rendu

  if (missing && !error)
    return (
      <MissingFile
        onClose={onClose}
        onRetry={() => {
          syncNow()
          setAttempt((a) => a + 1)
        }}
      />
    )

  if (error)
    return (
      <div class="reader-error">
        <p>{error}</p>
        <button class="btn-primary" onClick={onClose}>
          Retour à la bibliothèque
        </button>
      </div>
    )

  const s = settings
  const sp = speed.current
  const chapterLeft = loc && sp.secPerPage ? ((loc.pages - loc.page) * sp.secPerPage) / 60 : NaN
  const bookLeft =
    loc?.location && sp.secPerLoc ? ((loc.location.total - loc.location.current) * sp.secPerLoc) / 60 : NaN
  const percent = loc ? Math.round(loc.fraction * 1000) / 10 : 0
  const book = viewRef.current?.book

  return (
    <div class={`reader ${dockSwitch ? 'dock-switch' : ''}`} style={{ background: 'var(--book-bg)', color: 'var(--book-fg)' }}>
      <div
        class="book-host"
        ref={host}
        // ligne d'information dans la bande de l'appareil photo : la marge du haut, qu'elle occupait,
        // recouvre cette bande au lieu de s'y ajouter (sinon le texte commence très bas)
        style={band >= 20 && settings ? { paddingTop: `${Math.max(0, band - settings.marginV + 6)}px` } : undefined}
      />

      {s && (
        <>
          <div
            class={`info top ${band >= 20 ? 'in-band' : ''}`}
            style={{ height: `${band >= 20 ? band : s.marginV}px` }}
          >
            <span class="info-l">{s.showChapter ? loc?.tocLabel : ''}</span>
            <span class="info-r">
              {s.showClock && clock.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
              {s.showBattery && battery && (
                <span class="battery">
                  {' '}
                  {battery.charging ? <Icon name="battery-charging" size="1.1em" /> : ''}
                  {Math.round(battery.level * 100)} %
                </span>
              )}
            </span>
          </div>
          <div class="info bottom" style={{ height: `${s.marginV}px` }}>
            <span class="info-l">
              {s.showPages && loc && s.flow === 'paginated' ? `${loc.page} / ${loc.pages}` : ''}
              {s.showTimeLeft && fmtMinutes(chapterLeft) ? `  ·  chapitre ${fmtMinutes(chapterLeft)}` : ''}
            </span>
            <span class="info-r">
              {s.showTimeLeft && fmtMinutes(bookLeft) ? `livre ${fmtMinutes(bookLeft)}  ·  ` : ''}
              {s.showPercent ? `${percent.toLocaleString('fr-FR')} %` : ''}
            </span>
          </div>
          {bookmarkHere && <div class="ribbon" title="Signet" />}
          <div class="dimmer" style={{ opacity: 1 - s.brightness }} />
          {brightnessHint !== null && <div class="toast">Luminosité {Math.round(brightnessHint * 100)} %</div>}
          {auto && autoBar && (
            <div class="auto-bar" role="toolbar" aria-label="Défilement automatique" onClick={(e) => e.stopPropagation()}>
              <button class="icon small" onClick={() => setAutoLpm((settings?.autoScrollLpm ?? 25) - 1)} aria-label="Plus lent">
                <Icon name="minus" />
              </button>
              <div class="auto-speed">
                <input
                  type="range"
                  min={2}
                  max={120}
                  step={1}
                  value={settings?.autoScrollLpm ?? 25}
                  aria-label="Vitesse du défilement"
                  onInput={(e) => setAutoLpm(Number((e.target as HTMLInputElement).value))}
                />
                <small>{settings?.autoScrollLpm ?? 25} lignes / min</small>
              </div>
              <button class="icon small" onClick={() => setAutoLpm((settings?.autoScrollLpm ?? 25) + 1)} aria-label="Plus rapide">
                <Icon name="plus" />
              </button>
              <button class="icon small" onClick={toggleAutoPause} aria-label={auto.paused ? 'Reprendre' : 'Pause'}>
                <Icon name={auto.paused ? 'play' : 'pause'} />
              </button>
              <button class="icon small" onClick={stopAuto} aria-label="Arrêter le défilement">
                <Icon name="x" />
              </button>
            </div>
          )}
          {pull && (
            <div class={`pull-hint ${pull.dir > 0 ? 'bottom' : 'top'} ${pull.progress >= 1 ? 'ready' : ''}`} aria-live="polite">
              <span class="pull-ring" style={{ '--p': pull.progress } as never}>
                <span class="pull-in">
                  <Icon name={pull.dir > 0 ? 'arrow-down' : 'arrow-up'} />
                </span>
              </span>
              {pull.progress >= 1
                ? pull.dir > 0
                  ? 'Relâche pour le chapitre suivant'
                  : 'Relâche pour le chapitre précédent'
                : pull.dir > 0
                  ? 'Tire pour le chapitre suivant'
                  : 'Tire pour le chapitre précédent'}
            </div>
          )}
          {undo && (
            <div class="toast undo" role="status">
              {undo[0].kind === 'bookmark' ? 'Signet supprimé' : 'Surlignage supprimé'}
              <button onClick={() => restoreAnns(undo)}>Annuler</button>
            </div>
          )}
        </>
      )}

      {chrome && s && !dock && (
        <div class="chrome-top">
          <button class="icon" onClick={onClose} title="Bibliothèque">
            <Icon name="arrow-left" />
          </button>
          <div class="chrome-title">
            <div>{record?.title}</div>
            <small>
              {loc?.tocLabel}
              {hasOriginal && pageSpan(loc?.range) ? ` · p. ${pageSpan(loc?.range)}` : ''}
            </small>
          </div>
          {hasOriginal && (
            <button
              class="icon"
              title="Page d'origine (PDF)"
              onClick={async () => {
                const b = viewRef.current?.book
                if (!b) return
                const here = pageAt(locRef.current?.range)
                const labels = await pageLabels(b as never)
                setChrome(false)
                setPdfOpen({ start: here?.index ?? 0, labels })
              }}
            >
              <Icon name="file-text" />
            </button>
          )}
          <button class="icon" onClick={startAuto} title="Défilement automatique">
            <Icon name="scroll" />
          </button>
          <button class="icon" onClick={() => setDock('search')} title="Rechercher">
            <Icon name="magnifying-glass" />
          </button>
          <button class={`icon ${bookmarkHere ? 'on' : ''}`} onClick={toggleBookmark} title="Signet">
            <Icon name={bookmarkHere ? 'bookmark-simple-fill' : 'bookmark-simple'} />
          </button>
        </div>
      )}

      {(chrome || dock) && s && (
        <div class="chrome-bottom">
          {!dock && (
            <div class="slider-row">
              <button class="icon small" title="Chapitre précédent" onClick={() => loc && goTo(Math.max(0, loc.sectionIndex - 1))}>
                <Icon name="caret-double-left" />
              </button>
              <input
                type="range"
                aria-label="Position dans le livre"
                min={0}
                max={1}
                step={0.0005}
                value={loc?.fraction ?? 0}
                onChange={(e) => {
                  const f = parseFloat((e.target as HTMLInputElement).value)
                  jump(() => viewRef.current?.goToFraction(f), 'browse')
                }}
              />
              <button
                class="icon small"
                title="Chapitre suivant"
                onClick={() => loc && goTo(Math.min((book?.sections?.length ?? 1) - 1, loc.sectionIndex + 1))}
              >
                <Icon name="caret-double-right" />
              </button>
            </div>
          )}
          <nav class="toolbar" aria-label="Menu du livre">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                class={dock === t.id ? 'on' : ''}
                aria-pressed={dock === t.id}
                onClick={() => {
                  setChrome(true)
                  setDock(dock === t.id ? null : t.id)
                }}
              >
                {t.icon === 'Aa' ? <span class="aa">Aa</span> : <Icon name={t.icon} />}
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      )}

      {book && record && (
        <Listen
          bookId={bookId}
          book={book}
          title={record.title}
          author={record.author}
          cover={coverUrl}
          open={dock === 'ecoute'}
          onCloseSheet={() => setDock(null)}
          onOpenSheet={() => {
            setChrome(true)
            setDock('ecoute')
          }}
          menuShown={chrome || !!dock || !!note}
          getStart={getListenStart}
          compare={CFI.compare}
          onUnit={onUnit}
        />
      )}

      {origins.length > 0 && !dock && !note && !pdfOpen && (
        <BackPill origin={origins[origins.length - 1]} mini={away} onBack={goBack} onStay={() => setOrigins([])} />
      )}

      {note && s && (
        <NotePanel
          note={note.note}
          settings={s}
          onLink={(href) => {
            if (viewRef.current?.book?.isExternal?.(href)) window.open(href, '_blank', 'noopener')
            else followLink(href, note.mark)
          }}
          onOpen={() => followLink(note.href, note.mark)}
          onClose={() => setNote(null)}
        />
      )}

      {pdfOpen && record && (
        <PdfPane
          bookId={bookId}
          title={record.title}
          start={pdfOpen.start}
          labels={pdfOpen.labels}
          onClose={async (page) => {
            setPdfOpen(null)
            // retour au texte, au passage qui ouvre la page qu'on regardait
            const b = viewRef.current?.book
            if (page !== pdfOpen.start && b) {
              const cfi = await cfiForPage(b as never, page)
              if (cfi) goTo(cfi)
            }
          }}
        />
      )}

      {remotePos && (
        <div class="remote-pos">
          <span>Reprendre où tu étais sur l'autre appareil ({Math.round(remotePos.progress * 100)} %)</span>
          <button
            class="btn-primary"
            onClick={() => {
              // la position vient de l'autre appareil : rien à renvoyer tant qu'on ne lit pas plus loin
              userMoved.current = false
              viewRef.current?.goTo(remotePos.cfi)
              setRemotePos(null)
            }}
          >
            Y aller
          </button>
          <button onClick={() => setRemotePos(null)} aria-label="Ignorer">
            <Icon name="x" />
          </button>
        </div>
      )}

      {selection && (
        <SelectionPopup
          sel={selection}
          existing={annsRef.current.get(selection.cfi)}
          onHighlight={(color, style) => createHighlight(selection, color, style)}
          onNote={() => createHighlight(selection, annsRef.current.get(selection.cfi)?.color ?? 'yellow', 'highlight', true)}
          onCopy={() => {
            navigator.clipboard?.writeText(selection.text)
            selection.doc.getSelection()?.removeAllRanges()
            setSelection(null)
          }}
          onSearch={() => {
            setSearchSeed(selection.text)
            selection.doc.getSelection()?.removeAllRanges()
            setSelection(null)
            setDock('search')
          }}
          onDefine={() => {
            window.open(`https://fr.wiktionary.org/wiki/${encodeURIComponent(selection.text.toLowerCase())}`, '_blank', 'noopener')
          }}
        />
      )}

      {activeAnn && (
        <AnnotationPopup
          ann={activeAnn.ann}
          rect={activeAnn.rect}
          onColor={async (color, style) => {
            const styleOnly = color === activeAnn.ann.color && style !== activeAnn.ann.style
            const ann = { ...activeAnn.ann, color, style }
            await saveAnn(ann)
            // changer le style laisse le menu ouvert (on peut encore changer la couleur)
            if (styleOnly) setActiveAnn((cur) => (cur ? { ...cur, ann } : cur))
            else setActiveAnn(null)
          }}
          onNote={() => {
            setNoteEdit(activeAnn.ann)
            setActiveAnn(null)
          }}
          onDelete={async () => {
            await deleteAnn(activeAnn.ann)
            setActiveAnn(null)
          }}
          onClose={() => setActiveAnn(null)}
        />
      )}

      {noteEdit && (
        <NoteEditor
          ann={noteEdit}
          onSave={async (note) => {
            await saveAnn({ ...noteEdit, note })
            setNoteEdit(null)
          }}
          onClose={() => setNoteEdit(null)}
        />
      )}

      {(dock === 'toc' || dock === 'notes' || dock === 'search') && viewRef.current && (
        <SidePanel
          tab={dock}
          setTab={setDock}
          view={viewRef.current}
          title={record?.title ?? ''}
          loc={loc}
          anns={anns}
          searchSeed={searchSeed}
          onGo={(target) => {
            goTo(target)
            setDock(null)
            setChrome(false)
          }}
          onEditNote={(a) => setNoteEdit(a)}
          onDelete={deleteAnn}
          onClose={() => setDock(null)}
        />
      )}

      {dock === 'texte' && s && <TextPanel settings={s} onChange={setSettings} bookOnly={bookOnly} onBookOnly={toggleBookOnly} />}
      {dock === 'plus' && s && <PlusPanel settings={s} onChange={setSettings} />}
    </div>
  )
}

let searchSeedGlobal = ''
function setSearchSeed(t: string) {
  searchSeedGlobal = t
}
const searchSeed = { get value() { return searchSeedGlobal } }

/** Livre connu mais dont le fichier n'est pas encore arrivé sur cet appareil. */
function MissingFile({ onClose, onRetry }: { onClose: () => void; onRetry: () => void }) {
  const [st, setSt] = useState(getStatus)
  useEffect(() => {
    const off = onStatus(setSt)
    return () => {
      off()
    }
  }, [])
  const text = !st.configured
    ? "Le fichier de ce livre n'est pas sur cet appareil, et la synchronisation n'est pas activée. Importe le fichier ici, ou connecte l'appareil à ton serveur."
    : st.running
      ? `Téléchargement du livre depuis ton serveur… ${st.detail ?? ''}`
      : st.error
        ? `Le livre n'a pas pu être téléchargé. Dernière erreur de synchronisation : ${st.error}.`
        : "Le fichier de ce livre n'est pas encore sur ton serveur : ouvre Lirr sur l'appareil où tu l'as importé pour l'y envoyer."
  return (
    <div class="reader-error" role="status" aria-live="polite">
      <p>{text}</p>
      {st.configured && (
        <button disabled={st.running} onClick={onRetry}>
          Réessayer
        </button>
      )}
      <button class="btn-primary" onClick={onClose}>
        Retour à la bibliothèque
      </button>
    </div>
  )
}
