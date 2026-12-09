import { openDB, type IDBPDatabase } from 'idb'

/** Un livre de la bibliothèque. Les champs datés servent à la synchronisation entre appareils. */
export interface BookRecord {
  id: string // SHA-1 du fichier (16 premiers caractères), identique d'un appareil à l'autre
  title: string
  author: string
  format: string
  size: number
  addedAt: number
  updatedAt: number
  lastReadAt: number
  progress: number // 0..1
  cfi?: string // position de lecture
  positionAt?: number // date de la dernière position (pour départager entre appareils)
  finished?: boolean
  deleted?: boolean // retiré de ma bibliothèque
  shared?: boolean // choix fait à l'import : livre visible par la famille sur le serveur
  /** Livre converti depuis un PDF : l'original est gardé sur le serveur (affichage page par page). */
  original?: { format: 'pdf'; size: number }
}

export type AnnotationKind = 'highlight' | 'bookmark'
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly' | 'strikethrough'

export interface AnnotationRecord {
  id: string
  bookId: string
  kind: AnnotationKind
  cfi: string
  text: string
  color: string // nom de couleur : yellow, green, blue, pink, purple
  style: HighlightStyle
  note: string
  chapter: string
  page?: string // numéro de page imprimé du PDF d'origine (livres convertis)
  progress: number
  createdAt: number
  updatedAt: number
  deleted?: boolean
}

interface Schema {
  books: { key: string; value: BookRecord }
  files: { key: string; value: Blob }
  covers: { key: string; value: Blob }
  annotations: { key: string; value: AnnotationRecord; indexes: { byBook: string } }
  kv: { key: string; value: unknown }
  /** Audio téléchargé, clé « livre/voix/chapitre » : conservé pour l'écoute hors ligne */
  audio: { key: string; value: { blob: Blob; units: AudioUnitTiming[]; savedAt: number } }
  /** PDF d'origine présent sur cet appareil (en attente d'envoi, ou gardé hors ligne) */
  originals: { key: string; value: Blob }
}

/** Minutage d'une phrase dans l'audio d'un chapitre (secondes). */
export interface AudioUnitTiming {
  c: string // position (CFI) de la phrase
  s: number
  e: number
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null

export const db = () =>
  (dbp ??= openDB<Schema>('liseuse', 3, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('books', { keyPath: 'id' })
        d.createObjectStore('files')
        d.createObjectStore('covers')
        const a = d.createObjectStore('annotations', { keyPath: 'id' })
        a.createIndex('byBook', 'bookId')
        d.createObjectStore('kv')
      }
      if (oldVersion < 2) d.createObjectStore('audio')
      if (oldVersion < 3) d.createObjectStore('originals')
    },
  }))

/** Signale un changement local : la synchronisation l'enverra au serveur quelques secondes plus tard. */
export const notifyChange = () => window.dispatchEvent(new Event('liseuse:changed'))

export const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)

export async function sha1Id(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-1', buf)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

export const Books = {
  async all(): Promise<BookRecord[]> {
    return (await (await db()).getAll('books')).filter((b) => !b.deleted)
  },
  async get(id: string) {
    return (await db()).get('books', id)
  },
  async put(b: BookRecord) {
    await (await db()).put('books', b)
    notifyChange()
  },
  async file(id: string) {
    return (await db()).get('files', id)
  },
  async cover(id: string) {
    return (await db()).get('covers', id)
  },
  /** Livres dont le fichier est sur cet appareil (les autres attendent la synchronisation). */
  async fileIds(): Promise<Set<string>> {
    return new Set((await (await db()).getAllKeys('files')).map(String))
  },
  /**
   * Position de lecture. `updatedAt` n'est volontairement pas modifié : il date les informations
   * générales (terminé, supprimé…). Sinon, une page tournée sur un appareil pas encore synchronisé
   * annulerait « Terminé » ou une suppression faits plus tôt sur un autre appareil.
   * La position a sa propre date (`positionAt`), envoyée et fusionnée à part.
   */
  async savePosition(id: string, cfi: string, progress: number) {
    const d = await db()
    const b = await d.get('books', id)
    if (!b) return
    const now = Date.now()
    await d.put('books', { ...b, cfi, progress, positionAt: now, lastReadAt: now })
    notifyChange()
  },
  async remove(id: string) {
    const d = await db()
    const b = await d.get('books', id)
    const tx = d.transaction(['books', 'files', 'covers', 'annotations', 'audio', 'originals'], 'readwrite')
    await tx.objectStore('originals').delete(id)
    for (const k of await tx.objectStore('audio').getAllKeys(IDBKeyRange.bound(`${id}/`, `${id}/\uffff`))) await tx.objectStore('audio').delete(k)
    if (b) await tx.objectStore('books').put({ ...b, deleted: true, updatedAt: Date.now() })
    await tx.objectStore('files').delete(id)
    await tx.objectStore('covers').delete(id)
    const idx = tx.objectStore('annotations').index('byBook')
    for (const a of await idx.getAll(id)) {
      await tx.objectStore('annotations').put({ ...a, deleted: true, updatedAt: Date.now() })
    }
    await tx.done
    notifyChange()
  },
}

export const Annotations = {
  async forBook(bookId: string): Promise<AnnotationRecord[]> {
    const list = await (await db()).getAllFromIndex('annotations', 'byBook', bookId)
    return list.filter((a) => !a.deleted)
  },
  async put(a: AnnotationRecord) {
    await (await db()).put('annotations', { ...a, updatedAt: Date.now() })
    notifyChange()
  },
  async remove(a: AnnotationRecord) {
    await (await db()).put('annotations', { ...a, deleted: true, updatedAt: Date.now() })
    notifyChange()
  },
}

export const KV = {
  async get<T>(key: string, fallback: T): Promise<T> {
    const v = await (await db()).get('kv', key)
    return (v as T) ?? fallback
  },
  async set(key: string, value: unknown) {
    await (await db()).put('kv', value, key)
  },
}
