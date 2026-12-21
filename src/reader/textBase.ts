// Taille du corps du texte d'un livre, telle que son éditeur l'a prévue. Elle varie d'un livre à
// l'autre (13 px, 16 px, 19 px…) : on la mesure pour que « 140 % » donne la même taille partout.
import { KV } from '../db'
import { BASE_SIZE, dominantSize, textScaleRules } from '../foliate/text-scale.js'

interface Section {
  load?: () => Promise<string | null> | string | null
  unload?: () => void
  linear?: string
  size?: number
}

/** Les chapitres les plus longs suffisent, et l'ouverture du livre reste rapide. */
const SAMPLE = 8

/** Affiche un chapitre hors écran, à 100 %, et relève la taille de chaque morceau de texte. */
async function measure(url: string): Promise<[number, number][]> {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-same-origin') // pas de scripts
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;border:0;visibility:hidden;pointer-events:none;z-index:-1'
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('chapitre trop long à charger')), 5000)
      frame.onload = () => {
        window.clearTimeout(timer)
        resolve()
      }
      frame.src = url
      document.body.append(frame)
    })
    const doc = frame.contentDocument
    if (!doc?.body) return []
    const style = doc.createElement('style')
    style.textContent = textScaleRules(100)
    ;(doc.head ?? doc.documentElement).append(style)
    const win = doc.defaultView!
    const sizes = new Map<Element, number>()
    const out: [number, number][] = []
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement
      const chars = walker.currentNode.nodeValue!.trim().length
      if (!el || !chars || el.closest('style, script, svg')) continue
      let size = sizes.get(el)
      if (size === undefined) sizes.set(el, (size = parseFloat(win.getComputedStyle(el).fontSize)))
      out.push([size, chars])
    }
    return out
  } finally {
    frame.remove()
  }
}

/**
 * Taille du corps du texte, mesurée une fois par livre puis retenue sur l'appareil. À appeler
 * avant d'afficher le livre : un chapitre déjà à l'écran ne doit pas être libéré par la mesure.
 */
export async function textBase(bookId: string, sections: Section[]): Promise<number> {
  const key = `textBase:${bookId}`
  const known = await KV.get<number>(key, 0)
  if (known) return known
  const sample = sections
    .filter((s) => s.load && s.linear !== 'no')
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
    .slice(0, SAMPLE)
  const found: [number, number][] = []
  try {
    for (const s of sample) {
      const url = await s.load!()
      try {
        if (url) found.push(...(await measure(url)))
      } finally {
        s.unload?.()
      }
    }
  } catch (e) {
    console.warn('Taille du texte non mesurée', e)
    return BASE_SIZE // pas retenue : nouvel essai à la prochaine ouverture
  }
  const base = dominantSize(found)
  await KV.set(key, base)
  return base
}
