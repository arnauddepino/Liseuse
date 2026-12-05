// Audio sur l'appareil : téléchargement complet pour l'écoute hors ligne, et nettoyage.

import { Books, KV, db } from '../db'
import { loadSettings } from '../reader/settings'
import { audioStatus, loadSection } from './narrator'

const flagKey = (bookId: string) => `audioOffline:${bookId}`
const range = (bookId: string) => IDBKeyRange.bound(`${bookId}/`, `${bookId}/￿`)

/** Voix dont tout l'audio doit rester sur l'appareil (null si l'option n'est pas activée). */
export const offlineVoice = (bookId: string) => KV.get<string | null>(flagKey(bookId), null)

/** Chapitres audio présents sur l'appareil pour ce livre, et place occupée. */
export async function localAudio(bookId: string, voice?: string) {
  const d = await db()
  let chapters = 0
  let bytes = 0
  let cursor = await d.transaction('audio').store.openCursor(range(bookId))
  while (cursor) {
    if (!voice || String(cursor.key).startsWith(`${bookId}/${voice}/`)) {
      chapters++
      bytes += cursor.value.blob.size
    }
    cursor = await cursor.continue()
  }
  return { chapters, bytes }
}

/** Supprime l'audio de ce livre sur l'appareil (le serveur, lui, le garde). */
export async function freeAudio(bookId: string) {
  const d = await db()
  const tx = d.transaction('audio', 'readwrite')
  for (const k of await tx.store.getAllKeys(range(bookId))) await tx.store.delete(k)
  await tx.done
  await KV.set(flagKey(bookId), null)
}

/**
 * Télécharge sur l'appareil tous les chapitres déjà générés, et retient qu'il faudra aussi
 * télécharger les suivants dès qu'ils seront prêts.
 */
export async function downloadAll(bookId: string, voice: string, onProgress?: (done: number, total: number) => void) {
  await KV.set(flagKey(bookId), voice)
  const st = (await audioStatus(bookId))[voice]
  if (!st) return { downloaded: 0, ready: 0, total: 0 }
  const d = await db()
  const ready = st.sections.map((s) => s.index)
  let done = 0
  for (const i of ready) {
    onProgress?.(done, ready.length)
    const key = `${bookId}/${voice}/${String(i).padStart(3, '0')}`
    const cached = await d.get('audio', key)
    if (!cached || cached.savedAt < st.jobCreatedAt) await loadSection(bookId, voice, i, st.jobCreatedAt, true)
    done++
  }
  onProgress?.(done, ready.length)
  return { downloaded: done, ready: ready.length, total: st.total }
}

export const formatSize = (bytes: number) =>
  bytes < 1e6 ? `${Math.round(bytes / 1e3)} Ko` : bytes < 1e9 ? `${Math.round(bytes / 1e6)} Mo` : `${(bytes / 1e9).toFixed(1).replace('.', ',')} Go`

// ------------------------------------------------------------------ entretien automatique

let running = false

/**
 * - Nettoyage : si l'option est choisie, l'audio des livres terminés est retiré de l'appareil.
 * - Hors ligne : pour les livres où le téléchargement complet a été demandé, on récupère les
 *   chapitres générés depuis.
 */
export async function maintainAudio() {
  if (running) return
  running = true
  try {
    const settings = await loadSettings()
    const books = await Books.all()
    const d = await db()
    for (const b of books) {
      if (settings.audioCleanup === 'finished' && b.finished) {
        if ((await d.count('audio', range(b.id))) > 0 || (await offlineVoice(b.id))) await freeAudio(b.id)
        continue
      }
      const voice = await offlineVoice(b.id)
      if (voice && navigator.onLine) await downloadAll(b.id, voice).catch(() => {})
    }
  } finally {
    running = false
  }
}

let debounce: number | undefined

/** À appeler une fois au démarrage de l'appli. */
export function startAudioMaintenance() {
  const later = (ms: number) => {
    window.clearTimeout(debounce)
    debounce = window.setTimeout(() => maintainAudio(), ms)
  }
  window.addEventListener('liseuse:changed', () => later(6000)) // livre marqué terminé, etc.
  window.addEventListener('liseuse:synced', () => later(3000)) // changements venus d'un autre appareil
  window.addEventListener('online', () => later(3000))
  window.setInterval(() => document.visibilityState === 'visible' && maintainAudio(), 10 * 60_000)
  later(5000)
}
