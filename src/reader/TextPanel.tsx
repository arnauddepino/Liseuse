import { useState } from 'preact/hooks'
import { Dock, Slider, Switch, Tabs } from '../ui/controls'
import { DEFAULTS, FONTS, SPACING_PRESETS, THEMES, type ReaderSettings, type ThemeId } from './settings'

const fr = (v: number, d: number) => v.toFixed(d).replace('.', ',')

/** Petit dessin d'un espacement : trois lignes plus ou moins écartées. */
function SpacingIcon({ gap }: { gap: number }) {
  const y = [8 - gap, 8, 8 + gap]
  return (
    <svg width="26" height="16" viewBox="0 0 26 16" aria-hidden="true">
      {y.map((v) => (
        <path key={v} d={`M3 ${v}h20`} stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      ))}
    </svg>
  )
}

/**
 * Panneau Texte : Style (thème, taille, police, espacement) et Mise en page (réglages fins).
 * Accroché en bas de l'écran : on voit le texte changer pendant qu'on règle.
 */
export function TextPanel(props: {
  settings: ReaderSettings
  onChange: (s: ReaderSettings) => void
  /** le livre garde ses propres réglages de texte */
  bookOnly: boolean
  onBookOnly: (v: boolean) => void
}) {
  const s = props.settings
  const [tab, setTab] = useState<'style' | 'page'>('style')
  const up = <K extends keyof ReaderSettings>(k: K, v: ReaderSettings[K]) => props.onChange({ ...s, [k]: v })

  return (
    <Dock label="Texte">
      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          ['style', 'Style'],
          ['page', 'Mise en page'],
        ]}
      />
      {tab === 'style' ? (
        <div class="dock-body">
          <div class="themes2" role="radiogroup" aria-label="Thème">
            {(Object.keys(THEMES) as ThemeId[]).map((id) => (
              <button key={id} role="radio" aria-checked={s.theme === id} class={s.theme === id ? 'on' : ''} onClick={() => up('theme', id)}>
                <span class="theme-dot" style={{ background: THEMES[id].bg, color: THEMES[id].fg }}>
                  Aa
                </span>
                <small>{THEMES[id].label}</small>
              </button>
            ))}
          </div>
          <div class="size-row">
            <button class="size-btn" aria-label="Réduire la taille" disabled={s.fontSize <= 60} onClick={() => up('fontSize', Math.max(60, s.fontSize - 5))}>
              <span style={{ fontSize: '15px' }}>A</span>
            </button>
            <div class="size-val">
              <b>{s.fontSize} %</b>
              <small>Taille du texte</small>
            </div>
            <button class="size-btn" aria-label="Augmenter la taille" disabled={s.fontSize >= 250} onClick={() => up('fontSize', Math.min(250, s.fontSize + 5))}>
              <span style={{ fontSize: '23px' }}>A</span>
            </button>
          </div>
          <div class="fonts2" role="radiogroup" aria-label="Police">
            {FONTS.map((f) => (
              <button
                key={f.id}
                role="radio"
                aria-checked={s.font === f.id}
                class={s.font === f.id ? 'on' : ''}
                style={{ fontFamily: f.family || 'inherit' }}
                onClick={() => up('font', f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div class="presets" role="radiogroup" aria-label="Espacement">
            {SPACING_PRESETS.map((p, i) => {
              const on = Math.abs(s.lineHeight - p.lineHeight) < 0.001 && Math.abs(s.paragraphSpacing - p.paragraphSpacing) < 0.001
              return (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={on}
                  class={on ? 'on' : ''}
                  onClick={() => props.onChange({ ...s, lineHeight: p.lineHeight, paragraphSpacing: p.paragraphSpacing })}
                >
                  <SpacingIcon gap={4 + i * 2} />
                  {p.label}
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <div class="dock-body">
          <Slider label="Interligne" value={s.lineHeight} min={1} max={2.4} step={0.05} def={DEFAULTS.lineHeight} format={(v) => fr(v, 2)} onChange={(v) => up('lineHeight', v)} />
          <Slider
            label="Paragraphes"
            value={s.paragraphSpacing}
            min={0}
            max={2}
            step={0.1}
            def={DEFAULTS.paragraphSpacing}
            format={(v) => `${fr(v, 1)} em`}
            onChange={(v) => up('paragraphSpacing', v)}
          />
          {/* tout à gauche du curseur : l'alinéa prévu par le livre */}
          <Slider
            label="Alinéa"
            value={s.indent < 0 ? -0.5 : s.indent}
            min={-0.5}
            max={4}
            step={0.25}
            def={DEFAULTS.indent}
            format={(v) => (v < 0 ? 'du livre' : `${fr(v, 2).replace(/0$/, '')} em`)}
            onChange={(v) => up('indent', v < 0 ? -1 : v)}
          />
          <Slider label="Marges" value={s.marginH} min={0} max={120} step={2} def={DEFAULTS.marginH} format={(v) => `${v} px`} onChange={(v) => up('marginH', v)} />
          <Slider
            label="Intensité"
            value={s.textContrast}
            min={0}
            max={100}
            step={5}
            def={DEFAULTS.textContrast}
            format={(v) => (v === 0 ? 'du thème' : v === 100 ? (THEMES[s.theme].dark ? 'blanc' : 'noir') : `${v} %`)}
            onChange={(v) => up('textContrast', v)}
          />
          <p class="dock-hint">Double appui sur un curseur : valeur par défaut</p>
          <div class="switch-pair">
            <Switch compact label="Justifier" value={s.justify} onChange={(v) => up('justify', v)} />
            <Switch compact label="Césure" value={s.hyphenate} onChange={(v) => up('hyphenate', v)} />
          </div>
          <Switch
            label="Mise en page de l'éditeur"
            hint="Polices, tailles et marges prévues par le livre"
            value={s.publisherStyles}
            onChange={(v) => up('publisherStyles', v)}
          />
          <Switch label="Uniquement pour ce livre" hint="Sinon, s'applique à tous les livres" value={props.bookOnly} onChange={props.onBookOnly} />
        </div>
      )}
    </Dock>
  )
}
