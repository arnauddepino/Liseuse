// Fiche du livre (ISBN, sujets…) et couverture stockées sur le serveur.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 20000 + Math.floor(Math.random() * 800)
const URL_ = `http://127.0.0.1:${PORT}`
const ADMIN = 'cle-admin-0123456789abcdef'
const DATA = mkdtempSync(join(tmpdir(), 'lirr-meta-'))
let proc

const call = (key, path, body, method = 'POST') =>
  fetch(URL_ + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  })
const sync = async (key, body = {}) => (await call(key, '/api/sync', { since: 0, ...body })).json()
const bytes = (txt) => new TextEncoder().encode(txt)
const idOf = (b) => createHash('sha1').update(b).digest('hex').slice(0, 16)
const rec = (id, extra = {}) => ({ id, title: 'Livre', author: 'X', format: 'epub', size: 3, addedAt: 1, updatedAt: Date.now(), lastReadAt: 0, progress: 0, ...extra })
// une « image » JPEG minimale : seuls les premiers octets comptent pour le serveur
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const JPEG2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9])

before(async () => {
  proc = spawn(process.execPath, ['server/server.js'], { env: { ...process.env, SYNC_SECRET: ADMIN, DATA_DIR: DATA, PORT: String(PORT) }, stdio: 'ignore' })
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${URL_}/api/health`)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('serveur non démarré')
})
after(() => proc?.kill())

let marie, paul
const SHARED = bytes('livre partagé avec fiche')
const PRIVATE = bytes('livre privé avec fiche')

test('préparation : deux lecteurs, un livre partagé et un livre privé', async () => {
  marie = (await (await call(ADMIN, '/api/users', { name: 'Marie' })).json()).key
  paul = (await (await call(ADMIN, '/api/users', { name: 'Paul' })).json()).key
  await sync(marie, { books: [rec(idOf(SHARED)), rec(idOf(PRIVATE), { shared: false })] })
  const r = await sync(marie)
  assert.equal(r.catalog.find((e) => e.id === idOf(SHARED)).meta, undefined, 'pas encore de fiche')
})

test('la couverture est envoyée puis visible par la famille', async () => {
  const id = idOf(SHARED)
  assert.equal((await call(marie, `/api/covers/${id}`, bytes('pas une image'), 'PUT')).status, 400)
  const put = await (await call(marie, `/api/covers/${id}`, JPEG, 'PUT')).json()
  assert.ok(put.cover > 0)
  const r = await call(paul, `/api/covers/${id}`, undefined, 'GET')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), JPEG)
  // même image renvoyée : la version ne change pas (les appareils ne la retéléchargent pas)
  const again = await (await call(marie, `/api/covers/${id}`, JPEG, 'PUT')).json()
  assert.equal(again.cover, put.cover)
  await new Promise((r) => setTimeout(r, 5))
  const changed = await (await call(marie, `/api/covers/${id}`, JPEG2, 'PUT')).json()
  assert.ok(changed.cover > put.cover)
})

test('la fiche est nettoyée, et le résumé reste hors du catalogue', async () => {
  const id = idOf(SHARED)
  const meta = {
    isbn: '9782070368228',
    subjects: ['Roman', '<b>Philosophie</b>', ''],
    publisher: 'Gallimard',
    language: 'fr',
    description: 'Un long résumé.',
    series: 'Folio',
    seriesIndex: 3,
    inconnu: 'ignoré',
  }
  assert.equal((await call(paul, `/api/meta/${id}`, meta, 'PUT')).status, 200)
  const entry = (await sync(marie)).catalog.find((e) => e.id === id)
  assert.deepEqual(entry.meta, { isbn: '9782070368228', subjects: ['Roman', 'Philosophie'], publisher: 'Gallimard', language: 'fr', series: 'Folio', seriesIndex: 3 })
  assert.ok(entry.cover > 0)
  const full = await (await call(marie, `/api/meta/${id}`, undefined, 'GET')).json()
  assert.equal(full.meta.description, 'Un long résumé.')
  assert.equal(full.meta.inconnu, undefined)
})

test('ISBN invalide refusé, livre sans couverture marqué 0', async () => {
  const id = idOf(PRIVATE)
  await call(marie, `/api/meta/${id}`, { isbn: '12345', publisher: 'P' }, 'PUT')
  const entry = (await sync(marie)).catalog.find((e) => e.id === id)
  assert.deepEqual(entry.meta, { publisher: 'P' })
  assert.equal(entry.cover, 0)
})

test("un livre privé : ni fiche ni couverture pour les autres", async () => {
  const id = idOf(PRIVATE)
  assert.equal((await call(paul, `/api/meta/${id}`, undefined, 'GET')).status, 404)
  assert.equal((await call(paul, `/api/covers/${id}`, JPEG, 'PUT')).status, 404)
  assert.equal((await call(paul, `/api/meta/${id}`, { publisher: 'pirate' }, 'PUT')).status, 404)
})

test('livre effacé pour tous : la couverture disparaît du serveur', async () => {
  const id = idOf(SHARED)
  assert.ok(existsSync(join(DATA, 'covers', id)))
  assert.equal((await call(ADMIN, `/api/catalog/${id}`, undefined, 'DELETE')).status, 200)
  assert.ok(!existsSync(join(DATA, 'covers', id)))
  assert.equal((await call(marie, `/api/covers/${id}`, undefined, 'GET')).status, 404)
})

test("PDF d'origine : envoyé, lu par plages d'octets, effacé avec le livre", async () => {
  const BOOK = bytes('livre converti depuis un pdf')
  const id = idOf(BOOK)
  await sync(marie, { books: [rec(id)] })
  assert.equal((await call(marie, `/api/originals/${id}`, bytes('pas un pdf'), 'PUT')).status, 400)
  const pdf = bytes('%PDF-1.7\n' + 'x'.repeat(5000) + '\n%%EOF')
  assert.equal((await call(marie, `/api/originals/${id}`, pdf, 'PUT')).status, 200)
  const entry = (await sync(paul)).catalog.find((e) => e.id === id)
  assert.deepEqual(entry.original, { format: 'pdf', size: pdf.length })
  // la famille lit le PDF par morceaux
  const part = await fetch(`${URL_}/api/originals/${id}`, { headers: { Authorization: `Bearer ${paul}`, Range: 'bytes=0-7' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), `bytes 0-7/${pdf.length}`)
  assert.equal(await part.text(), '%PDF-1.7')
  const tail = await fetch(`${URL_}/api/originals/${id}`, { headers: { Authorization: `Bearer ${paul}`, Range: 'bytes=-5' } })
  assert.equal(await tail.text(), '%%EOF')
  const whole = await fetch(`${URL_}/api/originals/${id}`, { headers: { Authorization: `Bearer ${paul}` } })
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  assert.equal((await whole.arrayBuffer()).byteLength, pdf.length)
  const bad = await fetch(`${URL_}/api/originals/${id}`, { headers: { Authorization: `Bearer ${paul}`, Range: `bytes=${pdf.length + 10}-` } })
  assert.equal(bad.status, 416)
  assert.equal((await call(ADMIN, `/api/catalog/${id}`, undefined, 'DELETE')).status, 200)
  assert.ok(!existsSync(join(DATA, 'originals', id)))
})
