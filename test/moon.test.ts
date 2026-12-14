import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMrexpt, moonColor, keyOf, findPassage, searchOrder, titleKey } from '../src/library/moon.ts'

const rec = (id: number, chapter: number, pos: number, color: number, text: string, note = '', under = '0', strike = '0') =>
  ['#', id, 'Mon livre : un titre', '/sdcard/Books/Mon livre.epub', '/sdcard/books/mon livre.epub', chapter, 0, pos, text.length, color, 1795532901369, '', note, text, under, strike, 0].join('\n')

const FILE = ['591839', 'indent:false', 'trim:false', rec(68, 5, 23, 1996532479, 'Première phrase surlignée'), rec(71, 18, 1333, -28160, '« Juger, c’est ne pas comprendre. »<BR>André MALRAUX', 'ma note', '1'), ''].join('\n')

test('lecture d’un export Moon+ Reader', () => {
  const m = parseMrexpt(FILE)
  assert.equal(m.length, 2)
  assert.equal(m[0].title, 'Mon livre : un titre')
  assert.equal(m[0].chapter, 5)
  assert.equal(m[0].position, 23)
  assert.equal(m[1].text, '« Juger, c’est ne pas comprendre. »\nAndré MALRAUX')
  assert.equal(m[1].note, 'ma note')
  assert.equal(m[1].underline, true)
  assert.equal(m[0].underline, false)
})

test('couleurs Moon+ vers Lirr', () => {
  assert.equal(moonColor(1996532479), 'blue') // 0x77 00AAFF
  assert.equal(moonColor(-28160), 'yellow') // orangé
  assert.equal(moonColor(0xff00ff00), 'green')
  assert.equal(moonColor(0xffff4081 | 0), 'pink')
  assert.equal(moonColor(0xff9c27b0 | 0), 'purple')
})

test('passage retrouvé malgré espaces, retours à la ligne et apostrophes', () => {
  const hay = keyOf('Titre\n\n« Juger, c\'est ne pas comprendre. »\nAndré   MALRAUX\nSuite du texte.')
  const needle = keyOf('« Juger, c’est ne pas comprendre. »\nAndré MALRAUX')
  const r = findPassage(hay, needle)
  assert.ok(r)
  assert.equal(hay.slice(r![0], r![1]), needle)
})

test('occurrences multiples : la plus proche de la position Moon+', () => {
  const hay = keyOf('abc XX def ghi XX jkl mno XX pqr')
  const r1 = findPassage(hay, 'XX', 0)!
  const r3 = findPassage(hay, 'XX', 1)!
  assert.ok(r1[0] < r3[0])
  assert.equal(hay.indexOf('XX'), r1[0])
  assert.equal(hay.lastIndexOf('XX'), r3[0])
})

test('texte un peu différent (appel de note) : début et fin suffisent', () => {
  const book = keyOf('Nous sommes naturellement dotés d’un sens de l’autre afin de pouvoir décoder ses besoins : imaginer ce que pense autrui est une chance18. Cela nous permet de voir que nous sommes acceptés.')
  const moon = keyOf('Nous sommes naturellement dotés d’un sens de l’autre afin de pouvoir décoder ses besoins : imaginer ce que pense autrui est une chance. Cela nous permet de voir que nous sommes acceptés.')
  const r = findPassage(book, moon)
  assert.ok(r)
  assert.equal(r![0], 0)
  assert.equal(r![1], book.length)
})

test('ordre de recherche et titres', () => {
  assert.deepEqual(searchOrder(2, 6), [2, 3, 1, 4, 0, 5])
  assert.equal(titleKey('Imparfaits, libres et heureux'), titleKey('imparfaits libres ET heureux'))
  assert.equal(titleKey('L’estime de soi'), titleKey("L'estime de soi"))
})
