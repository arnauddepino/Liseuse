import { ICONS, type IconName } from './icons'

/** Icône Phosphor Bold, à la couleur du texte (currentColor), 1 em par défaut (taille de police du parent). */
export function Icon(props: { name: IconName; size?: string | number; class?: string; label?: string }) {
  const size = props.size ?? '1em'
  return (
    <svg
      class={`ico ${props.class ?? ''}`}
      viewBox="0 0 256 256"
      width={size}
      height={size}
      fill="currentColor"
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : 'true'}
      dangerouslySetInnerHTML={{ __html: ICONS[props.name] }}
    />
  )
}
