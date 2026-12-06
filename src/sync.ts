// Synchronisation avec le serveur maison.
// Chaque appareil garde sa copie complète (lecture hors ligne) ; on échange seulement les changements.

import { makeBook } from './foliate/view.js'
import { KV, db, type AnnotationRecord, type BookRecord } from './db'
import { mergeAnnotation, mergeBook, sameRecord } from '../server/merge.js'

export const DEFAULT_URL = 'https://lecture.arnaudorsatelli.com'

export interface SyncConfig {
  url: string
  secret: string
}

interface SyncCursor {
  lastRev: number // dernier changement du serveur déjà reçu
  lastPush: number // heure locale du dernier envoi réussi
}

export interface SyncStatus {
  configured: boolean
  running: boolean
  lastSyncAt: number
  error: string | null
  detail: string | null // progression (téléchargement d'un livre…)
}

let status: SyncStatus = { configured: false, running: false, lastSyncAt: 0, error: null, detail: null }
const listeners = new Set<(s: SyncStatus) => void>()

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch }
  for (const l of listeners) l(status)
}

export const getStatus = () => status
export function onStatus(fn: (s: SyncStatus) => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// ------------------------------------------------------------------ famille

/** Livre du serveur, tel que cette personne le voit (onglet Famille). */
export interface CatalogEntry {
  id: string
  title: string
  author: string
  format: string
  size: number
  addedAt: number
  owner: string
  ownerName: string
  shared: boolean
  mine: boolean
}
export interface Me {
  id: string
  name: string
  admin: boolean
}
export interface UserInfo {
  id: string
  name: string
  createdAt: number
  revoked: boolean
  books: number
}

export const getCatalog = () => KV.get<{ rev: number; books: CatalogEntry[] }>('catalog', { rev: 0, books: [] })
export const getMe = () => KV.get<Me | null>('me', null)

async function apiNow(path: string, init: RequestInit = {}) {
  const cfg = await getConfig()
  if (!cfg) throw new Error("La synchronisation n'est pas activée")
  return api(cfg, path, init)
}
const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

/** Partager un livre avec la famille, ou le rendre privé (personne qui l'a ajouté, ou administrateur). */
export async function setShared(id: string, shared: boolean) {
  await apiNow(`/api/catalog/${id}`, jsonInit('POST', { shared }))
  await syncNow()
}
/** Effacer un livre du serveur pour tout le monde (fichier, audio, et bibliothèque de chacun). */
export async function deleteForAll(id: string) {
  await apiNow(`/api/catalog/${id}`, { method: 'DELETE' })
  await syncNow()
}

/** Connexion par code court : l'appareil reçoit sa propre clé. Renvoie le nom de la personne. */
export async function redeemCode(url: string, code: string): Promise<string> {
  const base = url.trim().replace(/\/+$/, '')
  let r: Response
  try {
    r = await fetch(`${base}/api/redeem`, { method: 'POST', body: JSON.stringify({ code }) })
  } catch {
    throw new Error('Serveur injoignable : vérifie ta connexion internet.')
  }
  if (!r.ok) throw new Error((await r.text().catch(() => '')) || `Erreur du serveur (${r.status})`)
  const { key, name } = (await r.json()) as { key: string; name: string }
  await setConfig({ url: base, secret: key })
  return name
}
/** Code pour connecter un autre appareil (le sien ; l'administrateur peut en créer pour une personne). */
export const newCode = async (user?: string) =>
  (await (await apiNow('/api/codes', jsonInit('POST', user ? { user } : {}))).json()) as { code: string; codeExpiresAt: number }

// Gestion des accès (administrateur)
export const listUsers = async () => ((await (await apiNow('/api/users')).json()) as { users: UserInfo[] }).users
type Invite = { user: UserInfo; key: string; code: string; codeExpiresAt: number }
export const createUser = async (name: string) => (await (await apiNow('/api/users', jsonInit('POST', { name }))).json()) as Invite
export const renewUserKey = async (id: string) =>
  (await (await apiNow(`/api/users/${id}/key`, jsonInit('POST', {}))).json()) as Invite
export const revokeUser = async (id: string) => {
  await apiNow(`/api/users/${id}`, { method: 'DELETE' })
}

// ------------------------------------------------------------------ configuration

export const getConfig = () => KV.get<SyncConfig | null>('syncConfig', null)

export async function setConfig(cfg: SyncConfig | null) {
  if (cfg) cfg = { url: cfg.url.trim().replace(/\/+$/, ''), secret: cfg.secret.trim() }
  await KV.set('syncConfig', cfg)
  // Nouveau serveur ou nouvelle clé : on repart de zéro pour tout renvoyer et tout recevoir
  await KV.set('syncCursor', { lastRev: 0, lastPush: 0 } satisfies SyncCursor)
  await KV.set('catalog', { rev: 0, books: [] })
  await KV.set('me', null)
  window.dispatchEvent(new Event('liseuse:catalog'))
  setStatus({ configured: !!cfg, error: null, lastSyncAt: 0 })
  if (cfg) return syncNow()
}

/** Vérifie l'adresse et la clé avant de les enregistrer. Renvoie un message d'erreur ou null. */
export async function testConfig(cfg: SyncConfig): Promise<string | null> {
  const url = cfg.url.trim().replace(/\/+$/, '')
  try {
    const r = await fetch(`${url}/api/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.secret.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ since: Number.MAX_SAFE_INTEGER }),
    })
    if (r.status === 401) return 'Clé secrète incorrecte.'
    if (!r.ok) return `Le serveur répond par une erreur (${r.status}).`
    return null
  } catch {
    return "Serveur injoignable. Vérifie l'adresse, ta connexion, et la route dans Cloudflare."
  }
}

// ------------------------------------------------------------------ échange avec le serveur

async function api(cfg: SyncConfig, path: string, init: RequestInit = {}) {
  const r = await fetch(`${cfg.url}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.secret}`, ...(init.headers ?? {}) },
  })
  if (r.status === 401) throw new Error('Clé secrète incorrecte (accès retiré ?)')
  // refus expliqué par le serveur (droits sur un livre, personne inconnue…)
  if (r.status === 403 || r.status === 404) throw new Error((await r.text().catch(() => '')) || `Erreur du serveur (${r.status})`)
  if (!r.ok) throw new Error(`Erreur du serveur (${r.status})`)
  return r
}

async function coverOf(file: File): Promise<Blob | null> {
  try {
    const book = await makeBook(file)
    return (await book.getCover?.()) ?? null
  } catch {
    return null
  }
}

let running: Promise<void> | null = null
let again = false

/** Lance une synchronisation (ou en programme une autre si l'une est déjà en cours). */
export function syncNow(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    try {
      do {
        again = false
        await syncOnce()
      } while (again)
    } finally {
      running = null
    }
  })()
  return running
}

async function syncOnce() {
  const cfg = await getConfig()
  setStatus({ configured: !!cfg })
  if (!cfg) return
  if (!navigator.onLine) {
    setStatus({ error: 'Hors connexion' })
    return
  }
  setStatus({ running: true, detail: null })
  const changedBooks = new Set<string>()
  let changedAnns = false
  try {
    const cursor = await KV.get<SyncCursor>('syncCursor', { lastRev: 0, lastPush: 0 })
    const startedAt = Date.now()
    const d = await db()

    // 1. Envoi des changements locaux, réception de ceux des autres appareils
    const localBooks = await d.getAll('books')
    const localAnns = await d.getAll('annotations')
    const res = await api(cfg, '/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        since: cursor.lastRev,
        catalogRev: (await getCatalog()).rev,
        books: localBooks.filter((b) => b.updatedAt > cursor.lastPush || (b.positionAt ?? 0) > cursor.lastPush),
        annotations: localAnns.filter((a) => a.updatedAt > cursor.lastPush),
      }),
    })
    const data = (await res.json()) as {
      rev: number
      books: BookRecord[]
      annotations: AnnotationRecord[]
      files: string[]
      me?: Me
      catalogRev?: number
      catalog?: CatalogEntry[]
    }
    if (data.me) await KV.set('me', data.me)
    if (data.catalog) {
      await KV.set('catalog', { rev: data.catalogRev ?? 0, books: data.catalog })
      window.dispatchEvent(new Event('liseuse:catalog'))
    }

    // 2. Fusion de ce qui vient du serveur
    for (const remote of data.books) {
      const local = await d.get('books', remote.id)
      const merged = mergeBook(local, remote)
      if (local && sameRecord(local, merged)) continue
      await d.put('books', merged)
      changedBooks.add(merged.id)
      if (merged.deleted) {
        await d.delete('files', merged.id)
        await d.delete('covers', merged.id)
        for (const k of await d.getAllKeys('audio', IDBKeyRange.bound(`${merged.id}/`, `${merged.id}/\uffff`))) await d.delete('audio', k)
      }
    }
    for (const remote of data.annotations) {
      const local = await d.get('annotations', remote.id)
      const merged = mergeAnnotation(local, remote)
      if (local && sameRecord(local, merged)) continue
      await d.put('annotations', merged)
      changedAnns = true
      changedBooks.add(merged.bookId)
    }
    if (changedBooks.size || changedAnns) announce(changedBooks, changedAnns)
    // Positions, surlignages et notes sont échangés : on le retient tout de suite, pour qu'un
    // fichier qui ne passe pas (trop gros, coupure) n'oblige pas à tout renvoyer à chaque fois.
    await KV.set('syncCursor', { lastRev: data.rev, lastPush: startedAt } satisfies SyncCursor)

    // 3. Livres : chaque fichier est à la fois sur l'appareil et sur le serveur.
    // Un livre en échec n'empêche pas les suivants de passer.
    const onServer = new Set(data.files)
    const books = (await d.getAll('books')).filter((b) => !b.deleted)
    const failed: string[] = []
    let lastError = ''
    for (const b of books) {
      const hasLocal = (await d.count('files', b.id)) > 0
      try {
        if (!hasLocal && onServer.has(b.id)) {
          setStatus({ detail: `Téléchargement : ${b.title}` })
          const blob = await (await api(cfg, `/api/files/${b.id}`)).blob()
          // livre supprimé pendant le téléchargement : on ne garde pas le fichier
          if ((await d.get('books', b.id))?.deleted) continue
          // Le lecteur a besoin d'un nom de fichier (avec l'extension) pour reconnaître le format
          const file = new File([blob], `${b.id}.${b.format}`)
          await d.put('files', file, b.id)
          const cover = await coverOf(file)
          if (cover) await d.put('covers', cover, b.id)
          announce(new Set([b.id]), false)
        } else if (hasLocal && !onServer.has(b.id)) {
          setStatus({ detail: `Envoi : ${b.title}` })
          const blob = (await d.get('files', b.id))!
          await api(cfg, `/api/files/${b.id}`, { method: 'PUT', body: blob })
        }
      } catch (e) {
        failed.push(b.title)
        lastError = errorText(e)
      }
    }

    const error = failed.length
      ? `${failed.length > 1 ? `${failed.length} livres non transférés` : `« ${failed[0]} » non transféré`} (${lastError})`
      : null
    setStatus({ running: false, detail: null, error, lastSyncAt: Date.now() })
    await KV.set('syncLastAt', Date.now())
  } catch (e) {
    setStatus({ running: false, detail: null, error: errorText(e) })
  }
}

function errorText(e: unknown) {
  const msg = (e as Error)?.message ?? String(e)
  if (msg === 'Failed to fetch' || e instanceof TypeError) return 'Serveur injoignable'
  if (msg.includes('(413)')) return 'fichier trop volumineux pour le serveur'
  return msg
}

function announce(books: Set<string>, annotations: boolean) {
  window.dispatchEvent(new CustomEvent('liseuse:synced', { detail: { books: [...books], annotations } }))
}

// ------------------------------------------------------------------ déclencheurs automatiques

let debounce: number | undefined

/** À appeler une fois au démarrage de l'appli. */
export async function startAutoSync() {
  const cfg = await getConfig()
  setStatus({ configured: !!cfg, lastSyncAt: await KV.get('syncLastAt', 0) })
  // Un changement local part quelques secondes après (on regroupe les pages tournées)
  window.addEventListener('liseuse:changed', () => {
    window.clearTimeout(debounce)
    // Appli en arrière-plan (téléphone posé, autre appli) : les minuteries y sont suspendues,
    // on envoie donc tout de suite, sinon l'autre appareil ne verrait pas la dernière page lue.
    if (document.visibilityState === 'hidden') {
      debounce = undefined
      syncNow()
    } else debounce = window.setTimeout(() => syncNow(), 5000)
  })
  // Retour sur l'appli, retour du réseau, et toutes les minutes tant que l'appli est affichée
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncNow()
    else if (debounce) {
      // on part : on envoie tout de suite ce qui était en attente
      window.clearTimeout(debounce)
      debounce = undefined
      syncNow()
    }
  })
  window.addEventListener('online', () => syncNow())
  window.setInterval(() => document.visibilityState === 'visible' && syncNow(), 60_000)
  syncNow()
}

/** Lien de connexion d'un nouvel appareil (contient la clé : à ne pas diffuser). */
export function connectLink(cfg: SyncConfig) {
  const base = `${location.origin}${location.pathname}`
  return `${base}#/connexion?u=${encodeURIComponent(cfg.url)}&k=${encodeURIComponent(cfg.secret)}`
}

/** Si l'appli est ouverte par un lien de connexion, enregistre la configuration. */
export async function consumeConnectLink(): Promise<boolean> {
  const m = location.hash.match(/^#\/connexion\?(.*)$/)
  if (!m) return false
  const p = new URLSearchParams(m[1])
  const url = p.get('u')
  const secret = p.get('k')
  history.replaceState(null, '', `${location.pathname}${location.search}`)
  if (!url || !secret) return false
  await setConfig({ url, secret })
  return true
}
