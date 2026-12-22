import { h, type ComponentChild } from 'preact'
import { Icon } from '../ui/Icon'
import { FONTS, fontFaces, type ReaderSettings } from './settings'
import type { Note, NoteNode } from './footnote'

/** Position quittée en suivant un lien, le sommaire, la recherche ou le curseur. */
export interface Origin {
  cfi: string
  section: number
  label: string
  percent: number
  /** « link » : lien du livre ; « browse » : sommaire, recherche, curseur (plusieurs d'affilée comptent pour un) */
  kind: 'link' | 'browse'
  /** passage à montrer au retour */
  mark?: string
}

/** Pastille « Revenir » : ramène à la ligne quittée ; un bouton rond une fois la lecture reprise. */
export function BackPill(props: { origin: Origin; mini: boolean; onBack: () => void; onStay: () => void }) {
  const { origin, mini } = props
  const where = `${Math.round(origin.percent)} %`
  return (
    <div class={`back-pill ${mini ? 'mini' : ''}`}>
      <button class="back-go" onClick={props.onBack} aria-label={`Revenir à ma page : ${origin.label} ${where}`}>
        <Icon name="arrow-u-up-left" />
        {!mini && 'Revenir'}
      </button>
      {!mini && (
        <>
          <span class="back-where">
            {origin.label && <span>{origin.label}</span>}
            <b>{where}</b>
          </span>
          <button class="back-x" onClick={props.onStay} aria-label="Rester ici">
            <Icon name="x" />
          </button>
        </>
      )}
    </div>
  )
}

/** Note de bas de page affichée en bas de l'écran, sans quitter la page. */
export function NotePanel(props: { note: Note; settings: ReaderSettings; onLink: (href: string) => void; onOpen: () => void; onClose: () => void }) {
  const s = props.settings
  const draw = (n: NoteNode): ComponentChild =>
    typeof n === 'string'
      ? n
      : n.tag === 'a'
        ? h('button', { class: 'note-link', onClick: () => props.onLink(n.href!) }, n.children.map(draw))
        : h(n.tag, null, n.tag === 'br' ? undefined : n.children.map(draw))
  return (
    <section class="dock note-dock" aria-label={props.note.title} onClick={(e) => e.stopPropagation()}>
      <style>{fontFaces()}</style>
      <div class="note-head">
        <h3 aria-live="polite">{props.note.title}</h3>
        <button class="icon small" onClick={props.onClose} aria-label="Fermer la note">
          <Icon name="x" />
        </button>
      </div>
      <div class="note-text" style={{ fontFamily: FONTS.find((f) => f.id === s.font)?.family || 'Georgia, serif', fontSize: `${Math.max(15, 0.14 * s.fontSize)}px` }}>
        {props.note.nodes.map(draw)}
      </div>
      {!props.note.hidden && (
        <button class="link-accent" onClick={props.onOpen}>
          Ouvrir dans le livre
        </button>
      )}
    </section>
  )
}
