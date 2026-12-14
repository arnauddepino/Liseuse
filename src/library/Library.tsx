import { useBackClose } from '../ui/backstack'
import { Icon } from '../ui/Icon'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Books, type BookRecord } from '../db'
import { importBook, importMoonHighlights } from './importBook'
import { SyncBadge, SyncDialog, useSyncStatus } from './SyncDialog'
import { deleteForAll, getCatalog, getMe, remoteCover, setShared, syncNow, type CatalogEntry, type Me } from '../sync'

type Sort = 'recent' | 'title' | 'author' | 'progress'

/**
 * Couverture du livre : celle de l'appareil si le fichier est ici, sinon celle du serveur
 * (`remote` : sa version dans le catalogue), sinon une couverture générée.
 */
function Cover({ book, remote }: { book: Pick<BookRecord, 'id' | 'title' | 'author'>; remote?: number }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let u: string | null = null
    let gone = false
    ;(async () => {
      const b = (await Books.cover(book.id)) ?? (await remoteCover(book.id, remote))
      if (b && !gone) {
        u = URL.createObjectURL(b)
        setUrl(u)
      }
    })()
    return () => {
      gone = true
      if (u) URL.revokeObjectURL(u)
    }
  }, [book.id, remote])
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
  const moonInput = useRef<HTMLInputElement>(null)
  // Suppression en deux temps ; l'armement ne vaut que pour le livre dont le menu est ouvert
  const [confirmDelete, setConfirmDelete] = useState(false)
  const openMenu = (b: BookRecord | null) => {
    setConfirmDelete(false)
    setConfirmPurge(false)
    setMenuFor(b)
  }
  const [local, setLocal] = useState<Set<string> | null>(null) // livres dont le fichier est ici
  const input = useRef<HTMLInputElement>(null)

  const [syncOpen, setSyncOpen] = useState(!!justConnected)
  // Bibliothèque familiale : livres du serveur, et qui je suis
  const sync = useSyncStatus()
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [me, setMe] = useState<Me | null>(null)
  const [tab, setTab] = useState<'mine' | 'family'>('mine')
  const [famFor, setFamFor] = useState<CatalogEntry | null>(null)
  const [pending, setPending] = useState<File[] | null>(null) // fichiers choisis, en attente du choix de partage
  const [shareNew, setShareNew] = useState(true)
  const [confirmPurge, setConfirmPurge] = useState(false)
  const [working, setWorking] = useState(false)
  useEffect(() => {
    const load = async () => {
      setCatalog((await getCatalog()).books)
      setMe(await getMe())
    }
    load()
    window.addEventListener('liseuse:catalog', load)
    window.addEventListener('liseuse:synced', load)
    return () => {
      window.removeEventListener('liseuse:catalog', load)
      window.removeEventListener('liseuse:synced', load)
    }
  }, [])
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

  const family = useMemo(() => {
    const mine = new Set(books.map((b) => b.id))
    const q = query.trim().toLowerCase()
    return catalog
      .filter((e) => !mine.has(e.id))
      .filter((e) => !q || e.title.toLowerCase().includes(q) || e.author.toLowerCase().includes(q) || e.ownerName.toLowerCase().includes(q))
      .sort((a, b) => b.addedAt - a.addedAt)
  }, [catalog, books, query])
  const showTabs = sync.configured && catalog.length > 0
  // version de la couverture du serveur, par livre (pour les livres dont le fichier n'est pas ici)
  const serverCover = useMemo(() => new Map(catalog.map((e) => [e.id, e.cover])), [catalog])
  const inFamily = showTabs && tab === 'family'

  async function addFromFamily(e: CatalogEntry) {
    // un livre retiré plus tôt reprend sa progression ; sinon il commence au début
    const old = await Books.get(e.id)
    const now = Date.now()
    const { deleted: _d, ...rest } = old ?? ({} as Partial<BookRecord>)
    await Books.put({
      lastReadAt: 0,
      progress: 0,
      ...rest,
      id: e.id,
      title: e.title,
      author: e.author,
      format: e.format,
      size: e.size,
      addedAt: now,
      updatedAt: now,
    } as BookRecord)
    setFamFor(null)
    setTab('mine')
    await refresh()
    syncNow()
  }

  /** Choix du partage avant l'import, si l'appareil est relié au serveur. */
  function chooseFiles(files: FileList | File[]) {
    const all = Array.from(files)
    // exports de surlignages Moon+ Reader : rattachés au livre du même titre
    const moon = all.filter((f) => /\.mrexpt$/i.test(f.name))
    if (moon.length) importMoon(moon)
    const list = all.filter((f) => !/\.mrexpt$/i.test(f.name))
    if (!list.length) return
    if (sync.configured) {
      setShareNew(true)
      setPending(list)
    } else addFiles(list)
  }

  const current = useMemo(
    () => books.filter((b) => b.lastReadAt && !b.finished).sort((a, b) => b.lastReadAt - a.lastReadAt)[0],
    [books],
  )

  async function importMoon(files: File[], target?: BookRecord) {
    const lines: string[] = []
    for (const f of files) {
      setBusy('Surlignages Moon+ Reader…')
      try {
        const r = await importMoonHighlights(f, target, (step) => setBusy(step))
        lines.push(
          `« ${r.book.title} » : ${r.added} surlignage${r.added > 1 ? 's' : ''} repris` +
            (r.already ? `, ${r.already} déjà présent${r.already > 1 ? 's' : ''}` : '') +
            '.' +
            (r.resumed ? '\nLa lecture reprendra au dernier passage surligné.' : '') +
            (r.notFound.length
              ? `\n${r.notFound.length} passage${r.notFound.length > 1 ? 's' : ''} introuvable${r.notFound.length > 1 ? 's' : ''} dans ce fichier du livre :\n` +
                r.notFound.map((t) => `· ${t}…`).join('\n')
              : ''),
        )
      } catch (e) {
        lines.push(`${f.name} : ${(e as Error).message}`)
      }
    }
    setBusy(null)
    await refresh()
    alertBox(lines.join('\n\n'))
  }

  async function addFiles(files: FileList | File[], shared = true) {
    const list = Array.from(files)
    let lastId: string | null = null
    const errors: string[] = []
    for (const [i, f] of list.entries()) {
      setBusy(`Import ${i + 1}/${list.length} : ${f.name}`)
      try {
        lastId = await importBook(f, shared, (step) => setBusy(`Import ${i + 1}/${list.length} : ${step}`))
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

  // retour Android : ferme la fenêtre ouverte au lieu de quitter l'application
  useBackClose(!!alertText, () => alertBox(null))
  useBackClose(!!menuFor, () => openMenu(null))
  useBackClose(syncOpen, () => setSyncOpen(false))
  useBackClose(!!famFor, () => setFamFor(null))
  useBackClose(!!pending, () => setPending(null))

  // Échap ferme la fenêtre ouverte (clavier)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      alertBox(null)
      openMenu(null)
      setSyncOpen(false)
      setFamFor(null)
      setPending(null)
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
        if (e.dataTransfer?.files?.length) chooseFiles(e.dataTransfer.files)
      }}
    >
      <header class="lib-header">
        <h1>
          <img class="brand" src="./logo.svg" alt="" height="34" />
          Bibliothèque
        </h1>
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
            <Icon name="plus" /> Importer
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept=".epub,.mobi,.azw,.azw3,.fb2,.fbz,.cbz,.pdf,.mrexpt,application/epub+zip,application/pdf"
            hidden
            onChange={(e) => {
              const f = (e.target as HTMLInputElement).files
              if (f?.length) chooseFiles(f)
              ;(e.target as HTMLInputElement).value = ''
            }}
          />
        </div>
      </header>

      {showTabs && (
        <div class="lib-tabs" role="tablist">
          <button role="tab" aria-selected={!inFamily} class={!inFamily ? 'on' : ''} onClick={() => setTab('mine')}>
            Ma bibliothèque
          </button>
          <button role="tab" aria-selected={inFamily} class={inFamily ? 'on' : ''} onClick={() => setTab('family')}>
            Famille{family.length ? ` (${family.length})` : ''}
          </button>
        </div>
      )}

      {inFamily ? (
        family.length === 0 ? (
          <div class="empty">
            <p>{query ? 'Aucun livre de la famille ne correspond.' : 'Tu as déjà tous les livres partagés par la famille.'}</p>
          </div>
        ) : (
          <div class="grid">
            {family.map((e) => (
              <div class="book" key={e.id}>
                <button class="book-cover" onClick={() => setFamFor(e)} aria-label={`${e.title} : ajouter à ma bibliothèque`}>
                  <Cover book={e} remote={e.cover} />
                </button>
                <button class="book-info" onClick={() => setFamFor(e)}>
                  <div class="book-title">{e.title}</div>
                  <div class="book-author">{e.author}</div>
                  <div class="book-owner">{e.mine ? 'Ajouté par toi' : `Ajouté par ${e.ownerName}`}</div>
                </button>
              </div>
            ))}
          </div>
        )
      ) : null}

      {!inFamily && current && !query && (
        <button class="continue" onClick={() => onOpen(current.id)}>
          <div class="continue-cover">
            <Cover key={`${current.id}-${rev}`} book={current} remote={serverCover.get(current.id)} />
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

      {inFamily ? null : books.length === 0 ? (
        <div class="empty">
          <p class="empty-title">Commence ta bibliothèque</p>
          <p>Ajoute un livre EPUB, PDF, MOBI, AZW3, FB2 ou CBZ, ou glisse-le ici.</p>
          <p>
            <button class="btn-primary" onClick={() => input.current?.click()}>
              <Icon name="plus" /> Importer un livre
            </button>
          </p>
          {showTabs && family.length > 0 && (
            <p>
              <button class="btn-primary" onClick={() => setTab('family')}>
                Voir les {family.length} livre{family.length > 1 ? 's' : ''} de la famille
              </button>
            </p>
          )}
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
                <Cover key={`${b.id}-${rev}`} book={b} remote={serverCover.get(b.id)} />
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
            {(() => {
              const e = catalog.find((x) => x.id === menuFor.id)
              if (!e) return null
              return (
                <p class="muted small">
                  {e.mine ? 'Ajouté par toi' : `Ajouté par ${e.ownerName}`} ·{' '}
                  {e.shared ? 'partagé avec la famille' : 'privé, visible par toi seul'}
                </p>
              )
            })()}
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
              <button onClick={() => moonInput.current?.click()}>Reprendre les surlignages de Moon+ Reader…</button>
              <input
                ref={moonInput}
                type="file"
                hidden
                onChange={(e) => {
                  const f = (e.target as HTMLInputElement).files?.[0]
                  ;(e.target as HTMLInputElement).value = ''
                  const target = menuFor
                  openMenu(null)
                  if (f) importMoon([f], target)
                }}
              />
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
                {confirmDelete
                  ? 'Confirmer'
                  : sync.configured
                    ? 'Retirer de ma bibliothèque'
                    : 'Supprimer de la bibliothèque'}
              </button>
              {confirmDelete && sync.configured && catalog.find((x) => x.id === menuFor.id)?.shared && (
                <p class="muted small">Il reste dans l'onglet Famille : tu pourras le reprendre là où tu en étais.</p>
              )}
              {(() => {
                const e = catalog.find((x) => x.id === menuFor.id)
                if (!e || !(e.mine || me?.admin)) return null
                return (
                  <>
                    <button
                      disabled={working}
                      onClick={async () => {
                        setWorking(true)
                        try {
                          await setShared(e.id, !e.shared)
                        } catch (err) {
                          alertBox((err as Error).message)
                        }
                        setWorking(false)
                      }}
                    >
                      {e.shared ? 'Ne plus partager avec la famille' : 'Partager avec la famille'}
                    </button>
                    <button
                      class="danger"
                      disabled={working}
                      onClick={async () => {
                        if (!confirmPurge) return setConfirmPurge(true)
                        setWorking(true)
                        try {
                          await deleteForAll(e.id)
                          openMenu(null)
                          await refresh()
                        } catch (err) {
                          alertBox((err as Error).message)
                        }
                        setWorking(false)
                      }}
                    >
                      {confirmPurge ? 'Confirmer : effacer pour tout le monde' : 'Supprimer pour toute la famille'}
                    </button>
                    {confirmPurge && (
                      <p class="muted small warn-text">
                        Le fichier et l'audio sont effacés du serveur, et le livre disparaît de la bibliothèque de chacun.
                      </p>
                    )}
                  </>
                )
              })()}
              <button onClick={() => openMenu(null)}>
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
      {famFor && (
        <div class="modal-back" onClick={() => setFamFor(null)}>
          <div class="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{famFor.title}</h3>
            <p class="muted">
              {famFor.author} · {famFor.format.toUpperCase()} · {(famFor.size / 1e6).toFixed(1)} Mo
            </p>
            <p class="muted small">{famFor.mine ? 'Ajouté par toi' : `Ajouté par ${famFor.ownerName}`}</p>
            <div class="modal-actions">
              <button class="btn-primary" onClick={() => addFromFamily(famFor)}>
                Ajouter à ma bibliothèque
              </button>
              <button onClick={() => setFamFor(null)}>Fermer</button>
            </div>
          </div>
        </div>
      )}
      {pending && (
        <div class="modal-back" onClick={() => setPending(null)}>
          <div class="modal" onClick={(e) => e.stopPropagation()}>
            <h3>
              Ajouter {pending.length > 1 ? `${pending.length} livres` : `« ${pending[0].name.replace(/\.[^.]+$/, '')} »`}
            </h3>
            <label class="check-row">
              <input type="checkbox" checked={shareNew} onChange={(e) => setShareNew((e.target as HTMLInputElement).checked)} />
              <span>Partager avec la famille</span>
            </label>
            <p class="muted small">
              {shareNew
                ? "Les autres membres le verront dans l'onglet Famille et pourront l'ajouter à leur bibliothèque. Ta progression et tes notes restent personnelles."
                : 'Il reste privé : visible par toi seul. Tu pourras le partager plus tard depuis ses options.'}
            </p>
            <div class="modal-actions">
              <button
                class="btn-primary"
                onClick={() => {
                  const files = pending
                  setPending(null)
                  addFiles(files, shareNew)
                }}
              >
                Ajouter
              </button>
              <button onClick={() => setPending(null)}>Annuler</button>
            </div>
          </div>
        </div>
      )}
      {syncOpen && <SyncDialog justConnected={justConnected} onClose={() => setSyncOpen(false)} />}
      {drag && <div class="drop-hint">Dépose tes livres ici</div>}
    </div>
  )
}

