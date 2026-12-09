import { Icon } from '../ui/Icon'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { AnnotationRecord, HighlightStyle } from '../db'
import { HIGHLIGHT_COLORS } from './settings'

export interface Selection {
  doc: Document
  index: number
  range: Range
  text: string
  cfi: string
  rect: DOMRect
}

/** Position d'une bulle au-dessus (ou au-dessous) d'une zone de texte, sans sortir de l'écran. */
function place(rect: DOMRect, width: number, height: number) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = rect.left + rect.width / 2 - width / 2
  left = Math.max(8, Math.min(vw - width - 8, left))
  let top = rect.top - height - 12
  if (top < 8) top = Math.min(vh - height - 8, rect.bottom + 12)
  return { left: `${left}px`, top: `${top}px`, width: `${width}px` }
}

const STYLES: { id: HighlightStyle; label: string }[] = [
  { id: 'highlight', label: 'Surligner' },
  { id: 'underline', label: 'Souligner' },
  { id: 'squiggly', label: 'Vague' },
  { id: 'strikethrough', label: 'Barrer' },
]

function ColorRow({
  current,
  style,
  onPick,
  live,
}: {
  current?: string
  style: HighlightStyle
  onPick: (color: string, style: HighlightStyle) => void
  /** surlignage existant : changer de style s'applique tout de suite, avec la couleur actuelle */
  live?: boolean
}) {
  const [st, setSt] = useState<HighlightStyle>(style)
  return (
    <>
      <div class="pop-colors">
        {Object.entries(HIGHLIGHT_COLORS).map(([id, c]) => (
          <button
            key={id}
            class={`swatch ${current === id ? 'on' : ''}`}
            style={{ background: c.color }}
            title={c.label}
            onClick={() => onPick(id, st)}
          />
        ))}
      </div>
      <div class="pop-styles">
        {STYLES.map((x) => (
          <button
            key={x.id}
            class={st === x.id ? 'on' : ''}
            onClick={() => {
              setSt(x.id)
              if (live) onPick(current ?? 'yellow', x.id)
            }}
          >
            {x.label}
          </button>
        ))}
      </div>
    </>
  )
}

export function SelectionPopup(props: {
  sel: Selection
  existing?: AnnotationRecord
  onHighlight: (color: string, style: HighlightStyle) => void
  onNote: () => void
  onCopy: () => void
  onSearch: () => void
  onDefine: () => void
}) {
  const { sel, existing } = props
  const single = !/\s/.test(sel.text) && sel.text.length < 40
  return (
    <div class="popup" style={place(sel.rect, 320, 150)} onPointerDown={(e) => e.preventDefault()}>
      <ColorRow current={existing?.color} style={existing?.style ?? 'highlight'} onPick={props.onHighlight} />
      <div class="pop-actions">
        <button onClick={props.onNote}>Note</button>
        <button onClick={props.onCopy}>Copier</button>
        <button onClick={props.onSearch}>Chercher</button>
        {single && <button onClick={props.onDefine}>Définir</button>}
      </div>
    </div>
  )
}

export function AnnotationPopup(props: {
  ann: AnnotationRecord
  rect: DOMRect
  onColor: (color: string, style: HighlightStyle) => void
  onNote: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const { ann } = props
  return (
    <>
      <div class="popup-back" onClick={props.onClose} />
      <div class="popup" style={place(props.rect, 320, ann.note ? 220 : 150)}>
        {ann.note && <div class="pop-note">{ann.note}</div>}
        <ColorRow current={ann.color} style={ann.style} onPick={props.onColor} live />
        <div class="pop-actions icons">
          <button onClick={props.onNote}>
            <Icon name="note-pencil" />
            Note
          </button>
          <button
            onClick={() => {
              navigator.clipboard?.writeText(ann.text)
              props.onClose()
            }}
          >
            <Icon name="copy" />
            Copier
          </button>
          {'share' in navigator && (
            <button
              onClick={() => {
                navigator.share({ text: `« ${ann.text} »` }).catch(() => {})
                props.onClose()
              }}
            >
              <Icon name="share-network" />
              Partager
            </button>
          )}
          <button class="danger" onClick={props.onDelete}>
            <Icon name="trash" />
            Supprimer
          </button>
        </div>
      </div>
    </>
  )
}

export function NoteEditor(props: { ann: AnnotationRecord; onSave: (note: string) => void; onClose: () => void }) {
  const [text, setText] = useState(props.ann.note)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ta.current?.focus(), [])
  return (
    <div class="modal-back" onClick={props.onClose}>
      <div class="modal" onClick={(e) => e.stopPropagation()}>
        <blockquote class="quote" style={{ borderColor: HIGHLIGHT_COLORS[props.ann.color]?.color }}>
          {props.ann.text}
        </blockquote>
        <textarea
          ref={ta}
          rows={5}
          placeholder="Ta note…"
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <div class="modal-actions row">
          <button onClick={props.onClose}>Annuler</button>
          <button class="btn-primary" onClick={() => props.onSave(text.trim())}>
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  )
}
