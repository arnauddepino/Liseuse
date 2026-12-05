// Serveur de synchro, lancé pour de vrai dans un dossier temporaire.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18090 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const SECRET = 'test-secret-0123456789abcdef'
const DATA = mkdtempSync(join(tmpdir(), 'lirr-'))
const BOOK = '0123456789abcdef'
let proc

const call = (path, body, method = 'POST') =>
  fetch(URL_ + path, {
    method,
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })

before(async () => {
  proc = spawn(process.execPath, ['server/server.js'], {
    env: { ...process.env, SYNC_SECRET: SECRET, DATA_DIR: DATA, PORT: String(PORT) },
    stdio: 'ignore',
  })
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${URL_}/api/health`)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('serveur non démarré')
})
after(() => proc?.kill())

test('clé incorrecte refusée', async () => {
  const r = await fetch(`${URL_}/api/sync`, { method: 'POST', headers: { Authorization: 'Bearer faux' }, body: '{}' })
  assert.equal(r.status, 401)
})

test('fusion : Terminé (A) et position plus récente (B) sont tous deux conservés', async () => {
  const rec = { id: BOOK, title: 'T', author: '', format: 'epub', size: 1, addedAt: 1, lastReadAt: 0, progress: 0 }
  await call('/api/sync', { since: 0, books: [{ ...rec, updatedAt: 100, finished: true }] })
  const r = await call('/api/sync', { since: 0, books: [{ ...rec, updatedAt: 50, cfi: 'x', progress: 0.5, positionAt: 200 }] })
  const b = (await r.json()).books.find((x) => x.id === BOOK)
  assert.equal(b.finished, true)
  assert.equal(b.cfi, 'x')
})

test('fichier abîmé refusé', async () => {
  const r = await call(`/api/files/${BOOK}`, 'pas le bon contenu', 'PUT')
  assert.equal(r.status, 400)
})

test("relancer la génération après une erreur reprend au lieu d'effacer les chapitres prêts", async () => {
  const sections = [0, 1, 2].map((index) => ({ index, units: [{ c: `c${index}`, t: `Phrase ${index}.` }] }))
  assert.equal((await call(`/api/audio/${BOOK}/helene`, { start: 0, sections })).status, 202)
  const dir = join(DATA, 'audio', BOOK, 'helene')
  const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'))
  // le générateur a fait deux chapitres puis a échoué
  const failed = { jobCreatedAt: job.createdAt, state: 'error', error: 'panne', total: 3, done: 2, sections: [{ index: 0, duration: 1 }, { index: 1, duration: 1 }] }
  writeFileSync(join(dir, 'status.json'), JSON.stringify(failed))

  await new Promise((r) => setTimeout(r, 5))
  await call(`/api/audio/${BOOK}/helene`, { start: 1, sections }) // bouton « Relancer la génération »
  const job2 = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'))
  const st2 = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8'))
  assert.equal(job2.createdAt, job.createdAt, 'même demande : le générateur garde ses chapitres')
  assert.equal(st2.state, 'queued')
  assert.equal(st2.sections.length, 2)
  assert.equal(JSON.parse(readFileSync(join(dir, 'priority.json'), 'utf8')).start, 1)

  // texte différent (nouvelle version de l'appli) : vraie nouvelle demande
  await new Promise((r) => setTimeout(r, 5))
  await call(`/api/audio/${BOOK}/helene`, { start: 0, sections: sections.slice(0, 2) })
  assert.notEqual(JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')).createdAt, job.createdAt)
})

test('extraits de voix : liste et fichier', async () => {
  const empty = await (await call('/api/previews', undefined, 'GET')).json()
  assert.deepEqual(empty.voices, {})
  assert.equal((await call('/api/previews/helene.m4a', undefined, 'GET')).status, 404)
  mkdirSync(join(DATA, 'previews'), { recursive: true })
  writeFileSync(join(DATA, 'previews', 'helene.m4a'), 'audio')
  const list = await (await call('/api/previews', undefined, 'GET')).json()
  assert.ok(list.voices.helene > 0)
  const r = await call('/api/previews/helene.m4a', undefined, 'GET')
  assert.equal(r.status, 200)
  assert.equal(await r.text(), 'audio')
  assert.equal((await fetch(`${URL_}/api/previews`)).status, 401, 'clé exigée')
})
