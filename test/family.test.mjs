// Bibliothèque familiale : plusieurs lecteurs sur un même serveur.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 19100 + Math.floor(Math.random() * 800)
const URL_ = `http://127.0.0.1:${PORT}`
const ADMIN = 'cle-admin-0123456789abcdef'
const DATA = mkdtempSync(join(tmpdir(), 'lirr-famille-'))
let proc

// Données de l'ancienne version (un seul lecteur) : doivent devenir celles de l'administrateur
const OLD_ID = '00000000000000aa'
writeFileSync(
  join(DATA, 'state.json'),
  JSON.stringify({ rev: 1, books: { [OLD_ID]: { rev: 1, rec: { id: OLD_ID, title: 'Ancien', author: 'A', format: 'epub', size: 1, addedAt: 1, updatedAt: 1, lastReadAt: 0, progress: 0.4, cfi: 'z', positionAt: 5 } } }, annotations: {} }),
)

const call = (key, path, body, method = 'POST') =>
  fetch(URL_ + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
  })
const sync = async (key, body = {}) => (await call(key, '/api/sync', { since: 0, ...body })).json()
const fileBytes = (txt) => new TextEncoder().encode(txt)
const idOf = (bytes) => createHash('sha1').update(bytes).digest('hex').slice(0, 16)
const rec = (id, extra = {}) => ({ id, title: `Livre ${id.slice(-2)}`, author: 'X', format: 'epub', size: 3, addedAt: 1, updatedAt: Date.now(), lastReadAt: 0, progress: 0, ...extra })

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
test('migration : les anciennes données deviennent la bibliothèque de l’administrateur, partagée', async () => {
  const r = await sync(ADMIN)
  assert.equal(r.me.admin, true)
  assert.equal(r.books.find((b) => b.id === OLD_ID).cfi, 'z')
  assert.equal(r.catalog.find((b) => b.id === OLD_ID).shared, true)
  assert.ok(existsSync(join(DATA, 'state.json.avant-famille')))
})

test("l'administrateur crée des accès ; les autres ne peuvent pas", async () => {
  const m = await (await call(ADMIN, '/api/users', { name: 'Marie' })).json()
  const p = await (await call(ADMIN, '/api/users', { name: 'Paul' })).json()
  marie = m.key
  paul = p.key
  assert.equal(m.user.id, 'marie')
  assert.equal((await call(marie, '/api/users', { name: 'Intrus' })).status, 403)
  assert.equal((await call(marie, '/api/me', undefined, 'GET').then((r) => r.json())).name, 'Marie')
  assert.ok(!readFileSync(join(DATA, 'users.json'), 'utf8').includes(marie), 'la clé n’est jamais stockée')
})

const SHARED = fileBytes('livre partagé')
const PRIVATE = fileBytes('livre privé')
test('livre partagé visible par tous, livre privé seulement par son propriétaire', async () => {
  await sync(marie, { books: [rec(idOf(SHARED)), rec(idOf(PRIVATE), { shared: false })] })
  assert.equal((await call(marie, `/api/files/${idOf(SHARED)}`, SHARED, 'PUT')).status, 200)
  assert.equal((await call(marie, `/api/files/${idOf(PRIVATE)}`, PRIVATE, 'PUT')).status, 200)
  const p = await sync(paul)
  const ids = p.catalog.map((b) => b.id)
  assert.ok(ids.includes(idOf(SHARED)) && ids.includes(OLD_ID))
  assert.ok(!ids.includes(idOf(PRIVATE)))
  assert.equal(p.catalog.find((b) => b.id === idOf(SHARED)).ownerName, 'Marie')
  assert.equal(p.books.length, 0, 'la bibliothèque de Paul reste vide tant qu’il n’ajoute rien')
  assert.equal((await call(paul, `/api/files/${idOf(SHARED)}`, undefined, 'GET')).status, 200)
  assert.equal((await call(paul, `/api/files/${idOf(PRIVATE)}`, undefined, 'GET')).status, 403)
  assert.equal((await call(paul, `/api/audio/${idOf(PRIVATE)}`, undefined, 'GET')).status, 403)
})

test('chacun garde sa propre progression sur le même livre', async () => {
  const id = idOf(SHARED)
  await sync(paul, { books: [rec(id, { cfi: 'paul', progress: 0.7, positionAt: Date.now() })] })
  await sync(marie, { books: [rec(id, { cfi: 'marie', progress: 0.1, positionAt: Date.now(), finished: true })] })
  const p = (await sync(paul)).books.find((b) => b.id === id)
  const m = (await sync(marie)).books.find((b) => b.id === id)
  assert.equal(p.cfi, 'paul')
  assert.ok(!p.finished)
  assert.equal(m.cfi, 'marie')
})

test('retirer un livre partagé de sa bibliothèque ne touche ni le fichier ni les autres', async () => {
  const id = idOf(SHARED)
  await sync(paul, { books: [rec(id, { deleted: true, updatedAt: Date.now() + 10 })] })
  assert.equal((await call(marie, `/api/files/${id}`, undefined, 'GET')).status, 200)
  assert.ok((await sync(paul)).catalog.some((b) => b.id === id), 'toujours dans l’onglet Famille')
})

test('partage modifiable par le propriétaire seulement', async () => {
  const id = idOf(PRIVATE)
  assert.equal((await call(paul, `/api/catalog/${id}`, { shared: true })).status, 403)
  assert.equal((await call(marie, `/api/catalog/${id}`, { shared: true })).status, 200)
  const p = await sync(paul, { catalogRev: 0 })
  assert.ok(p.catalog.some((b) => b.id === id))
  assert.equal((await call(paul, `/api/catalog/${id}`, { shared: false })).status, 403)
})

test('catalogue renvoyé seulement quand il a changé', async () => {
  const r1 = await sync(paul, { catalogRev: 0 })
  const r2 = await sync(paul, { catalogRev: r1.catalogRev })
  assert.equal(r2.catalog, undefined)
})

test('effacer pour tout le monde : réservé quand d’autres le lisent, sauf administrateur', async () => {
  const id = idOf(PRIVATE) // maintenant partagé
  await sync(paul, { books: [rec(id)] })
  assert.equal((await call(marie, `/api/catalog/${id}`, undefined, 'DELETE')).status, 403)
  assert.equal((await call(ADMIN, `/api/catalog/${id}`, undefined, 'DELETE')).status, 200)
  assert.equal((await sync(paul)).books.find((b) => b.id === id).deleted, true)
  assert.equal((await sync(marie)).books.find((b) => b.id === id).deleted, true)
  assert.equal((await call(marie, `/api/files/${id}`, undefined, 'GET')).status, 403)
})

test('livre privé retiré par son seul lecteur : fichier libéré', async () => {
  const bytes = fileBytes('mon secret')
  const id = idOf(bytes)
  await sync(paul, { books: [rec(id, { shared: false })] })
  await call(paul, `/api/files/${id}`, bytes, 'PUT')
  assert.ok(existsSync(join(DATA, 'files', id)))
  await sync(paul, { books: [rec(id, { shared: false, deleted: true, updatedAt: Date.now() + 10 })] })
  assert.ok(!existsSync(join(DATA, 'files', id)))
})

test('accès coupé puis nouveau lien', async () => {
  const users = (await (await call(ADMIN, '/api/users', undefined, 'GET')).json()).users
  assert.equal(users.length, 2)
  assert.equal((await call(ADMIN, '/api/users/paul', undefined, 'DELETE')).status, 200)
  assert.equal((await call(paul, '/api/me', undefined, 'GET')).status, 401)
  const { key } = await (await call(ADMIN, '/api/users/paul/key', {})).json()
  assert.equal((await call(key, '/api/me', undefined, 'GET')).status, 200)
  assert.equal((await call(paul, '/api/me', undefined, 'GET')).status, 401, 'l’ancien lien ne marche plus')
  assert.ok((await sync(key)).books.length > 0, 'sa bibliothèque est conservée')
})

test('code de connexion : un appareil de plus, une seule fois, sans déconnecter les autres', async () => {
  const created = await (await call(ADMIN, '/api/users', { name: 'Léa' })).json()
  assert.match(created.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  const redeem = (code) => fetch(`${URL_}/api/redeem`, { method: 'POST', body: JSON.stringify({ code }) })
  // tapé en minuscules et sans tiret : accepté
  const r = await redeem(created.code.toLowerCase().replace('-', ''))
  assert.equal(r.status, 200)
  const { key, name } = await r.json()
  assert.equal(name, 'Léa')
  assert.equal((await call(key, '/api/me', undefined, 'GET').then((x) => x.json())).id, 'lea')
  assert.equal((await call(created.key, '/api/me', undefined, 'GET')).status, 200, 'le lien reste valable')
  assert.equal((await redeem(created.code)).status, 404, 'une seule fois')
  // Léa connecte un autre appareil elle-même
  const { code } = await (await call(key, '/api/codes', {})).json()
  const k2 = (await (await redeem(code)).json()).key
  assert.equal((await call(k2, '/api/me', undefined, 'GET').then((x) => x.json())).name, 'Léa')
  // accès coupé : tous ses appareils
  await call(ADMIN, '/api/users/lea', undefined, 'DELETE')
  for (const k of [key, k2, created.key]) assert.equal((await call(k, '/api/me', undefined, 'GET')).status, 401)
})

test("code pour un appareil de l'administrateur", async () => {
  const { code } = await (await call(ADMIN, '/api/codes', {})).json()
  const { key } = await (await fetch(`${URL_}/api/redeem`, { method: 'POST', body: JSON.stringify({ code }) })).json()
  assert.equal((await call(key, '/api/me', undefined, 'GET').then((x) => x.json())).admin, true)
})

test('essais au hasard bloqués', async () => {
  let last
  for (let i = 0; i < 25; i++) last = (await fetch(`${URL_}/api/redeem`, { method: 'POST', body: JSON.stringify({ code: `ZZZZ${i}` }) })).status
  assert.equal(last, 429)
})

test("régénérer l'audio : réservé à l'administrateur, un membre ne peut jamais effacer l'audio", async () => {
  const BOOK = '00000000000000ab'
  const { key: marie } = await (await call(ADMIN, '/api/users', { name: 'Marie2' })).json()
  await sync(ADMIN, { books: [rec(BOOK)] }) // livre de l'administrateur, partagé avec la famille
  const sections = [0, 1].map((index) => ({ index, units: [{ c: `c${index}`, t: `Phrase ${index}.` }] }))
  const jobOf = () => JSON.parse(readFileSync(join(DATA, 'audio', BOOK, 'helene', 'job.json'), 'utf8'))
  assert.equal((await call(ADMIN, `/api/audio/${BOOK}/helene`, { start: 0, sections })).status, 202)
  const first = jobOf().createdAt
  await new Promise((r) => setTimeout(r, 5))

  // un membre ne peut pas demander la régénération
  assert.equal((await call(marie, `/api/audio/${BOOK}/helene`, { start: 0, sections, regenerate: true })).status, 403)
  // ni remplacer l'audio en envoyant un autre texte (autre version de l'appli) : la demande en place est gardée
  assert.equal((await call(marie, `/api/audio/${BOOK}/helene`, { start: 0, sections: sections.slice(0, 1) })).status, 202)
  assert.equal(jobOf().createdAt, first)
  assert.equal(jobOf().sections.length, 2)

  // l'administrateur régénère, même avec un texte identique : nouvelle demande, le générateur repart de zéro
  assert.equal((await call(ADMIN, `/api/audio/${BOOK}/helene`, { start: 0, sections, regenerate: true })).status, 202)
  assert.notEqual(jobOf().createdAt, first)
})
