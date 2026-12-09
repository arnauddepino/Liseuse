// Fabrication d'un EPUB à partir d'un livre reconstruit (texte du PDF). Déterministe : le même PDF
// donne le même fichier, donc le même identifiant de livre, d'un appareil à l'autre.

import { strToU8, zipSync } from 'fflate'
import type { Chapter } from './layout.ts'

export interface EpubInfo {
  id: string // identifiant unique (ISBN ou empreinte du PDF)
  title: string
  subtitle?: string
  authors: string[]
  language: string
  publisher?: string
  date?: string
  subjects?: string[]
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// caractères interdits en XML (bruit de reconnaissance de caractères)
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f�￾￿]/g, '')

export const chapterFile = (i: number) => `c${String(i + 1).padStart(3, '0')}.xhtml`
/** Identifiant d'un paragraphe dans son chapitre (pour retrouver les surlignages). */
export const blockId = (b: number) => `b${b + 1}`

/**
 * Pages du PDF d'origine d'un paragraphe, en attribut (sans toucher au texte, donc sans changer
 * les positions des surlignages) : « rang:index:numéro imprimé », séparés par des espaces.
 */
export const pagesAttr = (pages: [number, number][], labels: string[]) => pages.map(([o, p]) => `${o}:${p}:${labels[p] ?? p + 1}`).join(' ')

/** Lit l'attribut data-pages : [rang, index de page, numéro imprimé][]. */
export function parsePages(attr: string | null | undefined): [number, number, string][] {
  return (attr ?? '')
    .split(' ')
    .filter(Boolean)
    .map((x) => {
      const [o, p, label] = x.split(':')
      return [Number(o), Number(p), label ?? String(Number(p) + 1)] as [number, number, string]
    })
}

function chapterXhtml(ch: Chapter, lang: string, labels: string[]) {
  const body = ch.blocks
    .map((b, i) => {
      const tag = b.kind === 'h' ? 'h2' : 'p'
      const pages = b.pages?.length ? ` data-pages="${pagesAttr(b.pages, labels)}"` : ''
      return `<${tag} id="${blockId(i)}"${pages}>${esc(clean(b.text))}</${tag}>`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>${esc(clean(ch.title))}</title><link rel="stylesheet" href="style.css"/></head>
<body>
${body}
</body>
</html>
`
}

export function buildEpub(chapters: Chapter[], info: EpubInfo, pageLabels: string[] = []): Uint8Array {
  const lang = info.language || 'fr'
  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {}
  const add = (path: string, text: string, level: 0 | 6 = 6) => (files[path] = [strToU8(text), { level }])

  add('mimetype', 'application/epub+zip', 0) // en premier, non compressé : exigé par la norme
  add(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`,
  )
  const meta = [
    `<dc:identifier id="uid">${esc(info.id)}</dc:identifier>`,
    `<dc:title id="t1">${esc(info.title)}</dc:title>`,
    `<meta refines="#t1" property="title-type">main</meta>`,
    ...(info.subtitle ? [`<dc:title id="t2">${esc(info.subtitle)}</dc:title>`, `<meta refines="#t2" property="title-type">subtitle</meta>`] : []),
    ...info.authors.map((a) => `<dc:creator>${esc(a)}</dc:creator>`),
    `<dc:language>${esc(lang)}</dc:language>`,
    ...(info.publisher ? [`<dc:publisher>${esc(info.publisher)}</dc:publisher>`] : []),
    ...(info.date ? [`<dc:date>${esc(info.date)}</dc:date>`] : []),
    ...(info.subjects ?? []).map((s) => `<dc:subject>${esc(s)}</dc:subject>`),
    `<dc:source>Converti depuis un PDF par Lirr</dc:source>`,
    `<meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>`,
  ]
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="css" href="style.css" media-type="text/css"/>`,
    ...chapters.map((_, i) => `<item id="c${i + 1}" href="${chapterFile(i)}" media-type="application/xhtml+xml"/>`),
  ]
  const spine = chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`)
  add(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${meta.join('\n')}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine>
${spine.join('\n')}
</spine>
</package>
`,
  )
  add(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>Sommaire</title></head>
<body><nav epub:type="toc"><h1>Sommaire</h1><ol>
${chapters.map((c, i) => `<li><a href="${chapterFile(i)}">${esc(clean(c.title))}</a></li>`).join('\n')}
</ol></nav></body>
</html>
`,
  )
  add('OEBPS/style.css', 'p { text-indent: 1.2em; margin: 0 0 0.3em; text-align: justify; }\nh2 { text-align: center; margin: 1.5em 0 1em; }\n')
  chapters.forEach((c, i) => add(`OEBPS/${chapterFile(i)}`, chapterXhtml(c, lang, pageLabels)))
  // date fixe : sans elle, deux conversions du même PDF donneraient deux fichiers différents
  return zipSync(files, { mtime: new Date('2000-01-01T00:00:00Z') })
}
