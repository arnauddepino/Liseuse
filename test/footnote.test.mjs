// Notes de bas de page affichées sur place : formes courantes dans les EPUB français.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHTML } from 'linkedom'

const { extractNote, isBacklink, noteRef } = await import('../src/reader/footnote.ts')

const page = (html) => parseHTML(`<html><body>${html}</body></html>`).document
const flat = (n) => (typeof n === 'string' ? n : n.children.map(flat).join(''))
const read = (note) => note && note.nodes.map(flat).map((t) => t.replace(/\s+/g, ' ').trim()).join(' | ')
/** Touche le lien `sel` et renvoie la note trouvée (null : le lien est suivi). */
function tap(html, sel = 'a.r') {
  const doc = page(html)
  const a = doc.querySelector(sel)
  const kind = noteRef(a, () => false)
  return kind && extractNote(a, kind === 'sure', doc.getElementById(a.getAttribute('href').slice(1)), (h) => h)
}

test('note classique : numéro et lien de retour retirés, titre avec le numéro', () => {
  const n = tap('<p>Un mot<sup><a class="r" id="r1" href="#n1">1</a></sup>.</p><p id="n1"><a href="#r1">1</a>. Voir <i>Le Titre</i>.</p>')
  assert.equal(n.title, 'Note 1')
  assert.equal(read(n), 'Voir Le Titre.')
})

test('ancre dans le lien de retour, crochets, flèche de retour', () => {
  assert.equal(read(tap('<p>Un mot<a class="r" id="r" href="#n">[12]</a></p><p><a id="n" href="#r">[12]</a> Texte. <a href="#r">↩</a></p>')), 'Texte.')
})

test('EPUB 3 : encadré masqué, sans bouton « Ouvrir dans le livre »', () => {
  const n = tap('<p>Un mot<a class="r" epub:type="noteref" href="#n">*</a></p><aside epub:type="footnote" id="n"><p>* Texte masqué.</p></aside>')
  assert.equal(n.hidden, true)
  assert.equal(n.title, 'Note')
  assert.equal(read(n), 'Texte masqué.')
})

test('ancre vide placée avant la note', () => {
  assert.equal(read(tap('<p>Mot<sup><a class="r" href="#n">3</a></sup></p><a id="n"></a><p>3. Suite.</p>')), 'Suite.')
})

test('note en plusieurs paragraphes, bornée par la note suivante', () => {
  const html = '<p>Mot<sup><a class="r" href="#n1">1</a></sup> et<sup><a class="s" href="#n2">2</a></sup></p><p id="n1">1. Début.</p><p>Suite.</p><p id="n2">2. Autre.</p><p>Texte étranger.</p>'
  assert.equal(read(tap(html)), 'Début. | Suite.')
  assert.equal(read(tap(html, 'a.s')), 'Autre.')
})

test('le texte qui commence par une année ou un nombre est gardé', () => {
  assert.equal(read(tap('<p>Mot<sup><a class="r" href="#n">1</a></sup></p><ol><li id="n">1998, date de parution.</li></ol>')), '1998, date de parution.')
})

test('ce qui n\'est pas une note suit le lien', () => {
  assert.equal(tap('<p>Voir <a class="r" href="#c">le chapitre 2</a></p><h2 id="c">2. Titre</h2>'), null)
  assert.equal(tap('<p>Index : <a class="r" href="#p">45</a></p><p id="p">Un paragraphe ordinaire du livre.</p>'), null)
  assert.equal(tap('<p>Mot<sup><a class="r" href="#absente">1</a></sup></p>'), null)
  assert.equal(tap(`<p>Mot<sup><a class="r" href="#n">1</a></sup></p><section id="n"><p>${'mot '.repeat(1000)}</p></section>`), null)
})

test('le numéro en tête de note est un lien de retour, pas un appel', () => {
  const doc = page('<p id="n"><sup><a href="#r">1</a></sup> Texte de la note.</p>')
  assert.ok(isBacklink(doc.querySelector('a')))
  assert.equal(noteRef(doc.querySelector('a'), () => false), null)
})
