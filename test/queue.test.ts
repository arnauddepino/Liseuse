import test from 'node:test'
import assert from 'node:assert/strict'
import { existingLabel, generationQueue } from '../src/audio/queue.ts'

const st = (state: string, jobCreatedAt: number, queuedAt?: number) => ({ state, jobCreatedAt, queuedAt, total: 3, done: 0, sections: [], indexes: [] }) as never
const name = (v: string) => ({ helene: 'Hélène', lilou: 'Lilou', maelys: 'Maëlys' })[v] ?? v

test("file d'attente : la voix en cours d'abord, puis l'ordre des demandes", () => {
  const s = { lilou: st('queued', 30), coralie: st('queued', 40), helene: st('running', 50), maelys: st('done', 1), ninon: st('queued', 10, 60) }
  assert.deepEqual(generationQueue(s), ['helene', 'lilou', 'coralie', 'ninon'])
})

test("confirmation : dit ce qui existe déjà", () => {
  assert.equal(existingLabel({ helene: st('running', 1) }, ['helene'], name), 'La voix Hélène est déjà en génération.')
  assert.equal(existingLabel({ helene: st('running', 1), lilou: st('queued', 2) }, ['lilou', 'helene'], name), 'Les voix Hélène et Lilou sont déjà en génération ou en attente.')
  assert.equal(existingLabel({ helene: st('done', 1) }, ['helene'], name), "L'audio de ce livre existe déjà avec la voix Hélène.")
})
