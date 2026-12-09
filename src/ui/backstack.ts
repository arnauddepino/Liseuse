import { useEffect, useRef } from 'preact/hooks'

/**
 * Geste ou bouton « retour » d'Android : il ferme le panneau ouvert au lieu de quitter le livre
 * (ou l'application). Chaque panneau ouvert ajoute une entrée à l'historique du navigateur, sans
 * changer l'adresse ; « retour » la retire et ferme le panneau.
 *
 * Un panneau fermé par l'interface (bouton, appui à côté) marque son entrée comme morte, puis la
 * retire au tour suivant. Si un autre panneau s'ouvre entre-temps (menu → Sommaire), il reprend
 * l'entrée morte au lieu d'en empiler une nouvelle.
 */
type Entry = { id: number; close: () => void; dead: boolean }

let seq = 0
const entries: Entry[] = []
const top = () => entries[entries.length - 1] as Entry | undefined
const stateId = () => ((history.state as { lirrOverlay?: number } | null)?.lirrOverlay ?? 0)

addEventListener('popstate', () => {
  const target = stateId()
  while (entries.length && top()!.id > target) {
    const e = entries.pop()!
    if (!e.dead) e.close()
  }
})

/** Nombre d'entrées d'historique ajoutées par les panneaux au-dessus de la page courante. */
export const overlayDepth = () => entries.length

export function useBackClose(open: boolean, close: () => void) {
  const ref = useRef(close)
  ref.current = close
  useEffect(() => {
    if (!open) return
    const e: Entry = { id: ++seq, close: () => ref.current(), dead: false }
    const t = top()
    if (t?.dead && stateId() === t.id) {
      entries.pop()
      history.replaceState({ ...(history.state ?? {}), lirrOverlay: e.id }, '')
    } else {
      history.pushState({ ...(history.state ?? {}), lirrOverlay: e.id }, '')
    }
    entries.push(e)
    return () => {
      if (!entries.includes(e)) return // déjà retiré par « retour »
      e.dead = true
      setTimeout(() => {
        if (top() === e && stateId() === e.id) history.back()
      }, 0)
    }
  }, [open])
}
