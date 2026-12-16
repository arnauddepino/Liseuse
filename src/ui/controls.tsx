import type { ComponentChildren } from 'preact'
import { useRef } from 'preact/hooks'
import { Icon } from './Icon'

/** Deux appuis à moins de ce délai, au même endroit, valent un double appui. */
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_PX = 24

/**
 * Curseur de réglage. Un double appui rapide sur le curseur remet la valeur par défaut (repère
 * gris sur la piste), avec une courte vibration pour confirmer sans regarder.
 */
export function Slider(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  /** valeur par défaut, rétablie par un double appui */
  def: number
  format: (v: number) => string
  onChange: (v: number) => void
  /** « stack » : libellé et valeur au-dessus du curseur (écoute) ; par défaut sur une ligne */
  layout?: 'row' | 'stack'
  /** repères sous le curseur, placés à leur valeur : [libellé, valeur] */
  ticks?: [string, number][]
}) {
  const { value, min, max, step, def } = props
  const last = useRef<{ t: number; x: number; y: number } | null>(null)
  const down = useRef<{ x: number; y: number } | null>(null)
  // après un double appui, le curseur natif renvoie encore la position touchée : on l'ignore
  const muteUntil = useRef(0)
  const pct = (v: number) => (Math.min(max, Math.max(min, v)) - min) / (max - min)
  // le centre du bouton (22 px) ne va pas jusqu'aux bords de la piste
  const at = (v: number) => `calc(11px + ${pct(v)} * (100% - 22px))`
  const round = (v: number) => Math.round(v / step) * step
  const reset = () => {
    muteUntil.current = Date.now() + 450
    props.onChange(def)
    navigator.vibrate?.(12)
  }

  const input = (
    <span class="range-wrap" style={{ '--p': at(value), '--d': at(def) } as never}>
      <span class="range-def" aria-hidden="true" />
      <input
        type="range"
        class="range"
        aria-label={props.label}
        aria-valuetext={props.format(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        title="Double appui : valeur par défaut"
        onInput={(e) => {
          if (Date.now() < muteUntil.current) {
            ;(e.target as HTMLInputElement).value = String(value)
            return
          }
          props.onChange(Math.round(round(parseFloat((e.target as HTMLInputElement).value)) * 1000) / 1000)
        }}
        onPointerDown={(e) => {
          const now = Date.now()
          const l = last.current
          down.current = { x: e.clientX, y: e.clientY }
          if (l && now - l.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - l.x, e.clientY - l.y) < DOUBLE_TAP_PX) {
            last.current = null
            e.preventDefault()
            reset()
            return
          }
          last.current = { t: now, x: e.clientX, y: e.clientY }
        }}
        onPointerMove={(e) => {
          // un glissement n'est pas un appui
          const d = down.current
          if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) last.current = null
        }}
        onPointerUp={() => (down.current = null)}
        onDblClick={reset}
      />
    </span>
  )

  if (props.layout === 'stack')
    return (
      <div class="slider stack">
        <div class="slider-head">
          <span>{props.label}</span>
          <b>{props.format(value)}</b>
        </div>
        {input}
        {props.ticks && (
          <div class="slider-ticks" aria-hidden="true">
            {props.ticks.map(([l, v]) => (
              <span key={l} style={{ left: at(v) }}>
                {l}
              </span>
            ))}
          </div>
        )}
      </div>
    )
  return (
    <div class="slider">
      <span class="slider-label">{props.label}</span>
      {input}
      <b class="slider-val">{props.format(value)}</b>
    </div>
  )
}

/** Interrupteur (rôle « switch ») sur toute la ligne. */
export function Switch(props: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; compact?: boolean }) {
  return (
    <button
      class={`switch-row ${props.compact ? 'compact' : ''}`}
      role="switch"
      aria-checked={props.value}
      onClick={() => props.onChange(!props.value)}
    >
      <span class="switch-text">
        {props.label}
        {props.hint && <small>{props.hint}</small>}
      </span>
      <span class={`switch ${props.value ? 'on' : ''}`} aria-hidden="true">
        <span />
      </span>
    </button>
  )
}

/** Onglets d'un panneau, sur toute la largeur. */
export function Tabs<T extends string>(props: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="dock-tabs" role="tablist">
      {props.options.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={props.value === v} class={props.value === v ? 'on' : ''} onClick={() => props.onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  )
}

/** En-tête d'un sous-panneau, avec retour. */
export function SubHeader(props: { title: string; onBack: () => void; children?: ComponentChildren }) {
  return (
    <div class="dock-sub">
      <button class="icon small" onClick={props.onBack} aria-label="Retour">
        <Icon name="caret-left" />
      </button>
      <h3>{props.title}</h3>
      {props.children}
    </div>
  )
}

/** Panneau accroché au-dessus de la barre d'outils du lecteur : le texte reste visible au-dessus. */
export function Dock(props: { label: string; children: ComponentChildren; class?: string }) {
  return (
    <section class={`dock ${props.class ?? ''}`} aria-label={props.label} onClick={(e) => e.stopPropagation()}>
      <div class="dock-grip" aria-hidden="true" />
      {props.children}
    </section>
  )
}
