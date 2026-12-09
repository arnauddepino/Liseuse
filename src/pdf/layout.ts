// Texte d'un PDF remis en livre : lignes, paragraphes, chapitres, sans en-têtes ni numéros de page,
// et surlignages du PDF retrouvés dans ce texte. Module pur (testé à part) : il reçoit ce que
// pdf.js a extrait de chaque page.

export interface PdfItem {
  str: string
  x: number // gauche (points PDF)
  y: number // ligne de base, depuis le bas de la page
  w: number
  h: number // hauteur des caractères
}

export interface PdfPage {
  items: PdfItem[]
}

/** Surlignage du PDF : rectangles [x0, y0, x1, y1] (un par ligne surlignée). */
export interface PdfMark {
  page: number // index de page (0 = première)
  rects: [number, number, number, number][]
  color?: [number, number, number]
  note?: string
  date?: number
}

export interface Block {
  kind: 'p' | 'h'
  text: string
  /** Pages du PDF dans ce paragraphe : [rang du caractère où la page commence, index de la page]. */
  pages: [number, number][]
}

export interface Chapter {
  title: string
  blocks: Block[]
}

/** Position d'un surlignage dans le livre reconstruit. */
export interface MarkPlace {
  mark: PdfMark
  chapter: number
  start: { block: number; offset: number }
  end: { block: number; offset: number } // fin exclue
  text: string
  progress: number // 0..1, position dans le livre
  page: number // index de la page du PDF où commence le passage
}

interface Line {
  y: number
  x0: number
  x1: number
  h: number
  text: string
  src: number[] // pour chaque caractère : clé de la source (page, ligne, rang), -1 si ajouté
  xs: number[] // pour chaque caractère : position horizontale de son milieu
  page: number
}

const key = (page: number, line: number, pos: number) => page * 1e7 + line * 1e4 + pos

const mode = (xs: number[]) => {
  const count = new Map<number, number>()
  let best = xs[0] ?? 0
  for (const x of xs) {
    const n = (count.get(x) ?? 0) + 1
    count.set(x, n)
    if (n > (count.get(best) ?? 0)) best = x
  }
  return best
}

/** Lignes d'une page, de haut en bas, avec la source de chaque caractère. */
function pageLines(page: PdfPage, p: number): Line[] {
  const items = page.items.filter((it) => it.str.length > 0 && it.h > 0)
  const rows: { y: number; h: number; items: PdfItem[] }[] = []
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.find((r) => Math.abs(r.y - it.y) < Math.max(r.h, it.h) * 0.5)
    if (row) {
      row.items.push(it)
      row.h = Math.max(row.h, it.h)
    } else rows.push({ y: it.y, h: it.h, items: [it] })
  }
  rows.sort((a, b) => b.y - a.y)
  return rows.map((r, li) => {
    const its = r.items.sort((a, b) => a.x - b.x)
    let text = ''
    const src: number[] = []
    const xs: number[] = []
    let lastEnd = -Infinity
    for (const it of its) {
      // espace manquant entre deux morceaux séparés sur la ligne
      if (text && !/\s$/.test(text) && !/^\s/.test(it.str) && it.x - lastEnd > r.h * 0.15) {
        text += ' '
        src.push(-1)
        xs.push(-1)
      }
      for (let c = 0; c < it.str.length; c++) {
        src.push(key(p, li, text.length))
        // position horizontale du caractère, proportionnelle dans le morceau
        xs.push(it.x + (it.w * (c + 0.5)) / it.str.length)
        text += it.str[c]
      }
      lastEnd = Math.max(lastEnd, it.x + it.w)
    }
    const x0 = Math.min(...its.map((i) => i.x))
    const x1 = Math.max(...its.map((i) => i.x + i.w))
    return { y: r.y, x0, x1, h: r.h, text, src, xs, page: p }
  })
}

const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length

/** Page de texte (et non page de couverture, image ou bruit de reconnaissance de caractères). */
function isTextPage(lines: Line[]) {
  const all = lines.map((l) => l.text).join(' ')
  const visible = all.replace(/\s/g, '').length
  return letters(all) >= 40 && letters(all) / Math.max(1, visible) > 0.75
}

const normalizeRunning = (s: string) =>
  s
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Livre reconstruit à partir des pages du PDF.
 * `starts` : premières pages des chapitres (sommaire du PDF) avec leur titre ; sans sommaire,
 * le livre est découpé par tranches de 20 pages.
 */
export function buildBook(pages: PdfPage[], starts: { page: number; title: string }[], marks: PdfMark[] = []) {
  const lines = pages.map(pageLines)
  const textPage = lines.map(isTextPage)
  if (!textPage.some(Boolean)) throw new Error('Ce PDF ne contient pas de texte : c’est un scan sans reconnaissance de caractères.')

  // Corps du texte : la hauteur de caractères la plus fréquente
  const body = mode(lines.flat().flatMap((l) => Array(Math.min(80, l.text.length)).fill(Math.round(l.h))))

  // En-têtes et pieds de page : numéros de page, titres courants répétés en haut ou en bas
  const edgeCount = new Map<string, number>()
  for (let p = 0; p < lines.length; p++) {
    if (!textPage[p]) continue
    for (const l of [lines[p][0], lines[p][lines[p].length - 1]]) if (l) edgeCount.set(normalizeRunning(l.text), (edgeCount.get(normalizeRunning(l.text)) ?? 0) + 1)
  }
  const isRunning = (l: Line, p: number) => {
    const n = normalizeRunning(l.text)
    const edge = l === lines[p][0] || l === lines[p][lines[p].length - 1]
    return edge && (/^[#ivxlc\s.\-–]*$/.test(n) || (edgeCount.get(n) ?? 0) >= 3)
  }

  // Numéros de page imprimés (pied ou tête de page) : « p. 55 » ne correspond pas à la 55e page
  // du fichier (couverture, pages de garde). Les pages sans numéro le déduisent de leurs voisines.
  const printed: (number | undefined)[] = lines.map((ls) => {
    for (const l of [ls[0], ls[ls.length - 1]]) {
      const m = l && /^\s*[-–]?\s*(\d{1,4})\s*[-–]?\s*$/.exec(l.text)
      if (m) return Number(m[1])
    }
    // titre courant suivi ou précédé du numéro (« 72 LA VOLONTÉ DE CHANGER »)
    for (const l of [ls[0], ls[ls.length - 1]]) {
      const m = l && /^\s*(\d{1,4})\s+\D|\D\s+(\d{1,4})\s*$/.exec(l.text)
      if (m && (edgeCount.get(normalizeRunning(l.text)) ?? 0) >= 3) return Number(m[1] ?? m[2])
    }
    return undefined
  })
  const shift = mode(printed.map((n, p) => (n === undefined ? NaN : n - (p + 1))).filter((d) => !Number.isNaN(d)))
  const agree = printed.filter((n, p) => n !== undefined && n - (p + 1) === shift).length
  const pageLabels = pages.map((_, p) => {
    if (printed[p] !== undefined && printed[p]! - (p + 1) === shift) return String(printed[p])
    // numéro déduit, seulement si la numérotation est régulière et que la page en a un
    const n = p + 1 + shift
    return agree >= 3 && n >= 1 ? String(n) : String(p + 1)
  })

  // Marges par page (pages paires et impaires diffèrent souvent)
  const margins = lines.map((ls) => {
    const bodyLines = ls.filter((l) => Math.abs(l.h - body) <= body * 0.2)
    return {
      left: mode(bodyLines.map((l) => Math.round(l.x0))),
      // lignes justifiées : toutes finissent au même endroit ; la plus fréquente fait foi
      // (une ligne qui déborde un peu ne doit pas décaler la marge de toute la page)
      right: mode(bodyLines.filter((l) => l.text.length > 25).map((l) => Math.round(l.x1))) || Math.max(0, ...bodyLines.map((l) => l.x1)),
      gap: mode(bodyLines.slice(1).map((l, i) => Math.round(bodyLines[i].y - l.y)).filter((g) => g > 0)) || body * 1.2,
    }
  })

  // Chapitres
  const sorted = [...starts].filter((s) => s.page >= 0 && s.page < pages.length).sort((a, b) => a.page - b.page)
  const firstText = textPage.indexOf(true)
  const bounds: { page: number; title: string }[] = []
  if (sorted.length) {
    if (sorted[0].page > firstText) bounds.push({ page: firstText, title: 'Début' })
    for (const s of sorted) if (!bounds.length || bounds[bounds.length - 1].page !== s.page) bounds.push(s)
  } else for (let p = firstText; p < pages.length; p += 20) bounds.push({ page: p, title: `Pages ${p + 1} à ${Math.min(pages.length, p + 20)}` })

  const chapters: (Chapter & { src: number[][] })[] = []
  for (let c = 0; c < bounds.length; c++) {
    const from = bounds[c].page
    const to = c + 1 < bounds.length ? bounds[c + 1].page : pages.length
    const ch = { title: bounds[c].title.replace(/\s+/g, ' ').trim(), blocks: [] as Block[], src: [] as number[][] }
    let text = ''
    let src: number[] = []
    let kind: Block['kind'] = 'p'
    let prev: Line | null = null
    let paraLines = 0 // lignes déjà dans le paragraphe en cours
    let paraX = 0 // alignement à gauche des lignes du paragraphe (après la première)
    const flush = () => {
      paraLines = 0
      // espaces en trop : on les retire en gardant la correspondance avec les sources
      let t = ''
      const s: number[] = []
      for (let i = 0; i < text.length; i++) {
        const ch2 = text[i] === ' ' ? ' ' : text[i]
        if (/\s/.test(ch2) && (t === '' || /\s$/.test(t))) continue
        t += /\s/.test(ch2) ? ' ' : ch2
        s.push(src[i])
      }
      while (t.endsWith(' ')) {
        t = t.slice(0, -1)
        s.pop()
      }
      if (t) {
        // pages du PDF traversées par ce paragraphe
        const pagesIn: [number, number][] = []
        s.forEach((k, o) => {
          if (k < 0) return
          const pg = Math.floor(k / 1e7)
          if (!pagesIn.length || pagesIn[pagesIn.length - 1][1] !== pg) pagesIn.push([o, pg])
        })
        if (pagesIn.length) pagesIn[0][0] = 0
        ch.blocks.push({ kind, text: t, pages: pagesIn })
        ch.src.push(s)
      }
      text = ''
      src = []
      kind = 'p'
    }
    for (let p = from; p < to; p++) {
      if (!textPage[p]) continue
      const m = margins[p]
      for (const l of lines[p]) {
        if (isRunning(l, p)) continue
        // bruit de reconnaissance de caractères (« <J.) », « i:: », « � ») : ligne écartée
        const vis = l.text.replace(/\s/g, '').length
        if (letters(l.text) / Math.max(1, vis) < 0.5 || (letters(l.text) < 3 && /[^\p{L}\s]/u.test(l.text))) continue
        const heading = l.h > body * 1.25
        if (heading) {
          if (kind !== 'h' || (prev && prev.page !== l.page)) flush()
          kind = 'h'
          if (text) {
            text += ' '
            src.push(-1)
          }
          text += l.text
          src.push(...l.src)
          prev = l
          continue
        }
        if (kind === 'h') flush()
        let newPara = !text
        if (prev && text) {
          const pm = margins[prev.page]
          // alinéa : la ligne commence plus à droite que la précédente (sur une nouvelle page,
          // on compare à la marge) ; une citation en retrait garde le même retrait sur toutes
          // ses lignes et reste un seul paragraphe
          // en haut d'une nouvelle page, on compare à l'alignement du paragraphe en cours (une
          // citation en retrait qui continue garde son retrait) ou, à défaut, à la marge
          // (les pages paires et impaires n'ont souvent pas la même marge : on raisonne en retrait
          // par rapport à la marge de chaque page)
          const pm0 = margins[prev.page].left
          const quoteIndent = paraLines >= 2 && paraX > pm0 + body * 0.8 ? paraX - pm0 : 0
          const ref = prev.page === l.page ? prev.x0 : m.left + quoteIndent
          const indented = l.x0 > ref + body * 0.8 && l.x0 > m.left + body * 0.8
          // fin d'une citation en retrait : retour à la marge après plusieurs lignes en retrait
          const outdented = prev.page === l.page && paraLines >= 2 && paraX > m.left + body * 0.8 && l.x0 < paraX - body * 0.8
          const prevShort = pm.right - prev.x1 > body * 2.5
          const bigGap = prev.page === l.page && prev.y - l.y > m.gap * 1.7
          if (indented || outdented || bigGap || (prevShort && /[.!?»:…"”)]\s*$/.test(prev.text))) newPara = true
        }
        if (newPara) flush()
        if (text) {
          const pm = margins[prev!.page]
          const end = text.replace(/\s+$/, '')
          const gapRight = pm.right - prev!.x1
          const nextLower = /^\s*\p{Ll}/u.test(l.text)
          if (/[-­]$/.test(end) && nextLower && !/\s-$/.test(end)) {
            // coupure de mot avec trait d'union : on le retire
            const cut = text.length - (text.length - end.length) - 1
            text = text.slice(0, cut)
            src = src.slice(0, cut)
          } else if (/\p{L}$/u.test(end) && nextLower && gapRight >= prev!.h * 0.18 && gapRight <= prev!.h * 0.6) {
            // coupure de mot dont le trait d'union a disparu à l'extraction : la ligne s'arrête
            // un trait d'union avant la marge, et la suivante commence en minuscule
            text = end
            src = src.slice(0, end.length)
          } else {
            text += ' '
            src.push(-1)
          }
        }
        text += l.text.replace(/^\s+/, '')
        src.push(...l.src.slice(l.text.length - l.text.replace(/^\s+/, '').length))
        paraLines++
        if (paraLines === 2) paraX = l.x0
        prev = l
      }
    }
    flush()
    if (ch.blocks.length) chapters.push(ch)
  }

  // Position de chaque caractère source dans le livre, pour retrouver les surlignages
  const where = new Map<number, { chapter: number; block: number; offset: number }>()
  let total = 0
  const before: number[] = []
  chapters.forEach((ch, c) =>
    ch.src.forEach((s, b) => {
      before.push(total)
      s.forEach((k, o) => k >= 0 && where.set(k, { chapter: c, block: b, offset: o }))
      total += ch.blocks[b].text.length
    }),
  )
  const blockIndex = (c: number, b: number) => chapters.slice(0, c).reduce((n, ch) => n + ch.blocks.length, 0) + b

  const places: MarkPlace[] = []
  for (const mark of marks) {
    const found: { chapter: number; block: number; offset: number }[] = []
    for (const [x0, y0, x1, y1] of mark.rects) {
      lines[mark.page]?.forEach((l) => {
        const mid = l.y + l.h * 0.35 // milieu de la ligne
        if (mid < y0 - l.h * 0.2 || mid > y1 + l.h * 0.2) return
        l.src.forEach((k, c) => {
          if (k < 0 || l.xs[c] < x0 - 1 || l.xs[c] > x1 + 1) return
          const w = where.get(k)
          if (w) found.push(w)
        })
      })
    }
    if (!found.length) continue
    const order = (w: { chapter: number; block: number; offset: number }) => before[blockIndex(w.chapter, w.block)] + w.offset
    found.sort((a, b) => order(a) - order(b))
    const first = found[0]
    const last = found[found.length - 1]
    if (first.chapter !== last.chapter) continue // à cheval sur deux chapitres : rare, ignoré
    const ch = chapters[first.chapter]
    // bornes calées sur les mots : le rectangle du PDF déborde ou s'arrête souvent d'un caractère
    let so = first.offset
    let eo = last.offset + 1
    const st = ch.blocks[first.block].text
    const et = ch.blocks[last.block].text
    const word = /[\p{L}\p{N}'’-]/u
    while (so > 0 && word.test(st[so - 1]) && word.test(st[so])) so--
    while (so < st.length - 1 && /[\s.,;:!?)\]…]/.test(st[so])) so++
    if (so > 0 && word.test(st[so - 1]) && word.test(st[so])) while (so > 0 && word.test(st[so - 1])) so--
    while (eo < et.length && word.test(et[eo - 1]) && word.test(et[eo])) eo++
    while (eo > 1 && /\s/.test(et[eo - 1])) eo--
    places.push({
      mark,
      chapter: first.chapter,
      start: { block: first.block, offset: so },
      end: { block: last.block, offset: eo },
      text: '',
      progress: total ? (before[blockIndex(first.chapter, first.block)] + so) / total : 0,
      page: mark.page,
    })
  }
  places.sort((a, b) => a.progress - b.progress)

  // Deux surlignages bout à bout (un passage surligné de part et d'autre d'un changement de
  // page, en deux fois) n'en font qu'un
  const merged: MarkPlace[] = []
  for (const pl of places) {
    const last = merged[merged.length - 1]
    if (last && last.chapter === pl.chapter) {
      const ch = chapters[pl.chapter]
      const sameBlock = last.end.block === pl.start.block && pl.start.offset - last.end.offset <= 2 && pl.start.offset >= last.end.offset
      const nextBlock = pl.start.block === last.end.block + 1 && last.end.offset >= ch.blocks[last.end.block].text.length - 1 && pl.start.offset <= 1
      if (sameBlock || nextBlock) {
        last.end = pl.end
        if (!last.mark.note && pl.mark.note) last.mark = { ...last.mark, note: pl.mark.note }
        continue
      }
    }
    merged.push(pl)
  }
  for (const pl of merged) {
    const ch = chapters[pl.chapter]
    const parts: string[] = []
    for (let b = pl.start.block; b <= pl.end.block; b++) {
      const t = ch.blocks[b].text
      parts.push(t.slice(b === pl.start.block ? pl.start.offset : 0, b === pl.end.block ? pl.end.offset : t.length))
    }
    pl.text = parts.join('\n').trim()
  }

  return { chapters: chapters.map(({ title, blocks }) => ({ title, blocks })), marks: merged, pageLabels }
}
