import { Icon } from '../ui/Icon'
import { useEffect, useRef, useState } from 'preact/hooks'
import { KV, type AudioUnitTiming } from '../db'
import { extractBook } from './extract'
import { getMe } from '../sync'
import { downloadAll, formatSize, freeAudio, localAudio, offlineVoice } from './offline'
import {
  Narrator,
  VOICES,
  audioStatus,
  loadPreview,
  preferredVoice,
  preloadPreviews,
  requestAudio,
  voiceName,
  type AudioStatus,
  type NarratorState,
} from './narrator'

const RATES = [0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2]

interface Props {
  bookId: string
  book: any // livre foliate (pour découper le texte en phrases)
  title: string
  author: string
  cover: string | null
  open: boolean // fenêtre « Écouter » affichée
  onCloseSheet: () => void
  /** Où démarrer : chapitre et position courants. */
  getStart: () => { index: number; cfi?: string }
  compare: (a: string, b: string) => number
  /** Phrase en cours (ou null à l'arrêt) : à surligner, avec les pages qui suivent. */
  onUnit: (unit: AudioUnitTiming | null, section: number | null) => void
}

export function Listen(p: Props) {
  const [status, setStatus] = useState<AudioStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState('helene')
  const [prep, setPrep] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  // régénération : réservée à l'administrateur, en deux temps (l'audio de toute la famille est refait)
  const [admin, setAdmin] = useState(false)
  const [confirmRegen, setConfirmRegen] = useState(false)
  const narr = useRef<Narrator | null>(null)
  const statusRef = useRef<AudioStatus | null>(null)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const [ns, setNs] = useState<NarratorState | null>(null)
  // audio sur l'appareil
  const [local, setLocal] = useState<{ chapters: number; bytes: number } | null>(null)
  const [offline, setOffline] = useState<string | null>(null)
  const [dl, setDl] = useState<string | null>(null)
  // extraits de voix : disponibles sur l'appareil, et celui en cours d'écoute
  const [previews, setPreviews] = useState<string[]>([])
  const [previewDates, setPreviewDates] = useState<Record<string, number>>({})
  const [previewing, setPreviewing] = useState<string | null>(null)
  const [previewMsg, setPreviewMsg] = useState<string | null>(null)
  const previewAudio = useRef<HTMLAudioElement | null>(null)
  const stopPreview = () => {
    const a = previewAudio.current
    if (a) {
      a.pause()
      if (a.src) URL.revokeObjectURL(a.src)
      previewAudio.current = null
    }
    setPreviewing(null)
  }
  async function playPreview(v: string) {
    const wasPlaying = previewing === v
    stopPreview()
    if (wasPlaying) return // second appui : arrêt
    setPreviewMsg(null)
    try {
      const blob = await loadPreview(v, previewDates[v])
      if (!blob) {
        setPreviewMsg(`Extrait de ${voiceName(v)} pas encore disponible.`)
        return
      }
      const a = new Audio(URL.createObjectURL(blob))
      previewAudio.current = a
      a.addEventListener('ended', () => previewAudio.current === a && stopPreview())
      setPreviewing(v)
      await a.play()
    } catch {
      stopPreview()
      setPreviewMsg("Impossible de lire l'extrait (serveur injoignable ?).")
    }
  }
  // fenêtre ouverte avant la génération : extraits mis sur l'appareil pour une écoute immédiate
  useEffect(() => {
    if (!p.open) {
      stopPreview()
      return
    }
    let alive = true
    preloadPreviews((v) => alive && setPreviews(v))
      .then((list) => alive && setPreviewDates(list))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [p.open])
  useEffect(() => () => stopPreview(), [])

  const refreshLocal = async () => {
    setLocal(await localAudio(p.bookId))
    setOffline(await offlineVoice(p.bookId))
  }

  const refresh = async () => {
    const apply = (s: AudioStatus) => {
      setStatus(s)
      statusRef.current = s
      if (narr.current && s[narr.current.voice]) narr.current.updateStatus(s[narr.current.voice])
      return s
    }
    try {
      const s = apply(await audioStatus(p.bookId))
      setError(null)
      KV.set(`audioStatus:${p.bookId}`, s) // pour l'écoute hors connexion
      return s
    } catch (e) {
      // hors connexion : on lit ce qui est déjà sur l'appareil
      const cached = await KV.get<AudioStatus | null>(`audioStatus:${p.bookId}`, null)
      if (cached && Object.keys(cached).length) {
        setError('Hors connexion : seuls les chapitres déjà sur cet appareil peuvent être écoutés.')
        return apply(cached)
      }
      setError((e as Error).message === 'Failed to fetch' ? 'Serveur injoignable.' : (e as Error).message)
      return null
    }
  }

  // voix déjà choisie pour ce livre, puis état de la génération
  useEffect(() => {
    preferredVoice(p.bookId).then((v) => v && setVoice(v))
  }, [p.bookId])

  useEffect(() => {
    if (p.open) refreshLocal()
    if (p.open) getMe().then((m) => setAdmin(!!m?.admin))
    if (!p.open) setConfirmRegen(false)
  }, [p.open])

  useEffect(() => {
    if (!p.open && !narr.current) return
    refresh().then((s) => {
      if (!s) return
      // si l'audio existe déjà dans une autre voix (demandé depuis un autre appareil), on la reprend
      if (!s[voice]) {
        const existing = Object.keys(s)[0]
        if (existing) setVoice(existing)
      }
    })
    // tant que la génération avance, on suit sa progression
    const busy = () => {
      const st = statusRef.current?.[voiceRef.current]
      return !!st && (st.state === 'queued' || st.state === 'running')
    }
    const t = window.setInterval(() => busy() && refresh(), 15000)
    return () => window.clearInterval(t)
  }, [p.open, p.bookId, voice, !!ns])

  // arrêt propre en quittant le livre
  useEffect(
    () => () => {
      narr.current?.destroy()
      narr.current = null
      p.onUnit(null, null)
    },
    [],
  )

  const vs = status?.[voice]

  async function download() {
    setError(null)
    try {
      const r = await downloadAll(p.bookId, voice, (d, t) => setDl(`Téléchargement… ${d}/${t} chapitres`))
      setDl(
        r.ready < r.total
          ? `${r.ready} chapitres sur l'appareil. Les ${r.total - r.ready} autres se téléchargeront dès qu'ils seront prêts, pendant que Lirr est ouverte.`
          : 'Tout le livre est sur cet appareil : écoute possible sans connexion.',
      )
    } catch (e) {
      setDl(null)
      setError((e as Error).message === 'Failed to fetch' ? 'Serveur injoignable.' : (e as Error).message)
    }
    refreshLocal()
  }

  async function free() {
    await freeAudio(p.bookId)
    setDl('Audio retiré de cet appareil. Il reste sur ton serveur.')
    refreshLocal()
  }

  async function generate(regenerate = false) {
    stopPreview()
    setConfirmRegen(false)
    // l'audio de cette voix va être effacé : on arrête l'écoute en cours
    if (regenerate && narr.current?.voice === voice) stop()
    setError(null)
    try {
      setPrep('Préparation du texte…')
      const sections = await extractBook(p.book, (d, t) => setPrep(`Préparation du texte… ${Math.round((d / t) * 100)} %`))
      if (!sections.length) throw new Error('Aucun texte à lire dans ce livre.')
      setPrep('Envoi au serveur…')
      await requestAudio(p.bookId, voice, p.getStart().index, sections, regenerate)
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPrep(null)
    }
  }

  async function listen() {
    if (!vs) return
    narr.current?.destroy()
    const n = new Narrator(p.bookId, voice, vs, vs.jobCreatedAt)
    narr.current = n
    n.addEventListener('change', () => {
      if (narr.current !== n) return // ancien lecteur remplacé ou arrêté
      setNs({ ...n.state })
      p.onUnit(n.state.unit, n.state.section)
    })
    setupMediaSession(n)
    p.onCloseSheet()
    const { index, cfi } = p.getStart()
    await n.playFrom(index, cfi, p.compare)
  }

  function stop() {
    narr.current?.destroy()
    narr.current = null
    setNs(null)
    p.onUnit(null, null)
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null
  }

  function setupMediaSession(n: Narrator) {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    ms.metadata = new MediaMetadata({
      title: p.title,
      artist: p.author,
      album: 'Lirr',
      artwork: p.cover ? [{ src: p.cover, sizes: '512x512' }] : [],
    })
    ms.setActionHandler('play', () => n.toggle())
    ms.setActionHandler('pause', () => n.pause())
    ms.setActionHandler('previoustrack', () => n.step(-1))
    ms.setActionHandler('nexttrack', () => n.step(1))
    ms.setActionHandler('seekbackward', () => n.seekBy(-10))
    ms.setActionHandler('seekforward', () => n.seekBy(10))
  }

  const voices = VOICES.filter((v) => showAll || v.group !== 'other' || v.id === voice)
  const pct = vs ? Math.round((vs.done / Math.max(1, vs.total)) * 100) : 0
  const startReady = vs ? vs.sections.length > 0 : false

  return (
    <>
      {p.open && (
        <div class="modal-back" onClick={p.onCloseSheet}>
          <div class="modal listen-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Écouter</h3>
            {error && <p class="small warn-text">{error}</p>}

            {!vs && (
              <>
                <p class="muted small">
                  Ton serveur génère l'audio chapitre par chapitre, en commençant par celui que tu lis. Tu pourras écouter dès que
                  le premier est prêt, en général quelques minutes. Touche une voix pour entendre un extrait.
                </p>
                <div class="voice-list">
                  {voices.map((v) => {
                    const has = previews.includes(v.id) || v.id in previewDates
                    return (
                      <button
                        key={v.id}
                        class={`voice ${voice === v.id ? 'on' : ''}`}
                        aria-pressed={voice === v.id}
                        title={has ? `Choisir ${v.name} et écouter un extrait` : `Choisir ${v.name}`}
                        onClick={() => {
                          setVoice(v.id)
                          if (has) playPreview(v.id)
                        }}
                      >
                        {has && <span class="voice-play" aria-hidden="true"><Icon name={previewing === v.id ? 'stop' : 'play'} /></span>}
                        {v.name}
                        {v.group === 'top' && <small> recommandée</small>}
                      </button>
                    )
                  })}
                  {!showAll && (
                    <button class="voice more" onClick={() => setShowAll(true)}>
                      Autres voix…
                    </button>
                  )}
                </div>
                {previewMsg && <p class="small warn-text">{previewMsg}</p>}
                {status && !previews.length && !Object.keys(previewDates).length && (
                  <p class="small muted">Extraits des voix en préparation sur ton serveur.</p>
                )}
                <div class="modal-actions">
                  <button class="btn-primary" disabled={!!prep || !status} onClick={() => generate()}>
                    {prep ?? `Générer l'audio avec ${voiceName(voice)}`}
                  </button>
                  <button onClick={p.onCloseSheet}>Fermer</button>
                </div>
              </>
            )}

            {vs && (
              <>
                <p class="small">
                  Voix : <b>{voiceName(voice)}</b>
                  {Object.keys(status ?? {}).length > 1 && (
                    <select value={voice} onChange={(e) => setVoice((e.target as HTMLSelectElement).value)}>
                      {Object.keys(status ?? {}).map((v) => (
                        <option value={v}>{voiceName(v)}</option>
                      ))}
                    </select>
                  )}
                </p>
                {vs.state === 'error' ? (
                  <p class="small warn-text">La génération a échoué : {vs.error}</p>
                ) : vs.state === 'done' ? (
                  <p class="small">Tout le livre est prêt ({vs.total} chapitres).</p>
                ) : (
                  <div class="gen-progress">
                    <div class="bar">
                      <div style={{ width: `${pct}%` }} />
                    </div>
                    <span class="small">
                      {vs.state === 'queued' ? 'En attente du générateur…' : `${vs.done} chapitre(s) prêt(s) sur ${vs.total}`}
                    </span>
                  </div>
                )}
                <div class="offline-box">
                  <span class="small">
                    Sur cet appareil : {local ? `${local.chapters} chapitre(s), ${formatSize(local.bytes)}` : '…'}
                    {offline === voice && ' · écoute hors ligne activée'}
                  </span>
                  {dl && <span class="small muted">{dl}</span>}
                  <div class="row-buttons">
                    {offline !== voice || (local && vs && local.chapters < vs.done) ? (
                      <button disabled={!startReady || !!dl?.startsWith('Téléchargement')} onClick={download}>
                        ⤓ Télécharger tout le livre
                      </button>
                    ) : null}
                    {(local?.chapters ?? 0) > 0 || offline ? <button onClick={free}>Libérer l'espace</button> : null}
                  </div>
                </div>
                <div class="modal-actions">
                  <button class="btn-primary" disabled={!startReady} onClick={listen}>
                    {startReady ? (
                      <>
                        <Icon name="play" /> Écouter depuis ici
                      </>
                    ) : (
                      'Premier chapitre en préparation…'
                    )}
                  </button>
                  {vs.state === 'error' && <button onClick={() => generate()}>Relancer la génération</button>}
                  <button onClick={p.onCloseSheet}>Fermer</button>
                </div>
                {admin && (
                  <div class="regen-box">
                    {!confirmRegen ? (
                      <button class="danger" disabled={!!prep} onClick={() => setConfirmRegen(true)}>
                        Régénérer l'audio…
                      </button>
                    ) : (
                      <>
                        <p class="small">
                          L'audio de ce livre avec {voiceName(voice)} sera <b>effacé pour toute la famille</b>, puis refait avec
                          les dernières améliorations de la voix. Comme une première génération, l'écoute reprend dès que le
                          chapitre en cours est prêt.
                        </p>
                        <div class="row-buttons">
                          <button class="danger" disabled={!!prep} onClick={() => generate(true)}>
                            {prep ?? 'Confirmer : effacer et régénérer'}
                          </button>
                          <button onClick={() => setConfirmRegen(false)}>Annuler</button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {ns && (
        <div class="listen-bar">
          <button class="icon" title="Phrase précédente" onClick={() => narr.current?.step(-1)}>
            <Icon name="skip-back" />
          </button>
          <button class="icon play" title={ns.playing ? 'Pause' : 'Lecture'} onClick={() => narr.current?.toggle()}>
            <Icon name={ns.playing ? 'pause' : 'play'} />
          </button>
          <button class="icon" title="Phrase suivante" onClick={() => narr.current?.step(1)}>
            <Icon name="skip-forward" />
          </button>
          <button
            class="rate"
            title="Vitesse"
            onClick={() => {
              const i = RATES.indexOf(ns.rate)
              narr.current?.setRate(RATES[(i + 1) % RATES.length])
            }}
          >
            ×{String(ns.rate).replace('.', ',')}
          </button>
          {ns.waiting && <span class="small listen-wait">{ns.waiting}</span>}
          <button class="icon" title="Arrêter l'écoute" onClick={stop}>
            <Icon name="stop" />
          </button>
        </div>
      )}
    </>
  )
}
