// Régression : une page tournée sur un appareil en retard ne doit pas annuler « Terminé »
// ni une suppression faits plus tôt sur un autre appareil.
import 'fake-indexeddb/auto'
import { test } from 'node:test'
import assert from 'node:assert/strict'

;(globalThis as any).window = new EventTarget()

const { Books, db } = await import('../src/db.ts')
const { mergeBook } = await import('../server/merge.js')

const base = {
  id: '0123456789abcdef',
  title: 'Livre',
  author: 'Auteur',
  format: 'epub',
  size: 1,
  addedAt: 1,
  updatedAt: 1000,
  lastReadAt: 0,
  progress: 0,
}

test('savePosition ne change pas la date des informations générales', async () => {
  await (await db()).put('books', { ...base })
  await Books.savePosition(base.id, 'epubcfi(/6/4!/4/2)', 0.2)
  const rec = (await Books.get(base.id))!
  assert.equal(rec.updatedAt, 1000)
  assert.equal(rec.cfi, 'epubcfi(/6/4!/4/2)')
  assert.ok((rec.positionAt ?? 0) > 1000)
})

test('« Terminé » posé sur A survit à une page tournée ensuite sur B', async () => {
  // B n'a pas encore reçu le changement de A
  await (await db()).put('books', { ...base })
  const finishedOnA = { ...base, finished: true, updatedAt: Date.now() }
  await new Promise((r) => setTimeout(r, 5))
  await Books.savePosition(base.id, 'epubcfi(/6/6!/4/2)', 0.3) // B lit
  const onB = (await Books.get(base.id))!
  for (const merged of [mergeBook(finishedOnA, onB), mergeBook(onB, finishedOnA)]) {
    assert.equal(merged.finished, true, 'le statut Terminé de A est conservé')
    assert.equal(merged.cfi, 'epubcfi(/6/6!/4/2)', 'la position la plus récente (B) est conservée')
  }
})

test('un livre supprimé sur A ne revient pas parce que B a tourné une page', async () => {
  await (await db()).put('books', { ...base })
  const deletedOnA = { ...base, deleted: true, updatedAt: Date.now() }
  await new Promise((r) => setTimeout(r, 5))
  await Books.savePosition(base.id, 'epubcfi(/6/8!/4/2)', 0.4)
  const onB = (await Books.get(base.id))!
  assert.equal(mergeBook(deletedOnA, onB).deleted, true)
  assert.equal(mergeBook(onB, deletedOnA).deleted, true)
})
