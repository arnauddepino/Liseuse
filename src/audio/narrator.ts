// Écoute des livres : échange avec le générateur audio du serveur, cache hors ligne et lecture.

import { Books, KV, db, type AudioUnitTiming } from '../db'
import { loadSettings } from '../reader/settings'
import { getConfig, syncNow, type SyncConfig } from '../sync'
import type { SectionUnits } from './extract'

/** Voix proposées (classées selon tes écoutes). */
export const VOICES: { id: string; name: string; group: 'top' | 'good' | 'other' }[] = [
  { id: 'helene', name: 'Hélène', group: 'top' },
  { id: 'lilou', name: 'Lilou', group: 'good' },
  { id: 'tiphaine', name: 'Tiphaine', group: 'good' },
  { id: 'maelys', name: 'Maëlys', group: 'good' },
  { id: 'ninon', name: 'Ninon', group: 'good' },
  { id: 'lucien', name: 'Lucien', group: 'other' },
  { id: 'noemie', name: 'Noémie', group: 'other' },
  { id: 'coralie', name: 'Coralie', group: 'other' },
  { id: 'orianne', name: 'Orianne', group: 'other' },
  { id: 'jules', name: 'Jules', group: 'other' },
]
export const voiceName = (id: string) => VOICES.find((v) => v.id === id)?.name ?? id

export interface VoiceStatus {
  state: 'queued' | 'running' | 'done' | 'error'
  total: number
  done: number
  sections: { index: number; duration: number }[]
  indexes: number[]
  jobCreatedAt: number
  /** remise en file après une erreur : prend rang à cette date */
  queuedAt?: number
  error?: string | null
}

export type AudioStatus = Record<string, VoiceStatus>

// ------------------------------------------------------------------ serveur

async function call(cfg: SyncConfig, path: string, init: RequestInit = {}) {
  const go = () =>
    fetch(`${cfg.url}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${cfg.secret}`, ...(init.headers ?? {}) },
    })
  let r = await go()
  // Livre importé à l'instant : le serveur ne le connaît qu'après la synchronisation (qui part
  // quelques secondes après l'import). On synchronise tout de suite, puis on réessaie.
  if (r.status === 403 && /^\/api\/audio\//.test(path)) {
    await syncNow()
    r = await go()
  }
  if (r.status === 401) throw new Error('Clé secrète incorrecte')
  if (!r.ok) throw new Error(`Erreur du serveur (${r.status})`)
  return r
}

async function requireConfig() {
  const cfg = await getConfig()
  if (!cfg) throw new Error("Connecte d'abord cet appareil à ton serveur (bouton Synchro de la bibliothèque).")
  return cfg
}

export async function audioStatus(bookId: string): Promise<AudioStatus> {
  const cfg = await requireConfig()
  const r = await call(cfg, `/api/audio/${bookId}`)
  return ((await r.json()) as { voices: AudioStatus }).voices
}

/** Demande l'audio d'un livre ; `regenerate` (administrateur) efface l'existant et refait tout. */
export async function requestAudio(bookId: string, voice: string, start: number, sections: SectionUnits[], regenerate = false) {
  const cfg = await requireConfig()
  await call(cfg, `/api/audio/${bookId}/${voice}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ start, sections, ...(regenerate ? { regenerate: true } : {}) }),
  })
}

export async function setPriority(bookId: string, voice: string, start: number) {
  const cfg = await getConfig()
  if (!cfg) return
  await call(cfg, `/api/audio/${bookId}/${voice}/priority`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ start }),
  }).catch(() => {})
}

/** Voix à reprendre à la prochaine ouverture du livre. */
export const setPreferredVoice = (bookId: string, voice: string) => KV.set(`audioVoice:${bookId}`, voice)
export const preferredVoice = (bookId: string) => KV.get<string | null>(`audioVoice:${bookId}`, null)

const pad = (n: number) => String(n).padStart(3, '0')

// ------------------------------------------------------------------ extraits de voix
// Deux phrases par voix, générées une fois par le serveur et gardées sur l'appareil :
// on écoute une voix avant de lancer la génération d'un livre entier.

const previewKey = (voice: string) => `preview/${voice}`

/** Voix dont un extrait existe sur le serveur, avec sa date de génération. */
export async function previewList(): Promise<Record<string, number>> {
  const cfg = await requireConfig()
  return ((await (await call(cfg, '/api/previews')).json()) as { voices: Record<string, number> }).voices
}

/** Extrait d'une voix : depuis l'appareil si la copie est à jour, sinon depuis le serveur. */
export async function loadPreview(voice: string, generatedAt?: number): Promise<Blob | null> {
  const d = await db()
  const cached = await d.get('audio', previewKey(voice))
  if (cached && (!generatedAt || cached.savedAt >= generatedAt)) return cached.blob
  if (!generatedAt) return null
  const cfg = await requireConfig()
  const blob = new Blob([await (await call(cfg, `/api/previews/${voice}.m4a`)).blob()], { type: 'audio/mp4' })
  // date du serveur (et non de l'appareil) : pas de nouveau téléchargement si les horloges diffèrent
  await d.put('audio', { blob, units: [], savedAt: generatedAt }, previewKey(voice))
  return blob
}

/** Met sur l'appareil les extraits manquants ou périmés (écoute immédiate, même hors connexion). */
export async function preloadPreviews(onReady?: (voices: string[]) => void) {
  const d = await db()
  const local = async () =>
    (await d.getAllKeys('audio', IDBKeyRange.bound('preview/', 'preview/\uffff'))).map((k) => String(k).slice(8))
  onReady?.(await local())
  const list = await previewList()
  // la voix recommandée d'abord, puis l'ordre de la liste
  for (const v of VOICES.map((x) => x.id).filter((id) => id in list)) {
    await loadPreview(v, list[v]).catch(() => {})
    onReady?.(await local())
  }
  return list
}

/**
 * Faut-il garder l'audio de ce livre sur l'appareil ? Non pour un livre terminé quand le réglage
 * « Supprimer quand le livre est terminé » est choisi : il s'écoute alors en streaming depuis le
 * serveur, qui garde toujours tout l'audio généré.
 */
export async function keepOnDevice(bookId: string) {
  const [settings, book] = await Promise.all([loadSettings(), Books.get(bookId)])
  return !(settings.audioCleanup === 'finished' && book?.finished)
}

/** Chapitres écoutés en streaming : gardés en mémoire seulement (chapitre en cours et suivant). */
const streamed = new Map<string, AudioRecord>()
const STREAM_KEEP = 3

type AudioRecord = { blob: Blob; units: AudioUnitTiming[]; savedAt: number }

/** Audio d'un chapitre : depuis l'appareil s'il y est, sinon depuis le serveur (enregistré sur l'appareil ou non selon le réglage). */
export async function loadSection(bookId: string, voice: string, index: number, generatedAt?: number, store?: boolean) {
  const key = `${bookId}/${voice}/${pad(index)}`
  const fresh = (r?: AudioRecord) => !!r && (!generatedAt || r.savedAt >= generatedAt)
  const d = await db()
  const cached = await d.get('audio', key)
  if (fresh(cached)) return cached!
  const mem = streamed.get(key)
  if (fresh(mem)) return mem!
  const cfg = await requireConfig()
  const [audio, timing] = await Promise.all([
    call(cfg, `/api/audio/${bookId}/${voice}/${pad(index)}.m4a`).then((r) => r.blob()),
    call(cfg, `/api/audio/${bookId}/${voice}/${pad(index)}.json`).then((r) => r.json() as Promise<{ units: AudioUnitTiming[] }>),
  ])
  const rec: AudioRecord = { blob: new Blob([audio], { type: 'audio/mp4' }), units: timing.units, savedAt: Date.now() }
  if (store ?? (await keepOnDevice(bookId))) await d.put('audio', rec, key)
  else {
    streamed.delete(key)
    streamed.set(key, rec)
    while (streamed.size > STREAM_KEEP) streamed.delete(streamed.keys().next().value!)
  }
  return rec
}

// ------------------------------------------------------------------ lecture

export interface NarratorState {
  playing: boolean
  waiting: string | null // message quand le chapitre suivant n'est pas encore prêt
  section: number | null
  unit: AudioUnitTiming | null
  rate: number
}

/**
 * Lit l'audio chapitre par chapitre et signale la phrase en cours (pour la surligner et tourner
 * les pages). Les chapitres s'enchaînent seuls ; si le suivant n'est pas encore généré, la
 * lecture attend qu'il soit prêt.
 */
export class Narrator extends EventTarget {
  readonly audio = new Audio()
  private units: AudioUnitTiming[] = []
  private unitIdx = -1
  private url: string | null = null
  private waitTimer: number | undefined
  /** Arrêté (bouton ✕, livre quitté) : plus aucun son ni changement d'état, même si un chargement finit après. */
  private destroyed = false
  state: NarratorState = { playing: false, waiting: null, section: null, unit: null, rate: 1 }

  constructor(
    readonly bookId: string,
    readonly voice: string,
    private status: VoiceStatus,
    private jobAt = 0,
  ) {
    super()
    const a = this.audio as HTMLAudioElement & { preservesPitch?: boolean }
    a.preservesPitch = true
    a.preload = 'auto'
    a.addEventListener('timeupdate', () => this.tick())
    a.addEventListener('play', () => this.set({ playing: true }))
    a.addEventListener('pause', () => this.set({ playing: false }))
    a.addEventListener('ended', () => this.nextSection())
  }

  private set(p: Partial<NarratorState>) {
    if (this.destroyed) return
    this.state = { ...this.state, ...p }
    this.dispatchEvent(new Event('change'))
  }

  updateStatus(s: VoiceStatus) {
    this.status = s
  }

  isReady = (index: number) => this.status.sections.some((s) => s.index === index)

  /** Premier chapitre lisible à partir de `index` (ou null si le livre n'en a plus). */
  private nextIndex(after: number) {
    return this.status.indexes.find((i) => i > after) ?? null
  }

  /** Démarre la lecture dans le chapitre `index`, à la phrase contenant (ou suivant) `cfi`. */
  async playFrom(index: number, startCfi?: string, compare?: (a: string, b: string) => number) {
    window.clearTimeout(this.waitTimer)
    if (this.destroyed) return
    if (!this.status.indexes.includes(index)) {
      const n = this.nextIndex(index)
      if (n === null) return this.set({ waiting: 'Rien à lire après ce passage.' })
      index = n
      startCfi = undefined
    }
    if (!this.isReady(index)) {
      setPriority(this.bookId, this.voice, index)
      this.set({ waiting: 'Ce chapitre est en cours de génération…', section: index })
      this.waitTimer = window.setTimeout(() => this.playFrom(index, startCfi, compare), 8000)
      return
    }
    this.set({ waiting: null })
    let rec
    try {
      rec = await loadSection(this.bookId, this.voice, index, this.jobAt)
    } catch {
      this.set({ playing: false, section: index, waiting: navigator.onLine ? 'Serveur injoignable : chapitre impossible à charger.' : 'Chapitre absent de cet appareil (hors connexion).' })
      return
    }
    // arrêté pendant le chargement du chapitre : on ne démarre pas
    if (this.destroyed) return
    this.units = rec.units
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = URL.createObjectURL(rec.blob)
    this.audio.src = this.url
    let k = 0
    if (startCfi && compare) {
      // dernière phrase qui commence avant la position demandée
      for (let i = 0; i < this.units.length; i++) if (compare(this.units[i].c, startCfi) <= 0) k = i
    }
    this.unitIdx = -1
    this.set({ section: index })
    await new Promise<void>((ok) => {
      if (this.audio.readyState >= 1) ok()
      else this.audio.addEventListener('loadedmetadata', () => ok(), { once: true })
    })
    if (this.destroyed) return
    this.audio.currentTime = this.units[k]?.s ?? 0
    this.audio.playbackRate = this.state.rate
    await this.audio.play().catch(() => this.set({ playing: false }))
    this.prefetch(index)
  }

  private prefetch(index: number) {
    const n = this.nextIndex(index)
    if (n !== null && this.isReady(n)) loadSection(this.bookId, this.voice, n, this.jobAt).catch(() => {})
  }

  private tick() {
    const t = this.audio.currentTime
    let i = this.unitIdx
    if (i < 0 || !this.units[i] || t < this.units[i].s || (this.units[i + 1] && t >= this.units[i + 1].s)) {
      i = 0
      while (i + 1 < this.units.length && this.units[i + 1].s <= t) i++
    }
    if (i !== this.unitIdx && this.units[i]) {
      this.unitIdx = i
      this.set({ unit: this.units[i] })
    }
  }

  private async nextSection() {
    const cur = this.state.section
    if (cur === null) return
    const n = this.nextIndex(cur)
    if (n === null) {
      this.set({ playing: false, waiting: 'Fin du livre.' })
      return
    }
    await this.playFrom(n)
  }

  toggle() {
    if (this.state.waiting) return
    if (this.audio.paused) this.audio.play().catch(() => {})
    else this.audio.pause()
  }
  pause() {
    this.audio.pause()
  }

  /** Phrase précédente ou suivante. */
  step(dir: 1 | -1) {
    const i = this.unitIdx + dir
    if (i >= 0 && i < this.units.length) this.audio.currentTime = this.units[i].s + 0.01
    else if (dir > 0) this.nextSection()
    else this.audio.currentTime = 0
  }

  seekBy(seconds: number) {
    this.audio.currentTime = Math.max(0, this.audio.currentTime + seconds)
  }

  setRate(rate: number) {
    this.audio.playbackRate = rate
    this.set({ rate })
  }

  destroy() {
    this.destroyed = true
    window.clearTimeout(this.waitTimer)
    this.audio.pause()
    this.audio.removeAttribute('src')
    this.audio.load()
    if (this.url) URL.revokeObjectURL(this.url)
  }
}
