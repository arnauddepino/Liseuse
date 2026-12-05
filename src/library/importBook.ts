import { makeBook } from '../foliate/view.js'
import { Books, db, notifyChange, sha1Id, type BookRecord } from '../db'

const textOf = (x: unknown): string => {
  if (!x) return ''
  if (typeof x === 'string') return x
  if (Array.isArray(x)) return x.map(textOf).filter(Boolean).join(', ')
  if (typeof x === 'object') {
    const o = x as Record<string, unknown>
    if ('name' in o) return textOf(o.name)
    const first = Object.values(o)[0]
    return textOf(first)
  }
  return String(x)
}

export const bookTitle = (book: any, fallback = 'Sans titre') => textOf(book?.metadata?.title) || fallback
export const bookAuthor = (book: any) => textOf(book?.metadata?.author)

async function coverOf(file: File): Promise<Blob | null> {
  try {
    return (await (await makeBook(file)).getCover?.()) ?? null
  } catch {
    return null
  }
}

const SUPPORTED = /\.(epub|mobi|azw3?|fb2|fbz|fb2\.zip|cbz|kf8)$/i

/**
 * Ajoute un fichier à la bibliothèque. Renvoie l'identifiant du livre.
 * `shared` : visible par la famille sur le serveur (oui par défaut ; sans effet si le livre y est déjà).
 */
export async function importBook(file: File, shared = true): Promise<string> {
  if (!SUPPORTED.test(file.name) && file.type !== 'application/epub+zip') {
    throw new Error(`Format non pris en charge : ${file.name}`)
  }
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
