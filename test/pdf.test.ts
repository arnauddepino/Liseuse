// Import des PDF : texte remis en livre, identité du livre, EPUB produit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { buildBook, type PdfItem, type PdfPage } from '../src/pdf/layout.ts'
import { fromFileName, isbnInText, parseBnfRecord } from '../src/pdf/identify.ts'
import { buildEpub, parsePages } from '../src/pdf/epub.ts'

// Page simulée : lignes de 13 pt, marge gauche 46, droite 310, interligne 13,5
const H = 13
const line = (y: number, text: string, opts: { x?: number; right?: number; h?: number } = {}): PdfItem => {
  const x = opts.x ?? 46
  const w = (opts.right ?? 310) - x
  return { str: text, x, y, w, h: opts.h ?? H }
}
const page = (lines: PdfItem[]): PdfPage => ({ items: lines })
let y = 0
const next = () => (y -= 13.5)
const top = () => (y = 560)

function demoPages() {
  top()
  const p1 = page([
    line(y, 'LA VOLONTÉ DE CHANGER', { x: 100, right: 260 }), // titre courant (répété en haut)
    line(next(), 'Premier paragraphe qui commence ici et qui', { x: 69 }),
    line(next(), 'continue sur la ligne suivante avec un mot cou', { right: 305.5 }), // coupure sans trait d'union
    line(next(), 'pé en deux. Puis la phrase finit ici.', { right: 200 }),
    line(next(), 'Second paragraphe avec un retrait de première', { x: 69 }),
    line(next(), 'ligne, qui se poursuit sur la page suivante et'),
    line(30, '12', { x: 170, right: 180 }), // numéro de page
  ])
  top()
  const p2 = page([
    line(y, 'LA VOLONTÉ DE CHANGER', { x: 100, right: 260 }),
    line(next(), 'se termine en haut de celle-ci.', { right: 190 }),
    line(next(), 'Une citation en retrait sur plusieurs lignes,', { x: 69, right: 290 }),
    line(next(), 'toutes alignées sur le même retrait, reste un', { x: 69, right: 290 }),
    line(next(), 'seul paragraphe.', { x: 69, right: 150 }),
    line(next(), 'Retour à la marge : nouveau paragraphe qui', {}),
    line(next(), 'termine le chapitre.', { right: 150 }),
    line(30, '13', { x: 170, right: 180 }),
  ])
  top()
  const p3 = page([
    line(y, 'LA VOLONTÉ DE CHANGER', { x: 100, right: 260 }),
    line(next(), 'CHAPITRE DEUX', { x: 90, right: 270, h: 20 }),
    line((y -= 23.5), 'Le deuxième chapitre commence avec du texte', { x: 69 }),
    line(next(), 'normal, et un trait d’union de coupure expli-'),
    line(next(), 'cite qui doit disparaître.', { right: 190 }),
    line(30, '14', { x: 170, right: 180 }),
  ])
  return [p1, p2, p3]
}

test('texte remis en paragraphes : coupures recollées, en-têtes et numéros de page retirés', () => {
  const { chapters } = buildBook(demoPages(), [
    { page: 0, title: 'Chapitre un' },
    { page: 2, title: 'Chapitre deux' },
  ])
  assert.deepEqual(chapters.map((c) => c.title), ['Chapitre un', 'Chapitre deux'])
  assert.deepEqual(chapters[0].blocks.map((b) => b.text), [
    'Premier paragraphe qui commence ici et qui continue sur la ligne suivante avec un mot coupé en deux. Puis la phrase finit ici.',
    'Second paragraphe avec un retrait de première ligne, qui se poursuit sur la page suivante et se termine en haut de celle-ci.',
    'Une citation en retrait sur plusieurs lignes, toutes alignées sur le même retrait, reste un seul paragraphe.',
    'Retour à la marge : nouveau paragraphe qui termine le chapitre.',
  ])
  assert.deepEqual(chapters[1].blocks.map(({ kind, text }) => ({ kind, text })), [
    { kind: 'h', text: 'CHAPITRE DEUX' },
    { kind: 'p', text: 'Le deuxième chapitre commence avec du texte normal, et un trait d’union de coupure explicite qui doit disparaître.' },
  ])
})

test('chaque paragraphe sait de quelles pages il vient, avec le numéro imprimé', () => {
  const { chapters, pageLabels } = buildBook(demoPages(), [{ page: 0, title: 'Un' }])
  // pieds de page « 12 », « 13 », « 14 » : la première page du fichier porte le numéro 12
  assert.deepEqual(pageLabels, ['12', '13', '14'])
  const second = chapters[0].blocks[1]
  assert.equal(second.pages.length, 2, 'paragraphe à cheval sur deux pages')
  assert.deepEqual(second.pages[0], [0, 0])
  assert.equal(second.pages[1][1], 1)
  assert.ok(second.text.slice(second.pages[1][0]).startsWith('se termine en haut'))
})

test('surlignage du PDF retrouvé dans le texte, bornes calées sur les mots', () => {
  const pages = demoPages()
  // rectangle qui couvre « ligne suivante avec un mot cou » sur la 3e ligne de la page 1, en
  // débordant d'un caractère à gauche, puis le début de la ligne suivante
  const y3 = 560 - 13.5 * 2
  const y4 = 560 - 13.5 * 3
  const { marks, chapters } = buildBook(pages, [{ page: 0, title: 'Un' }], [
    { page: 0, rects: [[150, y3 - 3, 305.5, y3 + 10], [46, y4 - 3, 90, y4 + 10]], color: [0, 170, 255] },
  ])
  assert.equal(marks.length, 1)
  const m = marks[0]
  assert.equal(m.chapter, 0)
  const block = chapters[0].blocks[m.start.block].text
  assert.equal(block.slice(m.start.offset, m.end.offset), m.text)
  assert.match(m.text, /^\S.*coupé/)
  assert.ok(!/^\s|\s$/.test(m.text))
})

test('PDF sans texte (scan non reconnu) : message clair', () => {
  assert.throws(() => buildBook([page([]), page([line(500, '<J.) i:: rf)')])], []), /scan sans reconnaissance/)
})

test('ISBN : dans le texte du livre, sinon dans le nom du fichier', () => {
  assert.equal(isbnInText('© éditions divergences, 2021\nISBN: 979-10-97088-41-5\nDépôt légal'), '9791097088415')
  assert.equal(isbnInText('Aucun numéro ici 1234567890123'), null)
  const n = fromFileName("La volonté de changer - les hommes, la masculinité et -- Bell Hooks, Gloria Watkins -- Paris, 2021 -- Éditions divergences -- isbn13 9781097088416 -- 3bb0399287e8 -- Anna’s Archive.pdf")
  assert.equal(n.title, 'La volonté de changer : les hommes, la masculinité et')
  assert.deepEqual(n.authors, ['Bell Hooks'])
  assert.equal(fromFileName('Albert Camus - L’Étranger.pdf').title, 'L’Étranger')
  assert.deepEqual(fromFileName('rapport_annuel_2024.pdf'), { title: 'rapport annuel 2024', authors: [], isbn: undefined })
})

test('notice BnF : titre, sous-titre, autrice (pas les traducteurs), éditeur, année, sujets', () => {
  const xml = readFileSync(new URL('./fixtures/bnf-volonte-de-changer.xml', import.meta.url), 'utf8')
  const id = parseBnfRecord(xml, '9791097088415')!
  assert.equal(id.title, 'La volonté de changer')
  assert.equal(id.subtitle, "les hommes, la masculinité et l'amour")
  assert.deepEqual(id.authors, ['bell hooks'])
  assert.equal(id.publisher, 'Éditions Divergences')
  assert.equal(id.date, '2021')
  assert.deepEqual(id.subjects, ['Patriarcat (sociologie)', 'Masculinité -- Société', 'Hommes féministes'])
  assert.equal(parseBnfRecord('<r><numberOfRecords>0</numberOfRecords></r>', 'x'), null)
})

test('EPUB : valide, et identique d’une conversion à l’autre (même livre, même identifiant)', () => {
  const { chapters } = buildBook(demoPages(), [{ page: 0, title: 'Un' }])
  const info = { id: 'urn:isbn:9791097088415', title: 'Titre & co', authors: ['bell hooks'], language: 'fr', subjects: ['Masculinité'] }
  const a = buildEpub(chapters, info)
  const b = buildEpub(chapters, info)
  assert.deepEqual(a, b)
  const files = unzipSync(a)
  assert.equal(Object.keys(files)[0], 'mimetype')
  assert.equal(strFromU8(files.mimetype), 'application/epub+zip')
  const opf = strFromU8(files['OEBPS/content.opf'])
  assert.ok(opf.includes('<dc:title id="t1">Titre &amp; co</dc:title>'))
  assert.ok(opf.includes('<dc:identifier id="uid">urn:isbn:9791097088415</dc:identifier>'))
  assert.ok(strFromU8(files['OEBPS/c001.xhtml']).includes('<p id="b1" data-pages="0:0:1">Premier paragraphe'))
  const labelled = strFromU8(unzipSync(buildEpub(chapters, info, ['12', '13', '14']))['OEBPS/c001.xhtml'])
  assert.match(labelled, /<p id="b2" data-pages="0:0:12 \d+:1:13">Second paragraphe/)
})

test('attribut des pages relu tel qu’écrit', () => {
  assert.deepEqual(parsePages('0:56:55 336:57:56'), [[0, 56, '55'], [336, 57, '56']])
  assert.deepEqual(parsePages(null), [])
})
