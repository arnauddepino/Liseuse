// Lecture de la fiche d'un livre à partir des métadonnées foliate.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractMeta, isbnFrom } from '../src/meta.ts'

test('ISBN : formes courantes reconnues, faux numéros écartés', () => {
  assert.equal(isbnFrom('urn:isbn:978-2-07-036822-8'), '9782070368228')
  assert.equal(isbnFrom('9782070368228'), '9782070368228')
  assert.equal(isbnFrom({ scheme: 'ISBN', value: '2-07-036822-X' }), '9782070368228', 'ISBN-10 converti')
  assert.equal(isbnFrom('2070368227'), null, 'clé ISBN-10 fausse')
  assert.equal(isbnFrom('9782070368229'), null, 'clé de contrôle fausse')
  assert.equal(isbnFrom('urn:uuid:12345678-1234-1234-1234-123456789012'), null)
  assert.equal(isbnFrom(undefined), null)
})

test('fiche complète depuis les métadonnées EPUB', () => {
  const meta = extractMeta({
    identifier: 'urn:uuid:0000',
    altIdentifier: ['urn:isbn:9782070368228'],
    title: 'L’Étranger',
    subtitle: 'roman',
    language: ['fr'],
    publisher: [{ name: 'Gallimard' }],
    published: '1942-05-19',
    subject: [{ name: 'Roman' }, { name: { fr: 'Absurde' } }, { name: 'Roman' }],
    belongsTo: { series: [{ name: 'Folio', position: '2' }] },
    description: '<p>Aujourd’hui, maman est morte.&nbsp;Ou peut-être hier.</p>',
  })
  assert.deepEqual(meta, {
    isbn: '9782070368228',
    subtitle: 'roman',
    subjects: ['Roman', 'Absurde'],
    publisher: 'Gallimard',
    language: 'fr',
    published: '1942-05-19',
    series: 'Folio',
    seriesIndex: 2,
    description: 'Aujourd’hui, maman est morte. Ou peut-être hier.',
  })
})

test('sujets regroupés dans un seul champ : séparés', () => {
  assert.deepEqual(extractMeta({ subject: ['Philosophie; Morale, Éthique'] }).subjects, ['Philosophie', 'Morale', 'Éthique'])
})

test('métadonnées vides : fiche vide', () => {
  assert.deepEqual(extractMeta(undefined), {})
  assert.deepEqual(extractMeta({}), {})
})
