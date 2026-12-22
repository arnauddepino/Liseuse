// Notes de bas de page : reconnaître un appel de note, et retrouver le texte de la note pour
// l'afficher sur place. Au moindre doute (note introuvable, chapitre entier, image), on renvoie
// null : le lien est alors suivi normalement, avec la pastille de retour.

const EPUB_NS = 'http://www.idpf.org/2007/ops'
const MARK = /^[\[(]?(?:\d{1,4}|[*†‡§¶]{1,3}|[ivxlc]{1,6}|[a-z])[\])]?\.?$/i
const LEADING_MARK = /^\s*[\[(]?(\d{1,4}|[*†‡§¶]{1,3})(?!\d)/
const INLINE = new Set(['A', 'SPAN', 'SUP', 'SUB', 'EM', 'STRONG', 'I', 'B', 'SMALL', 'BIG'])
const KEEP = new Set(['P', 'DIV', 'BR', 'EM', 'I', 'STRONG', 'B', 'SUP', 'SUB', 'SMALL', 'CITE', 'Q', 'BLOCKQUOTE', 'UL', 'OL', 'LI'])
const DROP = new Set(['SCRIPT', 'STYLE', 'IMG', 'SVG', 'AUDIO', 'VIDEO', 'IFRAME', 'OBJECT'])
/** Au-delà, ce n'est plus une note mais une page du livre. */
const MAX_CHARS = 3000

export type NoteNode = string | { tag: string; href?: string; children: NoteNode[] }
export interface Note {
  title: string
  nodes: NoteNode[]
  /** note masquée dans la page (encadré EPUB 3) : rien à ouvrir dans le livre */
  hidden: boolean
}

const tag = (e: Element) => e.tagName.toUpperCase()
const text = (n: Node | null) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim()
const kinds = (e: Element) => `${e.getAttributeNS?.(EPUB_NS, 'type') ?? ''} ${e.getAttribute('epub:type') ?? ''} ${e.getAttribute('role') ?? ''}`
const bare = (t: string) => t.replace(/[^\p{L}\p{N}*†‡§¶]/gu, '')

/** Bloc (paragraphe, élément de liste…) qui contient l'élément. */
export function blockOf(e: Element): Element {
  let b = e
  while (INLINE.has(tag(b)) && b.parentElement) b = b.parentElement
  return b
}

/** Rien avant l'élément dans son paragraphe : c'est le numéro en tête d'une note, pas un appel. */
function startsBlock(a: Element): boolean {
  const block = blockOf(a)
  for (let n: Node = a; n !== block && n.parentNode; n = n.parentNode)
    for (let p = n.previousSibling; p; p = p.previousSibling) if (text(p)) return false
  return true
}

/** Lien qui ramène de la note au texte (numéro en tête de note, « ↩ »). */
export function isBacklink(a: Element): boolean {
  if (/\b(doc-)?backlink\b/.test(kinds(a))) return true
  const t = text(a)
  return /^[↩↑⇑←⤴]/.test(t) || (MARK.test(t) && !/\bnoteref\b/.test(kinds(a)) && startsBlock(a))
}

/** « sure » : l'appel est balisé ou en exposant ; « maybe » : simple numéro, à confirmer par la note. */
export function noteRef(a: Element, superscript: (e: Element) => boolean): 'sure' | 'maybe' | null {
  if (/\b(doc-)?noteref\b/.test(kinds(a))) return 'sure'
  if (!MARK.test(text(a)) || isBacklink(a)) return null
  const parent = a.parentElement
  const sup = tag(a) === 'SUP' || (parent && tag(parent) === 'SUP') || a.querySelector('sup') || superscript(a)
  return sup ? 'sure' : 'maybe'
}

/** Paragraphe qui ouvre une note : il commence par un numéro et porte l'ancre ou le lien de retour. */
const opensNote = (e: Element) => LEADING_MARK.test(text(e)) && !!(e.id || e.querySelector('[id], a[href], a[name]'))

/** Les paragraphes d'une note, à partir de l'élément visé par le lien. */
function noteBlocks(target: Element): Element[] {
  let el = blockOf(target)
  if (tag(el) === 'BODY' || (el !== target && !text(target) && ['SECTION', 'ARTICLE'].includes(tag(el)))) {
    // ancre vide posée juste avant la note
    let s = target.nextElementSibling
    while (s && !text(s)) s = s.nextElementSibling
    return s && !INLINE.has(tag(s)) ? [s] : []
  }
  if (!text(el) && el.nextElementSibling) el = el.nextElementSibling
  const out = [el]
  if (tag(el) === 'DT') {
    for (let s = el.nextElementSibling; s && tag(s) === 'DD'; s = s.nextElementSibling) out.push(s)
  } else if (tag(el) === 'P' && opensNote(el)) {
    // note en plusieurs paragraphes : seulement s'ils sont suivis d'une autre note, sinon rien ne
    // dit qu'ils en font partie
    const rest: Element[] = []
    for (let s = el.nextElementSibling; s && tag(s) === 'P' && rest.length < 8; s = s.nextElementSibling) {
      if (opensNote(s)) {
        out.push(...rest)
        break
      }
      rest.push(s)
    }
  }
  return out
}

function toNodes(parent: Node, resolve: (href: string) => string): NoteNode[] {
  const out: NoteNode[] = []
  for (const n of Array.from(parent.childNodes)) {
    if (n.nodeType === 3) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ')
      if (t) out.push(t)
      continue
    }
    if (n.nodeType !== 1) continue
    const e = n as Element
    const name = tag(e)
    if (DROP.has(name)) continue
    if (name === 'A' && e.getAttribute('href')) {
      if (isBacklink(e)) continue
      out.push({ tag: 'a', href: resolve(e.getAttribute('href')!), children: toNodes(e, resolve) })
    } else if (KEEP.has(name)) out.push({ tag: name === 'P' ? 'div' : name.toLowerCase(), children: toNodes(e, resolve) })
    else out.push(...toNodes(e, resolve))
  }
  return out
}

/** Retire le numéro et la ponctuation restés en tête : ils sont déjà dans le titre du panneau. */
function trimLead(nodes: NoteNode[], mark: string): boolean {
  while (nodes.length) {
    const n = nodes[0]
    if (typeof n !== 'string') {
      if (n.tag === 'br' || trimLead(n.children, mark)) {
        nodes.shift()
        continue
      }
      return false
    }
    let t = n.trimStart()
    const m = t.match(/^[\[(]?([\p{L}\p{N}*†‡§¶]+)[\])]?\s*[.:)]?\s*/u)
    if (m && mark && m[1] === mark) t = t.slice(m[0].length)
    t = t.replace(/^[\s.:)\]–-]+/, '')
    if (t) {
      nodes[0] = t
      return false
    }
    nodes.shift()
  }
  return true
}

/** Texte de la note visée par l'appel `a`, ou null si la cible ne ressemble pas à une note. */
export function extractNote(
  a: Element,
  sure: boolean,
  target: Element | null,
  resolve: (href: string) => string,
): Note | null {
  if (!target) return null
  const blocks = noteBlocks(target)
  const full = blocks.map((b) => text(b)).join(' ')
  const mark = bare(text(a))
  if (!full || full.length > MAX_CHARS || blocks.some((b) => /^(H[1-6]|BODY|NAV)$/.test(tag(b)))) return null
  if (!sure && bare(full.match(LEADING_MARK)?.[1] ?? '') !== mark) return null
  const nodes: NoteNode[] = blocks.map((b) => ({ tag: 'div', children: toNodes(b, resolve) }))
  if (trimLead(nodes, mark)) return null
  let hidden = false
  for (let e: Element | null = target; e; e = e.parentElement)
    if (tag(e) === 'ASIDE' && /\b(end|foot|rear)?note\b/.test(kinds(e))) hidden = true
  return { title: /^\d/.test(mark) ? `Note ${mark}` : 'Note', nodes, hidden }
}
