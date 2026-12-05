// Serveur de Lirr : synchronisation entre appareils et accès à l'audio généré.
// Node.js seul, sans dépendance : un fichier JSON pour les données, un dossier pour les livres.
//
// Variables d'environnement :
//   SYNC_SECRET      clé secrète partagée avec l'appli (obligatoire, 24 caractères minimum)
//   ALLOWED_ORIGINS  adresses de l'appli autorisées, séparées par des virgules
//   DATA_DIR         dossier des données (défaut : ./data)
//   PORT             port d'écoute (défaut : 8090)

import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { mergeAnnotation, mergeBook, sameRecord } from './merge.js'

const SECRET = process.env.SYNC_SECRET ?? ''
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? 'https://arnauddepino.github.io')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const DATA_DIR = process.env.DATA_DIR ?? './data'
const PORT = Number(process.env.PORT ?? 8090)
const MAX_JSON = 20 * 1024 * 1024
const MAX_FILE = 300 * 1024 * 1024
const ID_RE = /^[0-9a-f]{16}$/

if (SECRET.length < 24) {
  console.error('SYNC_SECRET manquante ou trop courte (24 caractères minimum).')
  process.exit(1)
}

const FILES_DIR = join(DATA_DIR, 'files')
const AUDIO_DIR = join(DATA_DIR, 'audio')
const PREVIEW_DIR = join(DATA_DIR, 'previews') // extraits de voix, écrits par le générateur
const VOICE_RE = /^[a-z]{2,20}$/
const STATE_FILE = join(DATA_DIR, 'state.json')
mkdirSync(FILES_DIR, { recursive: true })
mkdirSync(AUDIO_DIR, { recursive: true })

// ------------------------------------------------------------------ données
// state.books[id] = { rev, rec }  (rev : numéro du changement, pour envoyer « ce qui a changé depuis »)

/** @type {{ rev: number, books: Record<string, {rev:number, rec:any}>, annotations: Record<string, {rev:number, rec:any}> }} */
let state = { rev: 0, books: {}, annotations: {} }
if (existsSync(STATE_FILE)) state = JSON.parse(readFileSync(STATE_FILE, 'utf8'))

/** Écriture atomique : un fichier temporaire puis un renommage, jamais de fichier à moitié écrit. */
function saveState() {
  const tmp = `${STATE_FILE}.tmp`
  writeFileSync(tmp, JSON.stringify(state))
  renameSync(tmp, STATE_FILE)
}

const fileOf = (id) => join(FILES_DIR, id)
const listFiles = () => readdirSync(FILES_DIR).filter((f) => ID_RE.test(f))

const validBook = (r) => r && typeof r === 'object' && typeof r.id === 'string' && ID_RE.test(r.id) && typeof r.updatedAt === 'number'
const validAnn = (r) =>
  r && typeof r === 'object' && typeof r.id === 'string' && r.id.length <= 64 && typeof r.bookId === 'string' && typeof r.updatedAt === 'number'

function apply(table, incoming, merge) {
  const current = state[table][incoming.id]?.rec
  const merged = merge(current, incoming)
  if (current && sameRecord(current, merged)) return false
  state.rev += 1
  state[table][incoming.id] = { rev: state.rev, rec: merged }
  return true
}

function changedSince(table, since) {
  return Object.values(state[table])
    .filter((x) => x.rev > since)
    .map((x) => x.rec)
}

// ------------------------------------------------------------------ HTTP

function authorized(req) {
  const h = req.headers.authorization ?? ''
  const given = h.startsWith('Bearer ') ? h.slice(7) : ''
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(SECRET).digest()
  return timingSafeEqual(a, b)
}

function cors(req, res) {
  const origin = req.headers.origin
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, OPTIONS')
    res.setHeader('Access-Control-Max-Age', '86400')
  }
}

function send(res, status, body) {
  const data = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json' })
  res.end(data)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_JSON) {
        reject(Object.assign(new Error('Requête trop volumineuse'), { status: 413 }))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(Object.assign(new Error('JSON invalide'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

async function handleSync(req, res) {
  const body = await readJson(req)
  const since = Number(body.since) || 0
  let changed = false
  for (const b of Array.isArray(body.books) ? body.books : []) {
    if (!validBook(b)) continue
    changed = apply('books', b, mergeBook) || changed
    // livre supprimé : on libère la place du fichier
    if (state.books[b.id]?.rec.deleted) {
      if (existsSync(fileOf(b.id))) rmSync(fileOf(b.id))
      rmSync(join(AUDIO_DIR, b.id), { recursive: true, force: true })
    }
  }
  for (const a of Array.isArray(body.annotations) ? body.annotations : []) {
    if (!validAnn(a)) continue
    changed = apply('annotations', a, mergeAnnotation) || changed
  }
  if (changed) saveState()
  // Si l'appareil a un numéro plus récent que le serveur (données serveur restaurées), on renvoie tout
  const from = since > state.rev ? 0 : since
  send(res, 200, {
    rev: state.rev,
    books: changedSince('books', from),
    annotations: changedSince('annotations', from),
    files: listFiles(),
  })
}

function handleGetFile(req, res, id) {
  const p = fileOf(id)
  if (!existsSync(p)) return send(res, 404, 'Fichier absent')
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(p).size })
  if (req.method === 'HEAD') return res.end()
  createReadStream(p).pipe(res)
}

function handlePutFile(req, res, id) {
  const tmp = `${fileOf(id)}.upload`
  const out = createWriteStream(tmp)
  const hash = createHash('sha1')
  let size = 0
  let failed = false
  const fail = (status, msg) => {
    if (failed) return
    failed = true
    out.destroy()
    rmSync(tmp, { force: true })
    send(res, status, msg)
  }
  req.on('data', (c) => {
    size += c.length
    if (size > MAX_FILE) {
      fail(413, 'Fichier trop volumineux')
      req.destroy()
      return
    }
    hash.update(c)
  })
  req.pipe(out)
  out.on('finish', () => {
    if (failed) return
    // L'identifiant d'un livre est l'empreinte de son fichier : on vérifie que rien n'a été abîmé
    if (hash.digest('hex').slice(0, 16) !== id) return fail(400, "Le fichier ne correspond pas à l'identifiant du livre")
    renameSync(tmp, fileOf(id))
    send(res, 200, { ok: true })
  })
  out.on('error', () => fail(500, 'Écriture impossible'))
  req.on('error', () => fail(400, 'Envoi interrompu'))
}

// ------------------------------------------------------------------ audio
// L'appli envoie le texte découpé en phrases ; le générateur (conteneur « audio ») produit
// un fichier par chapitre et le minutage de chaque phrase.
//   data/audio/<livre>/<voix>/job.json      demande (écrite ici)
//   data/audio/<livre>/<voix>/priority.json  chapitre à générer en priorité (écrit ici)
//   data/audio/<livre>/<voix>/status.json   avancement (écrit par le générateur)
//   data/audio/<livre>/<voix>/NNN.m4a, NNN.json

const writeAtomic = (path, data) => {
  writeFileSync(`${path}.tmp`, data)
  renameSync(`${path}.tmp`, path)
}
const readJsonFile = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function audioStatus(bookId) {
  const dir = join(AUDIO_DIR, bookId)
  const voices = {}
  if (existsSync(dir))
    for (const v of readdirSync(dir)) {
      if (!VOICE_RE.test(v)) continue
      const job = readJsonFile(join(dir, v, 'job.json'))
      if (!job) continue
      const st = readJsonFile(join(dir, v, 'status.json'))
      const base =
        st && st.jobCreatedAt === job.createdAt
          ? st
          : { state: 'queued', total: job.sections.length, done: 0, sections: [], jobCreatedAt: job.createdAt }
      // ordre des chapitres à lire, pour enchaîner d'un chapitre à l'autre
      voices[v] = { ...base, indexes: job.sections.map((s) => s.index) }
    }
  return { voices }
}

async function handleAudioRequest(req, res, bookId, voice) {
  const body = await readJson(req)
  const sections = Array.isArray(body.sections) ? body.sections : []
  const valid = sections.every(
    (s) => Number.isInteger(s.index) && Array.isArray(s.units) && s.units.every((u) => typeof u.c === 'string' && typeof u.t === 'string'),
  )
  if (!sections.length || !valid) return send(res, 400, 'Texte du livre invalide')
  const dir = join(AUDIO_DIR, bookId, voice)
  mkdirSync(dir, { recursive: true })
  const previous = readJsonFile(join(dir, 'job.json'))
  if (previous && JSON.stringify(previous.sections) === JSON.stringify(sections)) {
    // Même texte (relance après une erreur, double appui, autre appareil) : on reprend là où le
    // générateur s'était arrêté au lieu d'effacer des heures de chapitres déjà prêts.
    const st = readJsonFile(join(dir, 'status.json'))
    if (st && st.jobCreatedAt === previous.createdAt && st.state === 'error')
      writeAtomic(join(dir, 'status.json'), JSON.stringify({ ...st, state: 'queued', error: null }))
  } else {
    const job = { voice, createdAt: Date.now(), sections }
    writeAtomic(join(dir, 'job.json'), JSON.stringify(job))
  }
  writeAtomic(join(dir, 'priority.json'), JSON.stringify({ start: Number(body.start) || 0 }))
  send(res, 202, audioStatus(bookId))
}

async function handleAudioPriority(req, res, bookId, voice) {
  const body = await readJson(req)
  const dir = join(AUDIO_DIR, bookId, voice)
  if (!existsSync(join(dir, 'job.json'))) return send(res, 404, 'Aucun audio demandé pour ce livre')
  writeAtomic(join(dir, 'priority.json'), JSON.stringify({ start: Number(body.start) || 0 }))
  send(res, 200, { ok: true })
}

function handleAudioFile(req, res, bookId, voice, name) {
  const p = join(AUDIO_DIR, bookId, voice, name)
  if (!existsSync(p)) return send(res, 404, 'Pas encore prêt')
  const type = name.endsWith('.json') ? 'application/json' : 'audio/mp4'
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': statSync(p).size })
  if (req.method === 'HEAD') return res.end()
  createReadStream(p).pipe(res)
}

/** Extraits disponibles : voix -> date de génération (pour savoir si la copie de l'appareil est à jour). */
function previewList() {
  const voices = {}
  if (existsSync(PREVIEW_DIR))
    for (const f of readdirSync(PREVIEW_DIR)) {
      const m = f.match(/^([a-z]{2,20})\.m4a$/)
      if (m) voices[m[1]] = Math.round(statSync(join(PREVIEW_DIR, f)).mtimeMs)
    }
  return { voices }
}

function handlePreviewFile(req, res, voice) {
  const p = join(PREVIEW_DIR, `${voice}.m4a`)
  if (!existsSync(p)) return send(res, 404, 'Extrait pas encore prêt')
  res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': statSync(p).size })
  if (req.method === 'HEAD') return res.end()
  createReadStream(p).pipe(res)
}

const server = createServer(async (req, res) => {
  try {
    cors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      return res.end()
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/api/health') return send(res, 200, { ok: true })
    if (!authorized(req)) return send(res, 401, 'Clé secrète incorrecte')

    if (url.pathname === '/api/sync' && req.method === 'POST') return await handleSync(req, res)
    if (url.pathname === '/api/previews' && req.method === 'GET') return send(res, 200, previewList())
    const pv = url.pathname.match(/^\/api\/previews\/([a-z]{2,20})\.m4a$/)
    if (pv && (req.method === 'GET' || req.method === 'HEAD')) return handlePreviewFile(req, res, pv[1])
    let a = url.pathname.match(/^\/api\/audio\/([0-9a-f]{16})$/)
    if (a && req.method === 'GET') return send(res, 200, audioStatus(a[1]))
    a = url.pathname.match(/^\/api\/audio\/([0-9a-f]{16})\/([a-z]{2,20})(\/priority)?$/)
    if (a && req.method === 'POST') return a[3] ? await handleAudioPriority(req, res, a[1], a[2]) : await handleAudioRequest(req, res, a[1], a[2])
    a = url.pathname.match(/^\/api\/audio\/([0-9a-f]{16})\/([a-z]{2,20})\/(\d{3}\.(?:m4a|json))$/)
    if (a && (req.method === 'GET' || req.method === 'HEAD')) return handleAudioFile(req, res, a[1], a[2], a[3])
    const m = url.pathname.match(/^\/api\/files\/([0-9a-f]{16})$/)
    if (m) {
      if (req.method === 'GET' || req.method === 'HEAD') return handleGetFile(req, res, m[1])
      if (req.method === 'PUT') return handlePutFile(req, res, m[1])
    }
    send(res, 404, 'Introuvable')
  } catch (e) {
    console.error(e)
    if (!res.headersSent) send(res, e.status ?? 500, e.status ? e.message : 'Erreur interne')
  }
})

server.listen(PORT, () => {
  console.log(`Serveur Lirr sur le port ${PORT} (révision ${state.rev}, ${listFiles().length} livres stockés)`)
})
