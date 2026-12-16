import { useEffect, useState } from 'preact/hooks'
import { db } from '../db'
import { formatSize } from '../audio/offline'
import { Icon } from '../ui/Icon'
import type { IconName } from '../ui/icons'
import { Dock, Slider, SubHeader, Switch } from '../ui/controls'
import { DEFAULTS, type ReaderSettings, type TapAction } from './settings'

type Sub = 'gestes' | 'infos' | 'page' | 'lirr' | null

const TAP_LABEL: Record<TapAction, string> = { prev: 'Page −', menu: 'Menu', next: 'Page +', none: 'Rien' }
const TAP_ORDER: TapAction[] = ['prev', 'menu', 'next', 'none']

/** Place prise par l'audio sur l'appareil, tous livres confondus. */
function AudioSpace() {
  const [info, setInfo] = useState<{ chapters: number; bytes: number } | null>(null)
  useEffect(() => {
    ;(async () => {
      const d = await db()
      let chapters = 0
      let bytes = 0
      for (let c = await d.transaction('audio').store.openCursor(); c; c = await c.continue()) {
        if (String(c.key).startsWith('preview/')) continue // extraits de voix, pas des chapitres
        chapters++
        bytes += c.value.blob.size
      }
      setInfo({ chapters, bytes })
    })()
  }, [])
  if (!info) return null
  return (
    <p class="dock-hint left">
      Actuellement : {info.chapters} chapitre(s) audio, {formatSize(info.bytes)}.
    </p>
  )
}

function Tile(props: { icon: IconName; label: string; hint: string; onClick: () => void; on?: boolean; pressed?: boolean }) {
  return (
    <button class={`tile ${props.on ? 'hot' : ''}`} onClick={props.onClick} aria-pressed={props.pressed}>
      <Icon name={props.icon} />
      <span>
        <b>{props.label}</b>
        <small>{props.hint}</small>
      </span>
    </button>
  )
}

/** Panneau Plus : ce qu'on règle rarement, en grille d'icônes. */
export function PlusPanel(props: { settings: ReaderSettings; onChange: (s: ReaderSettings) => void }) {
  const s = props.settings
  const [sub, setSub] = useState<Sub>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const up = <K extends keyof ReaderSettings>(k: K, v: ReaderSettings[K]) => props.onChange({ ...s, [k]: v })
  const back = () => setSub(null)

  if (sub === 'gestes')
    return (
      <Dock label="Gestes">
        <SubHeader title="Gestes" onBack={back} />
        <div class="dock-body">
          {s.flow === 'scrolled' && (
            <p class="dock-hint left">En défilement, un appui n'importe où affiche le menu. Les zones ci-dessous servent en mode Pages.</p>
          )}
          {s.tapAllNext ? (
            <p class="dock-hint left">Mode une main : tout l'écran avance, le bord gauche recule, le centre affiche le menu.</p>
          ) : (
            <>
              <div class="zones">
                {(
                  [
                    ['tapLeft', 'Gauche'],
                    ['tapCenter', 'Centre'],
                    ['tapRight', 'Droite'],
                  ] as const
                ).map(([k, name]) => (
                  <button
                    key={k}
                    class={k === 'tapCenter' ? 'wide' : ''}
                    aria-label={`Zone ${name} : ${TAP_LABEL[s[k]]}. Toucher pour changer`}
                    onClick={() => up(k, TAP_ORDER[(TAP_ORDER.indexOf(s[k]) + 1) % TAP_ORDER.length])}
                  >
                    <small>{name}</small>
                    <b>{TAP_LABEL[s[k]]}</b>
                  </button>
                ))}
              </div>
              <p class="dock-hint">Touchez une zone pour changer son action</p>
            </>
          )}
          <Switch label="Mode une main" hint="Tout l'écran avance, bord gauche recule" value={s.tapAllNext} onChange={(v) => up('tapAllNext', v)} />
          <Switch
            label="Luminosité au bord gauche"
            hint="Glisser verticalement sur le bord gauche (mode Pages)"
            value={s.brightnessGesture}
            onChange={(v) => up('brightnessGesture', v)}
          />
          <Switch label="Touches de volume" hint="Tournent les pages (appli Android)" value={s.volumeKeys} onChange={(v) => up('volumeKeys', v)} />
          <p class="dock-hint left">Appui prolongé sur un mot : sélection, surlignage et notes. Glisser horizontalement tourne aussi les pages.</p>
        </div>
      </Dock>
    )

  if (sub === 'infos') {
    const chips: [keyof ReaderSettings, string][] = [
      ['showClock', 'Heure'],
      ['showBattery', 'Batterie'],
      ['showChapter', 'Titre du chapitre'],
      ['showPages', 'Pages du chapitre'],
      ['showPercent', '% du livre'],
      ['showTimeLeft', 'Temps restant'],
    ]
    return (
      <Dock label="Barre d'informations">
        <SubHeader title="Barre d'informations" onBack={back} />
        <div class="dock-body">
          <div class="chips2">
            {chips.map(([k, l]) => (
              <button key={k} role="switch" aria-checked={!!s[k]} class={s[k] ? 'on' : ''} onClick={() => up(k, !s[k] as never)}>
                {l}
              </button>
            ))}
          </div>
          <p class="dock-hint left">Affichée en haut et en bas de la page quand le menu est fermé. La batterie n'apparaît que si le navigateur la fournit.</p>
        </div>
      </Dock>
    )
  }

  if (sub === 'page')
    return (
      <Dock label="Page">
        <SubHeader title="Page" onBack={back} />
        <div class="dock-body">
          <Switch label="Animation de page" value={s.animated} onChange={(v) => up('animated', v)} />
          <div class="row2">
            <span>Colonnes en paysage</span>
            <div class="seg2" role="radiogroup" aria-label="Colonnes en paysage">
              {(
                [
                  ['auto', 'Auto'],
                  ['1', '1'],
                  ['2', '2'],
                ] as const
              ).map(([v, l]) => (
                <button key={v} role="radio" aria-checked={s.columns === v} class={s.columns === v ? 'on' : ''} onClick={() => up('columns', v)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <Slider label="Marges haut et bas" value={s.marginV} min={16} max={120} step={2} def={DEFAULTS.marginV} format={(v) => `${v} px`} onChange={(v) => up('marginV', v)} />
          <Slider label="Largeur max" value={s.maxWidth} min={400} max={1400} step={20} def={DEFAULTS.maxWidth} format={(v) => `${v} px`} onChange={(v) => up('maxWidth', v)} />
          <p class="dock-hint">Double appui sur un curseur : valeur par défaut</p>
        </div>
      </Dock>
    )

  if (sub === 'lirr')
    return (
      <Dock label="Lirr">
        <SubHeader title="Lirr" onBack={back} />
        <div class="dock-body">
          <p class="dock-label">Audio sur cet appareil</p>
          <div class="choice-list" role="radiogroup">
            {(
              [
                ['never', 'Toujours le garder'],
                ['finished', 'Supprimer quand le livre est terminé'],
              ] as [ReaderSettings['audioCleanup'], string][]
            ).map(([v, l]) => (
              <button key={v} role="radio" aria-checked={s.audioCleanup === v} class={s.audioCleanup === v ? 'on' : ''} onClick={() => up('audioCleanup', v)}>
                <span class="radio" aria-hidden="true" />
                {l}
              </button>
            ))}
          </div>
          <p class="dock-hint left">
            L'audio des chapitres écoutés ou téléchargés reste sur l'appareil pour l'écoute hors ligne. Avec la seconde option, il est
            retiré automatiquement des livres marqués « Terminé » (environ 30 Mo par heure d'écoute). Il reste toujours sur ton
            serveur : un livre terminé s'écoute alors en streaming.
          </p>
          <AudioSpace />
          <p class="dock-hint left">Lirr version {__APP_VERSION__}</p>
        </div>
      </Dock>
    )

  return (
    <Dock label="Plus">
      <div class="dock-body">
        <p class="dock-label">Mode de lecture</p>
        <div class="modes" role="radiogroup" aria-label="Mode de lecture">
          {(
            [
              ['paginated', 'Pages', 'Page à page', 'book-open'],
              ['scrolled', 'Défilement', 'En continu', 'arrows-down-up'],
            ] as const
          ).map(([v, l, h, ic]) => (
            <button key={v} role="radio" aria-checked={s.flow === v} class={s.flow === v ? 'on' : ''} onClick={() => up('flow', v)}>
              <Icon name={ic} />
              <span>
                <b>{l}</b>
                <small>{h}</small>
              </span>
              <span class="radio" aria-hidden="true" />
            </button>
          ))}
        </div>
        <div class="tiles">
          <Tile icon="hand-tap" label="Gestes" hint="Zones, luminosité" onClick={() => setSub('gestes')} />
          <Tile icon="info" label="Barre d'infos" hint="Heure, %, temps" onClick={() => setSub('infos')} />
          <Tile icon="columns" label="Page" hint="Colonnes, largeur" onClick={() => setSub('page')} />
          <Tile
            icon="device-mobile"
            label="Écran allumé"
            hint={s.keepAwake ? 'Activé' : 'Désactivé'}
            on={s.keepAwake}
            pressed={s.keepAwake}
            onClick={() => up('keepAwake', !s.keepAwake)}
          />
          <Tile
            icon="arrow-counter-clockwise"
            label={confirmReset ? 'Confirmer ?' : 'Rétablir'}
            hint={confirmReset ? 'Toucher encore' : 'Réglages par défaut'}
            on={confirmReset}
            onClick={() => {
              if (!confirmReset) {
                setConfirmReset(true)
                window.setTimeout(() => setConfirmReset(false), 4000)
                return
              }
              setConfirmReset(false)
              props.onChange({ ...DEFAULTS })
            }}
          />
          <Tile icon="gear-six" label="Lirr" hint="Audio, version" onClick={() => setSub('lirr')} />
        </div>
      </div>
    </Dock>
  )
}
