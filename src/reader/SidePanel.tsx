import { Icon } from '../ui/Icon'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { View } from '../foliate/view.js'
import type { AnnotationRecord } from '../db'
import { HIGHLIGHT_COLORS } from './settings'
import type { Loc } from './Reader'

export type PanelTab = 'toc' | 'notes' | 'search'

interface TocRow {
  label: string
  href: string
  depth: number
}

const flatten = (items: any[] = [], depth = 0, out: TocRow[] = []) => {
  for (const it of items) {
    out.push({ label: (it.label ?? '').trim(), href: it.href, depth })
    if (it.subitems?.length) flatten(it.subitems, depth + 1, out)
  }
  return out
}

function exportMarkdown(title: string, anns: AnnotationRecord[]) {
  const lines = [`# ${title}`, '']
  let chapter = ''
  for (const a of anns) {
    if (a.chapter !== chapter) {
      chapter = a.chapter
      lines.push(`## ${chapter || 'Sans chapitre'}`, '')
    }
    if (a.kind === 'bookmark') lines.push(`- 🔖 ${a.text}`, '')
    else {
      lines.push(`> ${a.text.replace(/\n/g, '\n> ')}`, '')
      if (a.note) lines.push(a.note, '')
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.replace(/[\\/:*?"<>|]/g, '_')} - notes.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function SidePanel(props: {
  tab: PanelTab
  setTab: (t: PanelTab) => void
  view: View
  title: string
  loc: Loc | null
  anns: AnnotationRecord[]
  searchSeed: { value: string }
  onGo: (target: string | number) => void
  onEditNote: (a: AnnotationRecord) => void
  onDelete: (a: AnnotationRecord) => void
  onClose: () => void
}) {
  const { tab, view, loc } = props
  return (
    <>
      <div class="panel-back" onClick={props.onClose} />
      <aside class="panel">
        <div class="panel-tabs">
          <button class={tab === 'toc' ? 'on' : ''} onClick={() => props.setTab('toc')}>
            Sommaire
          </button>
          <button class={tab === 'notes' ? 'on' : ''} onClick={() => props.setTab('notes')}>
            Notes
          </button>
          <button class={tab === 'search' ? 'on' : ''} onClick={() => props.setTab('search')}>
            Recherche
          </button>
        </div>
        <div class="panel-body">
          {tab === 'toc' && <Toc view={view} loc={loc} onGo={props.onGo} />}
          {tab === 'notes' && (
            <Notes
              anns={props.anns}
              title={props.title}
              onGo={props.onGo}
              onEditNote={props.onEditNote}
              onDelete={props.onDelete}
            />
          )}
          {tab === 'search' && <Search view={view} seed={props.searchSeed} onGo={props.onGo} />}
        </div>
      </aside>
    </>
  )
}

function Toc({ view, loc, onGo }: { view: View; loc: Loc | null; onGo: (t: string) => void }) {
  const rows = useMemo(() => flatten(view.book?.toc), [view])
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => current.current?.scrollIntoView({ block: 'center' }), [])
  if (!rows.length) return <p class="muted pad">Ce livre n'a pas de table des matières.</p>
  return (
    <div class="toc">
      {rows.map((r, i) => {
        const on = !!loc?.tocHref && r.href === loc.tocHref
        return (
          <button
            key={i}
            ref={on ? current : undefined}
            class={`toc-row ${on ? 'on' : ''}`}
            style={{ paddingLeft: `${14 + r.depth * 16}px` }}
            onClick={() => onGo(r.href)}
          >
            {r.label}
          </button>
        )
      })}
    </div>
  )
}

function Notes(props: {
  anns: AnnotationRecord[]
  title: string
  onGo: (t: string) => void
  onEditNote: (a: AnnotationRecord) => void
  onDelete: (a: AnnotationRecord) => void
}) {
  const [filter, setFilter] = useState<'all' | 'highlight' | 'note' | 'bookmark'>('all')
  const list = useMemo(
    () =>
      props.anns
        .filter((a) =>
          filter === 'all'
            ? true
            : filter === 'bookmark'
              ? a.kind === 'bookmark'
              : filter === 'note'
                ? a.kind === 'highlight' && !!a.note
                : a.kind === 'highlight',
        )
        .sort((a, b) => a.progress - b.progress),
    [props.anns, filter],
  )
  return (
    <div>
      <div class="chips">
        {(
          [
            ['all', 'Tout'],
            ['highlight', 'Surlignages'],
            ['note', 'Notes'],
            ['bookmark', 'Signets'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} class={filter === id ? 'on' : ''} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <p class="muted pad">
          Rien pour l'instant. Sélectionne du texte pour surligner, ou touche <Icon name="bookmark-simple" /> pour poser un signet.
        </p>
      ) : (
        list.map((a) => (
          <div class="ann" key={a.id}>
            <button class="ann-main" onClick={() => props.onGo(a.cfi)}>
              <span
                class="ann-bar"
                style={{ background: a.kind === 'bookmark' ? 'currentColor' : HIGHLIGHT_COLORS[a.color]?.color }}
              />
              <span class="ann-text">
                <small>
                  {a.kind === 'bookmark' ? 'Signet · ' : ''}
                  {a.chapter} · {Math.round(a.progress * 100)} %
                </small>
                <span class={a.kind === 'bookmark' ? 'muted' : ''}>{a.text}</span>
                {a.note && <em class="ann-note">{a.note}</em>}
              </span>
            </button>
            <div class="ann-actions">
              {a.kind === 'highlight' && <button onClick={() => props.onEditNote(a)}>Note</button>}
              <button class="danger" onClick={() => props.onDelete(a)}>
                Suppr.
              </button>
            </div>
          </div>
        ))
      )}
      {props.anns.length > 0 && (
        <button class="btn-wide" onClick={() => exportMarkdown(props.title, [...props.anns].sort((a, b) => a.progress - b.progress))}>
          Exporter les notes (Markdown)
        </button>
      )}
    </div>
  )
}

interface Hit {
  cfi: string
  excerpt: { pre: string; match: string; post: string }
  label: string
}

function Search({ view, seed, onGo }: { view: View; seed: { value: string }; onGo: (t: string) => void }) {
  const [q, setQ] = useState(seed.value)
  const [hits, setHits] = useState<Hit[]>([])
  const [progress, setProgress] = useState<number | null>(null)
  const runId = useRef(0)

  async function run(query: string) {
    const id = ++runId.current
    setHits([])
    if (query.trim().length < 2) return
    setProgress(0)
    const out: Hit[] = []
    for await (const r of view.search({ query: query.trim(), matchCase: false, matchDiacritics: false, matchWholeWords: false })) {
      if (id !== runId.current) return
      if (r === 'done') break
      if (r.progress != null) setProgress(r.progress)
      if (r.subitems) {
        for (const s of r.subitems) out.push({ cfi: s.cfi, excerpt: s.excerpt, label: r.label })
        setHits([...out])
      }
    }
    if (id === runId.current) setProgress(null)
  }

  useEffect(() => {
    if (seed.value) run(seed.value)
    return () => {
      runId.current++
      view.clearSearch()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div>
      <form
        class="search-form"
        onSubmit={(e) => {
          e.preventDefault()
          run(q)
        }}
      >
        <input
          type="search"
          placeholder="Rechercher dans le livre"
          value={q}
          autoFocus
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
        />
        <button class="btn-primary" type="submit">
          OK
        </button>
      </form>
      {progress !== null && <div class="muted pad">Recherche… {Math.round(progress * 100)} %</div>}
      {progress === null && q.trim().length >= 2 && hits.length === 0 && <div class="muted pad">Aucun résultat.</div>}
      {hits.length > 0 && <div class="muted pad">{hits.length} résultat(s)</div>}
      {hits.map((h, i) => (
        <button key={i} class="hit" onClick={() => onGo(h.cfi)}>
          <small>{h.label}</small>
          <span>
            {h.excerpt.pre}
            <mark>{h.excerpt.match}</mark>
            {h.excerpt.post}
          </span>
        </button>
      ))}
    </div>
  )
}
