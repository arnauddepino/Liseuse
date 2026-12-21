import { Icon } from '../ui/Icon'
import { Dock, Slider, SubHeader } from '../ui/controls'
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
  setPreferredVoice,
  voiceName,
  type AudioStatus,
  type NarratorState,
} from './narrator'
import { existingLabel, generationQueue, isBusy } from './queue'

/** Arrêt automatique : minutes, ou à la fin du chapitre en cours. */
const TIMERS: { id: string; label: string; min?: number }[] = [
  { id: 'off', label: 'Non' },
  { id: '15', label: '15 min', min: 15 },
  { id: '30', label: '30 min', min: 30 },
  { id: '45', label: '45 min', min: 45 },
  { id: 'chapter', label: 'Fin du chapitre' },
]

const fmtTime = (sec: number) => {
  if (!isFinite(sec) || sec < 0) return '--:--'
  const m = Math.floor(sec / 60)
  return `${String(m).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
}
const fmtRate = (r: number) => {
  const t = String(Math.round(r * 100) / 100).replace('.', ',')
  return (t.includes(',') ? t : `${t},0`) + '×'
}

/** Plus haute que le bouton qu'elle remplace : la confirmation est amenée entière à l'écran. */
const showBox = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

interface Props {
  bookId: string
  book: any // livre foliate (pour découper le texte en phrases)
  title: string
  author: string
  cover: string | null
  open: boolean // panneau « Écouter » affiché
  onCloseSheet: () => void
  /** ouvre le panneau « Écouter » (appui sur le mini-lecteur) */
  onOpenSheet: () => void
  /** menu du lecteur affiché : le mini-lecteur s'efface pour ne pas couvrir la barre d'outils */
  menuShown: boolean
  /** Où démarrer : chapitre et position courants. */
  getStart: () => { index: number; cfi?: string }
  compare: (a: string, b: string) => number
  /** Phrase en cours (ou null à l'arrêt) : à surligner ; avec `follow`, les pages suivent. */
  onUnit: (unit: AudioUnitTiming | null, section: number | null, follow: boolean) => void
}

export function Listen(p: Props) {
  const [status, setStatus] = useState<AudioStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voice, setVoice] = useState('helene')
  const [prep, setPrep] = useState<string | null>(null)
  // autre voix déjà générée ou en cours : on confirme avant d'en ajouter une
  const [confirmAdd, setConfirmAdd] = useState(false)
  // voix choisie à la main depuis l'ouverture du panneau : plus de choix automatique ensuite
  const picked = useRef(false)
  const pickVoice = (v: string) => {
    picked.current = true
    setConfirmAdd(false)
    setVoice(v)
  }
  // voix du panneau principal, retrouvée si on quitte la liste sur une voix sans audio
  const mainVoice = useRef('helene')
  const [showAll, setShowAll] = useState(false)
  // régénération : réservée à l'administrateur, en deux temps (l'audio de toute la famille est refait)
  const [admin, setAdmin] = useState(false)
  const [confirmRegen, setConfirmRegen] = useState(false)
  const narr = useRef<Narrator | null>(null)
  const statusRef = useRef<AudioStatus | null>(null)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const [ns, setNs] = useState<NarratorState | null>(null)
  // panneau : vue principale ou choix de la voix
  const [sub, setSub] = useState<'voix' | null>(null)
  // vitesse et suivi du texte gardés d'une écoute à l'autre
  const [rate, setRateState] = useState(1)
  const rateRef = useRef(1)
  const [follow, setFollowState] = useState(true)
  const followRef = useRef(true)
  useEffect(() => {
    KV.get<number>('audioRate', 1).then((r) => {
      rateRef.current = r
      setRateState(r)
    })
    KV.get<boolean>('audioFollow', true).then((f) => {
      followRef.current = f
      setFollowState(f)
    })
  }, [])
  const setRate = (r: number) => {
    rateRef.current = r
    setRateState(r)
    narr.current?.setRate(r)
    KV.set('audioRate', r)
  }
  const setFollow = (f: boolean) => {
    followRef.current = f
    setFollowState(f)
    KV.set('audioFollow', f)
    const st = narr.current?.state
    if (st) p.onUnit(st.unit, st.section, f)
  }
  // arrêt automatique (« Non » par défaut, à chaque écoute)
  const [timer, setTimer] = useState('off')
  const timerHandle = useRef<number>()
  const timerSection = useRef<number | null>(null)
  const clearTimer = () => {
    window.clearTimeout(timerHandle.current)
    timerSection.current = null
  }
  const chooseTimer = (id: string) => {
    clearTimer()
    setTimer(id)
    const t = TIMERS.find((x) => x.id === id)
    if (t?.min) {
      timerHandle.current = window.setTimeout(() => {
        narr.current?.pause()
        setTimer('off')
      }, t.min * 60_000)
    } else if (id === 'chapter') timerSection.current = narr.current?.state.section ?? null
  }
  useEffect(() => () => window.clearTimeout(timerHandle.current), [])
  // temps écoulé et durée du chapitre en cours
  const [time, setTime] = useState<{ t: number; d: number }>({ t: 0, d: 0 })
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

  useEffect(() => {
    if (p.open) refreshLocal()
    if (p.open) getMe().then((m) => setAdmin(!!m?.admin))
    if (!p.open) {
      setConfirmRegen(false)
      setConfirmAdd(false)
      setSub(null)
    }
  }, [p.open])

  // À l'ouverture seulement : la voix en cours d'écoute, sinon celle déjà choisie pour ce livre,
  // sinon une voix dont l'audio existe (demandé depuis un autre appareil). Ne pas le refaire quand
  // on touche une autre voix : elle serait aussitôt remplacée par celle en génération.
  useEffect(() => {
    if (!p.open) return
    picked.current = false
    let alive = true
    Promise.all([preferredVoice(p.bookId), refresh()]).then(([pref, s]) => {
      if (!alive || picked.current) return
      const wanted = narr.current?.voice ?? pref ?? voiceRef.current
      const existing = s ? (Object.keys(s).find((v) => s[v].sections.length) ?? generationQueue(s)[0] ?? Object.keys(s)[0]) : undefined
      setVoice(s && !s[wanted] && existing ? existing : wanted)
    })
    return () => {
      alive = false
    }
  }, [p.open, p.bookId])

  // tant qu'une voix est en génération ou en attente, on suit la progression
  useEffect(() => {
    if (!p.open && !narr.current) return
    const t = window.setInterval(() => Object.values(statusRef.current ?? {}).some(isBusy) && refresh(), 15000)
    return () => window.clearInterval(t)
  }, [p.open, p.bookId, !!ns])

  // arrêt propre en quittant le livre
  useEffect(
    () => () => {
      narr.current?.destroy()
      narr.current = null
      p.onUnit(null, null, false)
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
    setConfirmAdd(false)
    // l'audio de cette voix va être effacé : on arrête l'écoute en cours
    if (regenerate && narr.current?.voice === voice) stop()
    setError(null)
    try {
      setPrep('Préparation du texte…')
      const sections = await extractBook(p.book, (d, t) => setPrep(`Préparation du texte… ${Math.round((d / t) * 100)} %`))
      if (!sections.length) throw new Error('Aucun texte à lire dans ce livre.')
      setPrep('Envoi au serveur…')
      await requestAudio(p.bookId, voice, p.getStart().index, sections, regenerate)
      // première voix du livre : c'est la sienne. Une voix ajoutée ne le devient qu'à l'écoute.
      if (!others.length) await setPreferredVoice(p.bookId, voice)
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPrep(null)
    }
  }

  async function listen() {
    if (!vs) return
    setPreferredVoice(p.bookId, voice)
    narr.current?.destroy()
    const n = new Narrator(p.bookId, voice, vs, vs.jobCreatedAt)
    narr.current = n
    n.setRate(rateRef.current)
    n.addEventListener('change', () => {
      if (narr.current !== n) return // ancien lecteur remplacé ou arrêté
      // arrêt à la fin du chapitre : on met en pause dès que le suivant commence
      const ts = timerSection.current
      if (ts !== null && n.state.section !== null && n.state.section !== ts && n.state.playing) {
        timerSection.current = null
        setTimer('off')
        n.pause()
      }
      setNs({ ...n.state })
      p.onUnit(n.state.unit, n.state.section, followRef.current)
    })
    const onTime = () => narr.current === n && setTime({ t: n.audio.currentTime, d: n.audio.duration })
    n.audio.addEventListener('timeupdate', onTime)
    n.audio.addEventListener('loadedmetadata', onTime)
    setupMediaSession(n)
    setSub(null)
    const { index, cfi } = p.getStart()
    await n.playFrom(index, cfi, p.compare)
  }

  function stop() {
    narr.current?.destroy()
    narr.current = null
    setNs(null)
    clearTimer()
    setTimer('off')
    p.onUnit(null, null, false)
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
  const queue = generationQueue(status ?? {})
  const others = Object.keys(status ?? {}).filter((v) => v !== voice && status![v].state !== 'error')
  const startReady = vs ? vs.sections.length > 0 : false
  const playingVoice = narr.current?.voice ?? null
  const initial = (id: string) => voiceName(id).slice(0, 1)

  // liste des voix, avec un extrait à écouter pour chacune
  const voiceRows = (
    <div class="voice-rows">
      {voices.map((v) => {
        const has = previews.includes(v.id) || v.id in previewDates
        const st = status?.[v.id]
        const rank = queue.indexOf(v.id)
        const label =
          st?.state === 'running'
            ? `Génération en cours : ${st.done} chapitre(s) sur ${st.total}`
            : st?.state === 'queued'
              ? rank > 0
                ? `En file d'attente, après ${voiceName(queue[rank - 1])}`
                : 'En attente du générateur…'
              : st?.state === 'error'
                ? 'La génération a échoué'
                : v.id === playingVoice
                  ? 'Voix actuelle'
                  : st
                    ? 'Audio prêt pour ce livre'
                    : v.group === 'top'
                      ? 'Recommandée pour la lecture'
                      : v.group === 'good'
                        ? 'Naturelle'
                        : 'Autre voix'
        return (
          <div key={v.id} class={`voice-row ${voice === v.id ? 'on' : ''}`}>
            <button class="voice-pick" aria-pressed={voice === v.id} onClick={() => pickVoice(v.id)}>
              <span class="avatar">{initial(v.id)}</span>
              <span>
                <b>{v.name}</b>
                <small class={st?.state === 'error' ? 'warn-text' : ''}>{label}</small>
              </span>
            </button>
            {has && (
              <button class={`extrait ${previewing === v.id ? 'on' : ''}`} onClick={() => playPreview(v.id)}>
                <Icon name={previewing === v.id ? 'stop' : 'play'} /> Extrait
              </button>
            )}
            {isBusy(st) && (
              <div class="gen-progress">
                <div class="bar" role="progressbar" aria-label={`Génération de ${v.name}`} aria-valuemin={0} aria-valuemax={st!.total} aria-valuenow={st!.done}>
                  <div style={{ width: `${Math.round((st!.done / Math.max(1, st!.total)) * 100)}%` }} />
                </div>
              </div>
            )}
          </div>
        )
      })}
      {!showAll && (
        <button class="link-button" onClick={() => setShowAll(true)}>
          Autres voix…
        </button>
      )}
      {previewMsg && <p class="small warn-text">{previewMsg}</p>}
      {status && !previews.length && !Object.keys(previewDates).length && <p class="dock-hint left">Extraits des voix en préparation sur ton serveur.</p>}
    </div>
  )

  const offlineBox = vs && (
    <div class="offline-line">
      <span class="small">
        Sur cet appareil : {local ? `${local.chapters} chapitre(s), ${formatSize(local.bytes)}` : '…'}
        {offline === voice && ' · hors ligne'}
      </span>
      {dl && <span class="small muted">{dl}</span>}
      <div class="row-buttons">
        {offline !== voice || (local && vs && local.chapters < vs.done) ? (
          <button disabled={!startReady || !!dl?.startsWith('Téléchargement')} onClick={download}>
            Télécharger tout le livre
          </button>
        ) : null}
        {(local?.chapters ?? 0) > 0 || offline ? <button onClick={free}>Libérer l'espace</button> : null}
      </div>
    </div>
  )

  const genState =
    vs &&
    (vs.state === 'error' ? (
      <p class="small warn-text">La génération a échoué : {vs.error}</p>
    ) : vs.state !== 'done' ? (
      <div class="gen-progress">
        <div class="bar">
          <div style={{ width: `${pct}%` }} />
        </div>
        <span class="small">{vs.state === 'queued' ? (queue.indexOf(voice) > 0 ? `En file d'attente, après ${voiceName(queue[queue.indexOf(voice) - 1])}` : 'En attente du générateur…') : `${vs.done} chapitre(s) prêt(s) sur ${vs.total}`}</span>
      </div>
    ) : null)

  const regen = admin && vs && (
    <div class="regen-box">
      {!confirmRegen ? (
        <button class="danger" disabled={!!prep} onClick={() => setConfirmRegen(true)}>
          Régénérer l'audio…
        </button>
      ) : (
        <>
          <p class="small">
            L'audio de ce livre avec {voiceName(voice)} sera <b>effacé pour toute la famille</b>, puis refait avec les dernières
            améliorations de la voix. Comme une première génération, l'écoute reprend dès que le chapitre en cours est prêt.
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
  )

  // ------------------------------------------------------------ panneau
  let body
  if (sub === 'voix' || !vs) {
    body = (
      <>
        {sub === 'voix' ? (
          <SubHeader
            title="Voix"
            onBack={() => {
              // retour sans changer : on revient à la voix en cours d'écoute, ou à celle d'avant
              setConfirmAdd(false)
              if (playingVoice) setVoice(playingVoice)
              else if (!status?.[voice]) setVoice(mainVoice.current)
              setSub(null)
            }}
          />
        ) : (
          <h3 class="dock-title">Écouter</h3>
        )}
        <div class="dock-body">
          {error && <p class="small warn-text">{error}</p>}
          {!vs && (
            <p class="dock-hint left">
              Ton serveur génère l'audio chapitre par chapitre, en commençant par celui que tu lis. Tu pourras écouter dès que le premier est
              prêt, en général quelques minutes.
            </p>
          )}
          {voiceRows}
          {vs?.state === 'error' && !startReady ? (
            <button class="btn-primary block" disabled={!!prep} onClick={() => generate()}>
              {prep ?? `Relancer la génération avec ${voiceName(voice)}`}
            </button>
          ) : vs ? (
            <button class="btn-primary block" disabled={!startReady} onClick={listen}>
              {startReady ? (
                <>
                  <Icon name="play" /> Écouter avec {voiceName(voice)}
                </>
              ) : (
                `${voiceName(voice)} : premier chapitre pas encore prêt`
              )}
            </button>
          ) : confirmAdd && !prep ? (
            <div class="queue-box" role="alertdialog" aria-label="Ajouter une voix" ref={showBox}>
              <p>
                {existingLabel(status ?? {}, others, voiceName)}{' '}
                {queue.length ? (
                  <>
                    Ajouter <b>{voiceName(voice)}</b> à la file d'attente ? La génération en cours continue.
                  </>
                ) : (
                  <>
                    Générer aussi ce livre avec <b>{voiceName(voice)}</b> ? L'audio existant est conservé.
                  </>
                )}
              </p>
              <div class="row-buttons">
                <button onClick={() => setConfirmAdd(false)}>Annuler</button>
                <button class="btn-primary" onClick={() => generate()}>
                  {queue.length ? 'Ajouter' : 'Générer'}
                </button>
              </div>
            </div>
          ) : (
            <button class="btn-primary block" disabled={!!prep || !status} onClick={() => (others.length ? setConfirmAdd(true) : generate())}>
              {prep ?? `Générer l'audio avec ${voiceName(voice)}`}
            </button>
          )}
          {sub === 'voix' && !vs && <p class="dock-hint left">Changer de voix génère l'audio du livre avec cette voix sur ton serveur.</p>}
        </div>
      </>
    )
  } else {
    const remaining = time.d - time.t
    body = (
      <div class="dock-body">
        {error && <p class="small warn-text">{error}</p>}
        <div class="voice-head">
          <span class="avatar big">{initial(voice)}</span>
          <span class="voice-head-text">
            <b>{voiceName(voice)}</b>
            <small>{p.title}</small>
          </span>
          <button class="link-accent" onClick={() => {
              mainVoice.current = voice
              setSub('voix')
            }}>
            Changer de voix
          </button>
        </div>
        {genState}
        {ns ? (
          <>
            <div class="track">
              <div class="track-bar">
                <div style={{ width: `${time.d ? (time.t / time.d) * 100 : 0}%` }} />
              </div>
              <div class="track-times">
                <span>{fmtTime(time.t)}</span>
                <span>−{fmtTime(remaining)}</span>
              </div>
            </div>
            <div class="transport">
              <button class="icon" aria-label="Phrase précédente" onClick={() => narr.current?.step(-1)}>
                <Icon name="skip-back" />
              </button>
              <button class="play-big" aria-label={ns.playing ? 'Pause' : 'Lecture'} onClick={() => narr.current?.toggle()}>
                <Icon name={ns.playing ? 'pause' : 'play-fill'} />
              </button>
              <button class="icon" aria-label="Phrase suivante" onClick={() => narr.current?.step(1)}>
                <Icon name="skip-forward" />
              </button>
            </div>
            {ns.waiting && <p class="dock-hint">{ns.waiting}</p>}
          </>
        ) : (
          <button class="btn-primary block" disabled={!startReady} onClick={listen}>
            {startReady ? (
              <>
                <Icon name="play" /> Écouter depuis ici
              </>
            ) : (
              'Premier chapitre en préparation…'
            )}
          </button>
        )}
        <Slider
          layout="stack"
          label="Vitesse"
          value={rate}
          min={0.5}
          max={2}
          step={0.05}
          def={1}
          format={fmtRate}
          onChange={setRate}
          ticks={[
            ['0,5×', 0.5],
            ['1×', 1],
            ['1,5×', 1.5],
            ['2×', 2],
          ]}
        />
        <p class="dock-hint">Double appui sur le curseur : retour à 1×</p>
        <div class="pair">
          <button
            onClick={() => {
              const i = TIMERS.findIndex((t) => t.id === timer)
              chooseTimer(TIMERS[(i + 1) % TIMERS.length].id)
            }}
            disabled={!ns}
          >
            <small>Arrêt automatique</small>
            <b>{TIMERS.find((t) => t.id === timer)?.label}</b>
          </button>
          <button role="switch" aria-checked={follow} onClick={() => setFollow(!follow)}>
            <small>Suivre le texte</small>
            <b class={follow ? 'accent' : ''}>{follow ? 'Oui' : 'Non'}</b>
          </button>
        </div>
        {offlineBox}
        {vs.state === 'error' && (
          <button class="btn-wide" onClick={() => generate()}>
            Relancer la génération
          </button>
        )}
        {ns && (
          <button class="link-button" onClick={stop}>
            Arrêter l'écoute
          </button>
        )}
        {regen}
      </div>
    )
  }

  return (
    <>
      {p.open && <Dock label="Écouter">{body}</Dock>}

      {ns && !p.open && !p.menuShown && (
        <div class="mini-player">
          <button class="mini-main" onClick={p.onOpenSheet} aria-label="Ouvrir le lecteur">
            <span class="avatar">{initial(playingVoice ?? voice)}</span>
            <span class="mini-text">
              <b>
                {voiceName(playingVoice ?? voice)} · {fmtRate(rate)}
              </b>
              <small>{ns.waiting ?? `${fmtTime(time.t)} / ${fmtTime(time.d)}`}</small>
            </span>
          </button>
          <button class="mini-play" aria-label={ns.playing ? 'Pause' : 'Lecture'} onClick={() => narr.current?.toggle()}>
            <Icon name={ns.playing ? 'pause' : 'play-fill'} />
          </button>
        </div>
      )}
    </>
  )
}
