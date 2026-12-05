import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Books, type BookRecord } from '../db'
import { importBook } from './importBook'
import { SyncBadge, SyncDialog } from './SyncDialog'

type Sort = 'recent' | 'title' | 'author' | 'progress'

function Cover({ book }: { book: BookRecord }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let u: string | null = null
    Books.cover(book.id).then((b) => {
      if (b) {
        u = URL.createObjectURL(b)
        setUrl(u)
      }
    })
    return () => {
      if (u) URL.revokeObjectURL(u)
    }
  }, [book.id])
  if (url) return <img class="cover-img" src={url} alt="" loading="lazy" />
  // Couverture générée : titre et auteur sur fond coloré stable
  const hue = [...book.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0)
  return (
    <div class="cover-gen" style={{ background: `hsl(${hue} 35% 32%)` }}>
      <div class="cover-gen-title">{book.title}</div>
      <div class="cover-gen-author">{book.author}</div>
    </div>
  )
}

export function Library({ onOpen, justConnected }: { onOpen: (id: string) => void; justConnected?: boolean }) {
  const [books, setBooks] = useState<BookRecord[]>([])
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('lib-sort') as Sort) || 'recent')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)
  const [menuFor, setMenuFor] = useState<BookRecord | null>(null)
  // Suppression en deux temps ; l'armement ne vaut que pour le livre dont le menu est ouvert
  const [confirmDelete, setConfirmDelete] = useState(false)
  const openMenu = (b: BookRecord | null) => {
    setConfirmDelete(false)
    setMenuFor(b)
  }
  const [local, setLocal] = useState<Set<string> | null>(null) // livres dont le fichier est ici
  const input = useRef<HTMLInputElement>(null)

  const [syncOpen, setSyncOpen] = useState(!!justConnected)
  const [rev, setRev] = useState(0) // change quand la synchro apporte des livres ou des couvertures

  const refresh = async () => {
    const [list, files] = await Promise.all([Books.all(), Books.fileIds()])
    setLocal(files)
    setBooks(list)
  }
  useEffect(() => {
    refresh()
    const onSynced = () => {
      setRev((r) => r + 1)
      refresh()
    }
    window.addEventListener('liseuse:synced', onSynced)
    return () => window.removeEventListener('liseuse:synced', onSynced)
  }, [])
  useEffect(() => localStorage.setItem('lib-sort', sort), [sort])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = books.filter((b) => !q || b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q))
    const cmp: Record<Sort, (a: BookRecord, b: BookRecord) => number> = {
      recent: (a, b) => Math.max(b.lastReadAt, b.addedAt) - Math.max(a.lastReadAt, a.addedAt),
      title: (a, b) => a.title.localeCompare(b.title, 'fr'),
      author: (a, b) => a.author.localeCompare(b.author, 'fr') || a.title.localeCompare(b.title, 'fr'),
      progress: (a, b) => b.progress - a.progress,
    }
    return list.sort(cmp[sort])
  }, [books, sort, query])

  const current = useMemo(
    () => books.filter((b) => b.lastReadAt && !b.finished).sort((a, b) => b.lastReadAt - a.lastReadAt)[0],
    [books],
  )

  async function addFiles(files: FileList | File[]) {
    const list = Array.from(files)
    let lastId: string | null = null
    const errors: string[] = []
    for (const [i, f] of list.entries()) {
      setBusy(`Import ${i + 1}/${list.length} : ${f.name}`)
      try {
        lastId = await importBook(f)
      } catch (e) {
        errors.push(`${f.name} : ${(e as Error).message}`)
      }
    }
    setBusy(null)
    await refresh()
    if (errors.length) alertBox(errors.join('\n'))
    else if (list.length === 1 && lastId) onOpen(lastId)
  }

  const [alertText, alertBox] = useState<string | null>(null)

  // Échap ferme la fenêtre ouverte (clavier)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      alertBox(null)
      openMenu(null)
      setSyncOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div
      class={`library ${drag ? 'dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
      }}
    >
      <header class="lib-header">
        <h1>Bibliothèque</h1>
        <div class="lib-tools">
          <input
            class="lib-search"
            type="search"
            placeholder="Rechercher"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          <select value={sort} onChange={(e) => setSort((e.target as HTMLSelectElement).value as Sort)}>
            <option value="recent">Récents</option>
            <option value="title">Titre</option>
            <option value="author">Auteur</option>
            <option value="progress">Progression</option>
          </select>
          <SyncBadge onClick={() => setSyncOpen(true)} />
          <button class="btn-primary" onClick={() => input.current?.click()}>
            + Importer
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept=".epub,.mobi,.azw,.azw3,.fb2,.fbz,.cbz,application/epub+zip"
            hidden
            onChange={(e) => {
              const f = (e.target as HTMLInputElement).files
              if (f?.length) addFiles(f)
              ;(e.target as HTMLInputElement).value = ''
            }}
          />
        </div>
      </header>

      {current && !query && (
        <button class="continue" onClick={() => onOpen(current.id)}>
          <div class="continue-cover">
            <Cover key={`${current.id}-${rev}`} book={current} />
          </div>
          <div class="continue-text">
            <div class="continue-label">Reprendre la lecture</div>
            <div class="continue-title">{current.title}</div>
            <div class="continue-meta">
              {current.author} · {Math.round(current.progress * 100)} %
            </div>
            <div class="bar">
              <div style={{ width: `${current.progress * 100}%` }} />
            </div>
          </div>
        </button>
      )}

      {books.length === 0 ? (
        <div class="empty">
          <p>Ta bibliothèque est vide.</p>
          <p>Importe un livre EPUB (ou MOBI, AZW3, FB2, CBZ), ou glisse-le ici.</p>
        </div>
      ) : (
        <div class="grid">
          {shown.map((b) => (
            <div class="book" key={b.id}>
              <button
                class={`book-cover ${local && !local.has(b.id) ? 'remote' : ''}`}
                onClick={() => onOpen(b.id)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  openMenu(b)
                }}
              >
                <Cover key={`${b.id}-${rev}`} book={b} />
                {b.progress > 0 && (
                  <div class="book-progress">
                    <div style={{ width: `${b.progress * 100}%` }} />
                  </div>
                )}
                {b.finished && <span class="badge">Terminé</span>}
                {local && !local.has(b.id) && <span class="badge badge-remote">Pas encore téléchargé</span>}
              </button>
              <button class="book-info" onClick={() => openMenu(b)} aria-label={`Options : ${b.title}`}>
                <div class="book-title">{b.title}</div>
                <div class="book-author">
                  {b.author}
                  {b.progress > 0 && !b.finished ? ` · ${Math.round(b.progress * 100)} %` : ''}
                </div>
              </button>
            </div>
          ))}
        </div>
      )}

      {busy && <div class="toast">{busy}</div>}
      {alertText && (
        <div class="modal-back" onClick={() => alertBox(null)}>
          <div class="modal" onClick={(e) => e.stopPropagation()}>
            <p style={{ whiteSpace: 'pre-wrap' }}>{alertText}</p>
            <button class="btn-primary" onClick={() => alertBox(null)}>
              OK
            </button>
          </div>
        </div>
      )}
      {menuFor && (
        <div class="modal-back" onClick={() => openMenu(null)}>
          <div class="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{menuFor.title}</h3>
            <p class="muted">
              {menuFor.author} · {menuFor.format.toUpperCase()} · {(menuFor.size / 1e6).toFixed(1)} Mo
            </p>
            <div class="modal-actions">
              <button
                onClick={async () => {
                  // version à jour (la synchro a pu changer la position depuis l'ouverture du menu)
                  const cur = (await Books.get(menuFor.id)) ?? menuFor
                  await Books.put({ ...cur, finished: !menuFor.finished, updatedAt: Date.now() })
                  openMenu(null)
                  refresh()
                }}
              >
                {menuFor.finished ? 'Marquer comme non lu' : 'Marquer comme terminé'}
              </button>
              <button
                class="danger"
                onClick={async () => {
                  if (!confirmDelete) {
                    setConfirmDelete(true)
                    return
                  }
                  await Books.remove(menuFor.id)
                  openMenu(null)
                  refresh()
                }}
              >
                {confirmDelete ? 'Confirmer la suppression' : 'Supprimer de la bibliothèque'}
              </button>
              <button onClick={() => openMenu(null)}>
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
      {syncOpen && <SyncDialog justConnected={justConnected} onClose={() => setSyncOpen(false)} />}
      {drag && <div class="drop-hint">Dépose tes livres ici</div>}
    </div>
  )
}

