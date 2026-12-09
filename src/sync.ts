// Synchronisation avec le serveur maison.
// Chaque appareil garde sa copie complète (lecture hors ligne) ; on échange seulement les changements.

import { makeBook } from './foliate/view.js'
import { KV, db, type AnnotationRecord, type BookRecord } from './db'
import { extractMeta, type BookMeta } from './meta'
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
  meta?: Omit<BookMeta, 'description'> // absente tant qu'aucun appareil ne l'a envoyée
  cover?: number // version de la couverture sur le serveur ; 0 : le livre n'en a pas
  original?: { format: 'pdf'; size: number } // PDF d'origine gardé sur le serveur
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
      await forgetRemoteCovers(new Set(data.catalog.map((e) => e.id)))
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
        await d.delete('originals', merged.id)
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

    // 4. PDF d'origine importés ici : envoyés au serveur, puis retirés de l'appareil sauf s'ils
    // sont gardés hors ligne (chargés à la demande sinon)
    await sendOriginals(cfg)

    // 5. Fiche et couverture des livres présents ici, pour ceux que le serveur n'a pas encore
    // (livres ajoutés avant cette version, ou par un appareil qui n'a pas pu les envoyer).
    if (await publishMissingInfo(cfg)) again = true

    const error = failed.length
      ? `${failed.length > 1 ? `${failed.length} livres non transférés` : `« ${failed[0]} » non transféré`} (${lastError})`
      : null
    setStatus({ running: false, detail: null, error, lastSyncAt: Date.now() })
    await KV.set('syncLastAt', Date.now())
  } catch (e) {
    setStatus({ running: false, detail: null, error: errorText(e) })
  }
}

// ------------------------------------------------------------------ PDF d'origine

const keptKey = 'originalsKept' // livres dont le PDF reste sur cet appareil (réglage propre à l'appareil)
export const keptOriginals = async () => new Set(await KV.get<string[]>(keptKey, []))

async function sendOriginals(cfg: SyncConfig) {
  const d = await db()
  const local = (await d.getAllKeys('originals')).map(String)
  if (!local.length) return
  const catalog = new Map((await getCatalog()).books.map((e) => [e.id, e]))
  const kept = await keptOriginals()
  for (const id of local) {
    const blob = await d.get('originals', id)
    const entry = catalog.get(id)
    if (!blob || !entry) continue // livre pas encore connu du serveur : au prochain passage
    try {
      if (entry.original?.size !== blob.size) {
        setStatus({ detail: `Envoi du PDF : ${entry.title}` })
        await api(cfg, `/api/originals/${id}`, { method: 'PUT', body: blob })
        again = true // le catalogue a changé : on le recharge
      }
      // le serveur l'a : la copie de l'appareil n'est gardée que si on l'a demandé
      if (!kept.has(id)) await d.delete('originals', id)
    } catch {
      // réessayé à la prochaine synchronisation ; la copie reste sur l'appareil en attendant
    }
  }
}

/** PDF d'origine d'un livre : copie de l'appareil, sinon lecture à la demande sur le serveur. */
export async function originalSource(id: string): Promise<{ blob: Blob } | { url: string; headers: Record<string, string> } | null> {
  const blob = await (await db()).get('originals', id)
  if (blob) return { blob }
  const cfg = await getConfig()
  if (!cfg) return null
  return { url: `${cfg.url}/api/originals/${id}`, headers: { Authorization: `Bearer ${cfg.secret}` } }
}

/** Garder (ou non) le PDF d'origine sur cet appareil, pour le lire hors ligne. */
export async function keepOriginal(id: string, keep: boolean, onProgress?: (done: number, total: number) => void) {
  const d = await db()
  const kept = await keptOriginals()
  if (keep) {
    if (!(await d.get('originals', id))) {
      const r = await apiNow(`/api/originals/${id}`)
      const total = Number(r.headers.get('content-length')) || 0
      const reader = r.body?.getReader()
      const parts: BlobPart[] = []
      let done = 0
      if (reader)
        for (;;) {
          const { value, done: end } = await reader.read()
          if (end) break
          parts.push(value)
          done += value.length
          onProgress?.(done, total)
        }
      const blob = reader ? new Blob(parts, { type: 'application/pdf' }) : await r.blob()
      await d.put('originals', blob, id)
    }
    kept.add(id)
  } else {
    kept.delete(id)
    // on ne retire la copie que si le serveur l'a bien
    const entry = (await getCatalog()).books.find((e) => e.id === id)
    if (entry?.original) await d.delete('originals', id)
  }
  await KV.set(keptKey, [...kept])
}

// ------------------------------------------------------------------ fiche et couverture

const PUBLISH_PER_SYNC = 5 // un livre se lit en entier pour sa fiche : on étale le travail
const publishTried = new Set<string>() // une tentative par livre et par session, même en cas d'échec

/** Envoie fiche et couverture des livres du catalogue qui n'en ont pas et dont le fichier est ici. */
async function publishMissingInfo(cfg: SyncConfig): Promise<boolean> {
  const d = await db()
  let sent = 0
  for (const e of (await getCatalog()).books) {
    if (e.meta || publishTried.has(e.id) || sent >= PUBLISH_PER_SYNC) continue
    const stored = await d.get('files', e.id)
    if (!stored) continue
    publishTried.add(e.id)
    try {
      await publishBookInfo(cfg, e.id, stored instanceof File ? stored : new File([stored], `${e.id}.${e.format}`))
      sent++
    } catch {
      // sans gravité : un autre appareil ou la prochaine session s'en chargera
    }
  }
  return sent > 0
}

async function publishBookInfo(cfg: SyncConfig, id: string, file: File) {
  const book = await makeBook(file)
  const meta = extractMeta(book.metadata)
  const d = await db()
  const cover = await fitCover((await d.get('covers', id)) ?? ((await book.getCover?.()) as Blob | null) ?? null)
  if (cover) await api(cfg, `/api/covers/${id}`, { method: 'PUT', body: cover })
  await api(cfg, `/api/meta/${id}`, jsonInit('PUT', meta))
}

/** Couverture raisonnable pour le serveur (5 Mo maximum) : réduite en JPEG si elle est trop lourde. */
async function fitCover(blob: Blob | null): Promise<Blob | null> {
  if (!blob || blob.size === 0) return null
  if (blob.size <= 1.5 * 1024 * 1024 && /^image\/(jpeg|png|gif|webp)$/.test(blob.type || 'image/jpeg')) return blob
  try {
    const img = await createImageBitmap(blob)
    const scale = Math.min(1, 1600 / img.height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.width * scale)
    canvas.height = Math.round(img.height * scale)
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
    img.close()
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
    return out && out.size <= 5 * 1024 * 1024 ? out : null
  } catch {
    return null
  }
}

// Couvertures des livres dont le fichier n'est pas ici (onglet Famille, livres pas encore
// téléchargés) : gardées sur l'appareil avec leur version, pour l'affichage hors ligne.
const coverKey = (id: string) => `rcover:${id}`
const coverLoads = new Map<string, Promise<Blob | null>>()

/** Couverture du serveur pour ce livre, depuis la copie de l'appareil si elle est à jour. */
export function remoteCover(id: string, version: number | undefined): Promise<Blob | null> {
  if (!version) return Promise.resolve(null)
  const k = `${id}:${version}`
  let p = coverLoads.get(k)
  if (!p) {
    p = (async () => {
      const kept = await KV.get<{ v: number; blob: Blob } | null>(coverKey(id), null)
      if (kept && kept.v === version) return kept.blob
      try {
        const blob = await (await apiNow(`/api/covers/${id}`)).blob()
        await KV.set(coverKey(id), { v: version, blob })
        return blob
      } catch {
        return kept?.blob ?? null // hors ligne : l'ancienne version plutôt que rien
      } finally {
        coverLoads.delete(k)
      }
    })()
    coverLoads.set(k, p)
  }
  return p
}

/** Oublie les couvertures des livres qui ne sont plus dans le catalogue. */
async function forgetRemoteCovers(keep: Set<string>) {
  const d = await db()
  for (const k of await d.getAllKeys('kv', IDBKeyRange.bound('rcover:', 'rcover:\uffff')))
    if (!keep.has(String(k).slice(7))) await d.delete('kv', k)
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
