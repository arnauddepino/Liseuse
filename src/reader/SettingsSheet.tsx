import { Icon } from '../ui/Icon'
import { useEffect, useState } from 'preact/hooks'
import { db } from '../db'
import { formatSize } from '../audio/offline'
import { DEFAULTS, FONTS, THEMES, type ReaderSettings, type TapAction, type ThemeId } from './settings'

type Tab = 'texte' | 'page' | 'gestes' | 'infos' | 'ecoute'

function Stepper(props: {
  label: string
  value: number
  step: number
  min: number
  max: number
  format?: (v: number) => string
  onChange: (v: number) => void
}) {
  const { value, step, min, max } = props
  const set = (v: number) => props.onChange(Math.round(Math.min(max, Math.max(min, v)) * 100) / 100)
  return (
    <div class="row">
      <span>{props.label}</span>
      <div class="stepper">
        <button onClick={() => set(value - step)} disabled={value <= min}>
          −
        </button>
        <span class="val">{props.format ? props.format(value) : value}</span>
        <button onClick={() => set(value + step)} disabled={value >= max}>
          +
        </button>
      </div>
    </div>
  )
}

/** Place prise par l'audio sur l'appareil, tous livres confondus. */
function AudioSpace() {
  const [info, setInfo] = useState<{ chapters: number; bytes: number } | null>(null)
  const measure = async () => {
    const d = await db()
    let chapters = 0
    let bytes = 0
    for (let c = await d.transaction('audio').store.openCursor(); c; c = await c.continue()) {
      if (String(c.key).startsWith('preview/')) continue // extraits de voix, pas des chapitres
      chapters++
      bytes += c.value.blob.size
    }
    setInfo({ chapters, bytes })
  }
  useEffect(() => {
    measure()
  }, [])
  if (!info) return null
  return (
    <p class="small">
      Actuellement : {info.chapters} chapitre(s) audio, {formatSize(info.bytes)}.
    </p>
  )
}

function Toggle(props: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label class="row toggle">
      <span>
        {props.label}
        {props.hint && <small class="muted"> {props.hint}</small>}
      </span>
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange((e.target as HTMLInputElement).checked)} />
    </label>
  )
}

function Segmented<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="row">
      <span>{props.label}</span>
      <div class="seg">
        {props.options.map(([v, l]) => (
          <button key={v} class={props.value === v ? 'on' : ''} onClick={() => props.onChange(v)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  )
}

const TAP: [TapAction, string][] = [
  ['prev', 'Page −'],
  ['menu', 'Menu'],
  ['next', 'Page +'],
  ['none', 'Rien'],
]

export function SettingsSheet(props: { settings: ReaderSettings; onChange: (s: ReaderSettings) => void; onClose: () => void }) {
  const s = props.settings
  const [tab, setTab] = useState<Tab>('texte')
  const up = <K extends keyof ReaderSettings>(k: K, v: ReaderSettings[K]) => props.onChange({ ...s, [k]: v })

  return (
    <>
      <div class="panel-back light" onClick={props.onClose} />
      <div class="sheet">
        <div class="sheet-tabs">
          {(
            [
              ['texte', 'Texte'],
              ['page', 'Page'],
              ['gestes', 'Gestes'],
              ['infos', 'Écran'],
              ['ecoute', 'Écoute'],
            ] as [Tab, string][]
          ).map(([id, l]) => (
            <button key={id} class={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
              {l}
            </button>
          ))}
          <button class="sheet-close" onClick={props.onClose} aria-label="Fermer">
            <Icon name="x" />
          </button>
        </div>

        {tab === 'texte' && (
          <div class="sheet-body">
            <div class="themes">
              {(Object.keys(THEMES) as ThemeId[]).map((id) => (
                <button
                  key={id}
                  class={`theme ${s.theme === id ? 'on' : ''}`}
                  style={{ background: THEMES[id].bg, color: THEMES[id].fg }}
                  onClick={() => up('theme', id)}
                >
                  Aa
                  <small>{THEMES[id].label}</small>
                </button>
              ))}
            </div>
            <Stepper
              label="Contraste du texte"
              value={s.textContrast}
              step={25}
              min={0}
              max={100}
              format={(v) => (v === 0 ? 'du thème' : v === 100 ? (THEMES[s.theme].dark ? 'blanc pur' : 'noir pur') : `${v} %`)}
              onChange={(v) => up('textContrast', v)}
            />
            <div class="fonts">
              {FONTS.map((f) => (
                <button
                  key={f.id}
                  class={s.font === f.id ? 'on' : ''}
                  style={{ fontFamily: f.family || 'inherit' }}
                  onClick={() => up('font', f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <Stepper label="Taille" value={s.fontSize} step={5} min={60} max={250} format={(v) => `${v} %`} onChange={(v) => up('fontSize', v)} />
            <Stepper label="Interligne" value={s.lineHeight} step={0.05} min={1} max={2.4} format={(v) => v.toFixed(2)} onChange={(v) => up('lineHeight', v)} />
            <Stepper
              label="Espace entre paragraphes"
              value={s.paragraphSpacing}
              step={0.1}
              min={0}
              max={2}
              format={(v) => `${v.toFixed(1)} em`}
              onChange={(v) => up('paragraphSpacing', v)}
            />
            <Stepper
              label="Alinéa"
              value={s.indent}
              step={0.5}
              min={-1}
              max={4}
              format={(v) => (v < 0 ? 'du livre' : `${v.toFixed(1)} em`)}
              onChange={(v) => up('indent', v)}
            />
            <Toggle label="Justifier" value={s.justify} onChange={(v) => up('justify', v)} />
            <Toggle label="Césure" value={s.hyphenate} onChange={(v) => up('hyphenate', v)} />
            <Toggle
              label="Respecter la mise en page du livre"
              hint="(polices et marges de l'éditeur)"
              value={s.publisherStyles}
              onChange={(v) => up('publisherStyles', v)}
            />
          </div>
        )}

        {tab === 'page' && (
          <div class="sheet-body">
            <Segmented
              label="Lecture"
              value={s.flow}
              options={[
                ['paginated', 'Pages'],
                ['scrolled', 'Défilement'],
              ]}
              onChange={(v) => up('flow', v)}
            />
            <Toggle label="Animation de page" value={s.animated} onChange={(v) => up('animated', v)} />
            <Segmented
              label="Colonnes (paysage)"
              value={s.columns}
              options={[
                ['auto', 'Auto'],
                ['1', '1'],
                ['2', '2'],
              ]}
              onChange={(v) => up('columns', v)}
            />
            <Stepper label="Marges latérales" value={s.marginH} step={4} min={0} max={120} format={(v) => `${v} px`} onChange={(v) => up('marginH', v)} />
            <Stepper label="Marges haut / bas" value={s.marginV} step={4} min={16} max={120} format={(v) => `${v} px`} onChange={(v) => up('marginV', v)} />
            <Stepper label="Largeur max du texte" value={s.maxWidth} step={40} min={400} max={1400} format={(v) => `${v} px`} onChange={(v) => up('maxWidth', v)} />
          </div>
        )}

        {tab === 'gestes' && (
          <div class="sheet-body">
            {s.flow === 'scrolled' && (
              <p class="muted small">
                En mode défilement, on avance en faisant défiler le texte : un appui n'importe où affiche le menu, et tirer
                au-delà de la fin (ou du début) d'un chapitre passe au suivant (ou au précédent). Les zones d'appui ci-dessous
                servent en mode pages.
              </p>
            )}
            <Toggle label="Mode une main" hint="(tout l'écran avance, bord gauche recule)" value={s.tapAllNext} onChange={(v) => up('tapAllNext', v)} />
            {!s.tapAllNext && (
              <>
                <Segmented label="Tap à gauche" value={s.tapLeft} options={TAP} onChange={(v) => up('tapLeft', v)} />
                <Segmented label="Tap au centre" value={s.tapCenter} options={TAP} onChange={(v) => up('tapCenter', v)} />
                <Segmented label="Tap à droite" value={s.tapRight} options={TAP} onChange={(v) => up('tapRight', v)} />
              </>
            )}
            <Toggle label="Luminosité en glissant sur le bord gauche" value={s.brightnessGesture} onChange={(v) => up('brightnessGesture', v)} />
            <Toggle label="Touches de volume pour tourner les pages" hint="(appli Android)" value={s.volumeKeys} onChange={(v) => up('volumeKeys', v)} />
            <p class="muted small">Appui bref : menu ou page suivante selon la zone. Appui prolongé sur un mot : sélection, surlignage et notes.</p>
            <p class="muted small">Glisser horizontalement tourne aussi les pages. Flèches et barre d'espace au clavier.</p>
          </div>
        )}

        {tab === 'ecoute' && (
          <div class="sheet-body">
            <p>Audio sur cet appareil</p>
            <div class="seg col">
              {(
                [
                  ['never', 'Toujours le garder'],
                  ['finished', 'Supprimer quand le livre est terminé'],
                ] as [ReaderSettings['audioCleanup'], string][]
              ).map(([v, l]) => (
                <button key={v} class={s.audioCleanup === v ? 'on' : ''} onClick={() => up('audioCleanup', v)}>
                  {l}
                </button>
              ))}
            </div>
            <p class="muted small">
              L'audio des chapitres écoutés ou téléchargés reste sur l'appareil pour l'écoute hors ligne. Avec la seconde option,
              il est retiré automatiquement des livres marqués « Terminé » (environ 30 Mo par heure d'écoute). Il reste toujours
              sur ton serveur : un livre terminé s'écoute alors en streaming, sans rien réenregistrer sur l'appareil.
            </p>
            <AudioSpace />
          </div>
        )}

        {tab === 'infos' && (
          <div class="sheet-body">
            <div class="row">
              <span>Luminosité</span>
              <input
                type="range"
                aria-label="Luminosité"
                min={0.15}
                max={1}
                step={0.01}
                value={s.brightness}
                onInput={(e) => up('brightness', parseFloat((e.target as HTMLInputElement).value))}
              />
            </div>
            <Toggle label="Garder l'écran allumé" value={s.keepAwake} onChange={(v) => up('keepAwake', v)} />
            <Toggle label="Heure" value={s.showClock} onChange={(v) => up('showClock', v)} />
            <Toggle label="Batterie" hint="(si le navigateur la fournit)" value={s.showBattery} onChange={(v) => up('showBattery', v)} />
            <Toggle label="Titre du chapitre" value={s.showChapter} onChange={(v) => up('showChapter', v)} />
            <Toggle label="Pages du chapitre" value={s.showPages} onChange={(v) => up('showPages', v)} />
            <Toggle label="Pourcentage du livre" value={s.showPercent} onChange={(v) => up('showPercent', v)} />
            <Toggle label="Temps de lecture restant" value={s.showTimeLeft} onChange={(v) => up('showTimeLeft', v)} />
            <button class="btn-wide" onClick={() => props.onChange({ ...DEFAULTS })}>
              Rétablir les réglages par défaut
            </button>
            <p class="muted small">Lirr version {__APP_VERSION__}</p>
          </div>
        )}
      </div>
    </>
  )
}
