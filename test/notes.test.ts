// Les appels de note ne doivent pas être lus par la voix (« un mot étrange douze »),
// mais les exposants qui font partie du texte (« 1er », « XIXe », « m² ») le restent.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { isNote } = await import('../src/audio/extract.ts')

type El = {
  tagName: string
  textContent: string
  parentElement: El | null
  attrs?: Record<string, string>
  children?: El[]
}

function el(tagName: string, textContent: string, attrs: Record<string, string> = {}, children: El[] = []): El {
  const e: El = { tagName, textContent, parentElement: null, attrs, children }
  for (const c of children) c.parentElement = e
  return e
}

const wrap = (e: El) => ({
  tagName: e.tagName,
  textContent: e.textContent,
  get parentElement() {
    return e.parentElement ? wrap(e.parentElement) : null
  },
  getAttribute: (n: string) => e.attrs?.[n] ?? null,
  querySelector: (sel: string) => (sel === 'a[href]' ? (e.children ?? []).find((c) => c.tagName === 'a' && c.attrs?.href) ?? null : null),
})

test('appel de note EPUB 3 (epub:type="noteref")', () => {
  assert.ok(isNote(wrap(el('a', '12', { 'epub:type': 'noteref', href: '#n12' }))))
})

test('appel de note marqué par son rôle (doc-noteref)', () => {
  assert.ok(isNote(wrap(el('a', '3', { role: 'doc-noteref', href: 'notes.xhtml#n3' }))))
})

test('exposant numérique dans un lien, sans marquage sémantique', () => {
  const sup = el('sup', '12')
  el('a', '12', { href: '#n12' }, [sup])
  assert.ok(isNote(wrap(sup)))
})

test('exposant qui contient le lien', () => {
  assert.ok(isNote(wrap(el('sup', '[4]', {}, [el('a', '[4]', { href: '#n4' })]))))
})

test('lien « [12] » ou « * » vers une note, sans exposant', () => {
  assert.ok(isNote(wrap(el('a', '[12]', { href: '#ftn12' }))))
  assert.ok(isNote(wrap(el('a', '*', { href: '#etoile' }))))
})

test('note insérée dans le texte (aside epub:type="footnote")', () => {
  assert.ok(isNote(wrap(el('aside', 'Voir à ce sujet…', { 'epub:type': 'footnote' }))))
})

test('les exposants du texte restent lus : 1er, XIXe, m²', () => {
  assert.equal(isNote(wrap(el('sup', 'er'))), false)
  assert.equal(isNote(wrap(el('sup', 'e'))), false)
  assert.equal(isNote(wrap(el('sup', '2'))), false) // m² : exposant sans lien
})

test('un vrai lien textuel reste lu', () => {
  assert.equal(isNote(wrap(el('a', 'chapitre 3', { href: 'ch3.xhtml' }))), false)
})
