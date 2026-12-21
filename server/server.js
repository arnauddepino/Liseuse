// Serveur de Lirr : bibliothèque familiale, synchronisation entre appareils et audio généré.
// Node.js seul, sans dépendance : un fichier JSON pour les données, un dossier pour les livres.
//
// Variables d'environnement :
//   SYNC_SECRET      clé de l'administrateur (obligatoire, 24 caractères minimum)
//   ADMIN_NAME       nom affiché de l'administrateur (défaut : Arnaud)
//   ALLOWED_ORIGINS  adresses de l'appli autorisées, séparées par des virgules
//   DATA_DIR         dossier des données (défaut : ./data)
//   PORT             port d'écoute (défaut : 8090)

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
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
const COVERS_DIR = join(DATA_DIR, 'covers') // une image par livre, envoyée par un appareil qui a le fichier
const ORIGINALS_DIR = join(DATA_DIR, 'originals') // PDF d'origine des livres convertis à l'import
const MAX_COVER = 5 * 1024 * 1024
const VOICE_RE = /^[a-z]{2,20}$/
mkdirSync(FILES_DIR, { recursive: true })
mkdirSync(AUDIO_DIR, { recursive: true })
mkdirSync(COVERS_DIR, { recursive: true })
mkdirSync(ORIGINALS_DIR, { recursive: true })

// ------------------------------------------------------------------ données
// Plusieurs lecteurs (la famille), chacun avec sa clé :
//   data/users.json                  personnes (nom, empreinte de la clé ; jamais la clé elle-même)
//   data/users/<personne>/state.json bibliothèque personnelle : position, terminé, notes…
//   data/catalog.json                livres du serveur : qui l'a ajouté, partagé ou non
// La clé SYNC_SECRET du fichier .env est celle de l'administrateur (ADMIN_NAME).
// Dans un état : books[id] = { rev, rec } (rev : numéro du changement, pour envoyer « ce qui a changé depuis »)

const USERS_FILE = join(DATA_DIR, 'users.json')
const USERS_DIR = join(DATA_DIR, 'users')
const CATALOG_FILE = join(DATA_DIR, 'catalog.json')
const ADMIN = { id: 'admin', name: process.env.ADMIN_NAME || 'Arnaud', admin: true }
const USER_ID_RE = /^[a-z0-9]{1,24}$/

const writeJsonAtomic = (path, data) => {
  writeFileSync(`${path}.tmp`, JSON.stringify(data))
  renameSync(`${path}.tmp`, path)
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex')

/**
 * keys : empreintes des clés de la personne, une par appareil connecté par code (un lien ou un QR
 * code donne la clé principale, la première). adminKeys : appareils de l'administrateur connectés par code.
 * @type {{ users: {id:string, name:string, keys:string[], createdAt:number, revoked?:boolean}[], adminKeys?: string[] }}
 */
let users = { users: [] }
if (existsSync(USERS_FILE)) users = JSON.parse(readFileSync(USERS_FILE, 'utf8'))
for (const u of users.users)
  if (!u.keys) {
    // ancien format : une seule clé
    u.keys = u.keyHash ? [u.keyHash] : []
    delete u.keyHash
  }
users.adminKeys ??= []
const saveUsers = () => writeJsonAtomic(USERS_FILE, users)

/**
 * meta : fiche du livre (ISBN, sujets, éditeur…), absente tant qu'aucun appareil ne l'a envoyée.
 * cover : version de la couverture (date d'envoi) ; 0 si le livre n'en a pas.
 * original : PDF d'origine conservé ({ format, size }), pour les livres convertis à l'import.
 * @type {{ rev: number, books: Record<string, {rev:number, id:string, title:string, author:string, format:string, size:number, addedAt:number, owner:string, shared:boolean, deleted?:boolean, meta?:object, cover?:number}> }}
 */
let catalog = { rev: 0, books: {} }
if (existsSync(CATALOG_FILE)) catalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'))
const saveCatalog = () => writeJsonAtomic(CATALOG_FILE, catalog)

// Migration depuis la version à un seul lecteur : tout devient la bibliothèque de l'administrateur,
// et ses livres sont partagés avec la famille (comportement par défaut).
const LEGACY_STATE = join(DATA_DIR, 'state.json')
mkdirSync(join(USERS_DIR, ADMIN.id), { recursive: true })
if (existsSync(LEGACY_STATE) && !existsSync(join(USERS_DIR, ADMIN.id, 'state.json'))) {
  const old = JSON.parse(readFileSync(LEGACY_STATE, 'utf8'))
  writeJsonAtomic(join(USERS_DIR, ADMIN.id, 'state.json'), old)
  for (const { rec } of Object.values(old.books ?? {}))
    if (!rec.deleted && !catalog.books[rec.id]) {
      catalog.rev += 1
      catalog.books[rec.id] = { rev: catalog.rev, ...catalogInfo(rec), owner: ADMIN.id, shared: true }
    }
  saveCatalog()
  renameSync(LEGACY_STATE, `${LEGACY_STATE}.avant-famille`)
  console.log('Données existantes rattachées au compte administrateur.')
}

function catalogInfo(rec) {
  const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '')
  return {
    id: rec.id,
    title: str(rec.title, 300) || 'Sans titre',
    author: str(rec.author, 200),
    format: /^[a-z0-9.]{1,10}$/.test(rec.format) ? rec.format : 'epub',
    size: Number(rec.size) || 0,
    addedAt: Number(rec.addedAt) || Date.now(),
  }
}

/** États personnels, chargés à la demande. */
const states = new Map()
function stateOf(uid) {
  let st = states.get(uid)
  if (!st) {
    const f = join(USERS_DIR, uid, 'state.json')
    st = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { rev: 0, books: {}, annotations: {} }
    states.set(uid, st)
  }
  return st
}
function saveState(uid) {
  mkdirSync(join(USERS_DIR, uid), { recursive: true })
  writeJsonAtomic(join(USERS_DIR, uid, 'state.json'), stateOf(uid))
}
const allUserIds = () => [ADMIN.id, ...users.users.map((u) => u.id)]
const userName = (uid) => (uid === ADMIN.id ? ADMIN.name : (users.users.find((u) => u.id === uid)?.name ?? 'Ancien membre'))

const fileOf = (id) => join(FILES_DIR, id)
const coverOf = (id) => join(COVERS_DIR, id)
const originalOf = (id) => join(ORIGINALS_DIR, id)
const listFiles = () => readdirSync(FILES_DIR).filter((f) => ID_RE.test(f))

const validBook = (r) => r && typeof r === 'object' && typeof r.id === 'string' && ID_RE.test(r.id) && typeof r.updatedAt === 'number'
const validAnn = (r) =>
  r && typeof r === 'object' && typeof r.id === 'string' && r.id.length <= 64 && typeof r.bookId === 'string' && typeof r.updatedAt === 'number'

function apply(st, table, incoming, merge) {
  const current = st[table][incoming.id]?.rec
  const merged = merge(current, incoming)
  if (current && sameRecord(current, merged)) return false
  st.rev += 1
  st[table][incoming.id] = { rev: st.rev, rec: merged }
  return true
}

function changedSince(st, table, since) {
  return Object.values(st[table])
    .filter((x) => x.rev > since)
    .map((x) => x.rec)
}

/** Le livre est dans la bibliothèque (non retiré) de cette personne. */
const inLibrary = (uid, id) => {
  const r = stateOf(uid).books[id]?.rec
  return !!r && !r.deleted
}
/** Ce que cette personne peut voir du catalogue : les livres partagés et les siens. */
const visible = (user, entry) => !!entry && !entry.deleted && (entry.shared || entry.owner === user.id)
/** Accès au fichier et à l'audio d'un livre. */
const canAccess = (user, id) => visible(user, catalog.books[id]) || inLibrary(user.id, id)

function touchCatalog(entry) {
  catalog.rev += 1
  entry.rev = catalog.rev
  catalog.books[entry.id] = entry
}

/** Efface un livre du serveur : fichier, audio, et retrait des bibliothèques de chacun. */
function purgeBook(id) {
  const now = Date.now()
  for (const uid of allUserIds()) {
    const st = stateOf(uid)
    const r = st.books[id]?.rec
    if (r && !r.deleted && apply(st, 'books', { ...r, deleted: true, updatedAt: Math.max(now, r.updatedAt + 1) }, mergeBook)) saveState(uid)
  }
  if (existsSync(fileOf(id))) rmSync(fileOf(id))
  rmSync(coverOf(id), { force: true })
  rmSync(originalOf(id), { force: true })
  rmSync(join(AUDIO_DIR, id), { recursive: true, force: true })
  const e = catalog.books[id]
  if (e) touchCatalog({ ...e, deleted: true })
  saveCatalog()
}

/** Catalogue tel que cette personne le voit, avec le nom de celui qui a ajouté chaque livre. */
function catalogFor(user) {
  return Object.values(catalog.books)
    .filter((e) => visible(user, e))
    .map(({ rev, meta, ...e }) => {
      // le résumé reste sur le serveur (GET /api/meta/<livre>) : le catalogue est renvoyé à chaque changement
      const { description, ...short } = meta ?? {}
      return { ...e, ...(meta ? { meta: short } : {}), ownerName: userName(e.owner), mine: e.owner === user.id }
    })
}

// ------------------------------------------------------------------ HTTP

const ADMIN_HASH = sha256(SECRET)
/** Personne correspondant à la clé envoyée, ou null. */
function authenticate(req) {
  const h = req.headers.authorization ?? ''
  const given = h.startsWith('Bearer ') ? h.slice(7) : ''
  if (!given) return null
  const hash = sha256(given)
  if (timingSafeEqual(Buffer.from(hash), Buffer.from(ADMIN_HASH)) || users.adminKeys.includes(hash)) return ADMIN
  const u = users.users.find((x) => !x.revoked && x.keys.includes(hash))
  return u ? { id: u.id, name: u.name, admin: false } : null
}

function cors(req, res) {
  const origin = req.headers.origin
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range')
    // lecture du PDF d'origine par morceaux : l'appli doit voir la taille et les plages reçues
    res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, Content-Length')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS')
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

async function handleSync(req, res, user) {
  const body = await readJson(req)
  const st = stateOf(user.id)
  const since = Number(body.since) || 0
  let changed = false
  let catalogChanged = false
  for (const b of Array.isArray(body.books) ? body.books : []) {
    if (!validBook(b)) continue
    // Un livre privé d'un autre ne figure pas dans le catalogue de cette personne : si elle envoie
    // quand même sa fiche, c'est qu'elle a importé le même fichier de son côté (l'identifiant est
    // l'empreinte du fichier). Il entre alors dans sa bibliothèque, sans rien changer au partage.
    const entry = catalog.books[b.id]
    changed = apply(st, 'books', b, mergeBook) || changed
    const rec = st.books[b.id].rec
    if (!rec.deleted && (!entry || entry.deleted)) {
      // nouveau livre sur le serveur : partagé avec la famille sauf demande contraire à l'import
      touchCatalog({ ...catalogInfo(rec), owner: user.id, shared: rec.shared !== false })
      catalogChanged = true
    } else if (rec.deleted && entry && !entry.deleted && !entry.shared && !allUserIds().some((u) => inLibrary(u, b.id))) {
      // livre privé retiré par la seule personne qui l'avait : on libère la place
      if (existsSync(fileOf(b.id))) rmSync(fileOf(b.id))
      rmSync(coverOf(b.id), { force: true })
      rmSync(originalOf(b.id), { force: true })
      rmSync(join(AUDIO_DIR, b.id), { recursive: true, force: true })
      touchCatalog({ ...entry, deleted: true })
      catalogChanged = true
    }
  }
  for (const a of Array.isArray(body.annotations) ? body.annotations : []) {
    if (!validAnn(a)) continue
    changed = apply(st, 'annotations', a, mergeAnnotation) || changed
  }
  if (changed) saveState(user.id)
  if (catalogChanged) saveCatalog()
  // Si l'appareil a un numéro plus récent que le serveur (données serveur restaurées), on renvoie tout
  const from = since > st.rev ? 0 : since
  const catalogRev = Number(body.catalogRev) || 0
  send(res, 200, {
    rev: st.rev,
    books: changedSince(st, 'books', from),
    annotations: changedSince(st, 'annotations', from),
    files: listFiles().filter((id) => canAccess(user, id)),
    me: { id: user.id, name: user.name, admin: user.admin },
    catalogRev: catalog.rev,
    // catalogue complet seulement s'il a changé (quelques Ko même pour une grande bibliothèque)
    catalog: catalogRev === catalog.rev ? undefined : catalogFor(user),
  })
}

async function handleCatalogChange(req, res, user, id) {
  const entry = catalog.books[id]
  if (!entry || entry.deleted) return send(res, 404, 'Livre inconnu')
  const isOwner = entry.owner === user.id
  if (req.method === 'POST') {
    if (!isOwner && !user.admin) return send(res, 403, "Seule la personne qui a ajouté ce livre peut changer son partage")
    const body = await readJson(req)
    touchCatalog({ ...entry, shared: !!body.shared })
    saveCatalog()
    return send(res, 200, { ok: true, catalogRev: catalog.rev })
  }
  // DELETE : effacer du serveur, pour tout le monde
  const readers = allUserIds().filter((u) => u !== user.id && inLibrary(u, id))
  if (!user.admin && !(isOwner && readers.length === 0))
    return send(res, 403, readers.length ? "D'autres personnes lisent ce livre : seul l'administrateur peut l'effacer" : 'Action réservée à la personne qui a ajouté ce livre')
  purgeBook(id)
  send(res, 200, { ok: true, catalogRev: catalog.rev })
}

// ------------------------------------------------------------------ personnes (administrateur)

const newKey = () => randomBytes(24).toString('base64url')

function slug(name) {
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 16) || 'lecteur'
  let id = base
  for (let i = 2; id === ADMIN.id || users.users.some((u) => u.id === id); i++) id = `${base}${i}`
  return id
}

// ------------------------------------------------------------------ codes de connexion
// Un code court (ex. K7MP-Q2XR) à taper dans l'appli : utile quand un lien ne peut pas être ouvert
// dans l'appli installée (iPhone et iPad : l'appli de l'écran d'accueil ne partage rien avec Safari).
// Valable 30 minutes, une seule fois ; il donne à l'appareil sa propre clé.

const CODE_TTL = 30 * 60 * 1000
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // sans 0/O, 1/I/L
/** code (sans tiret) -> { uid, expires } ; en mémoire : un redémarrage les annule, ce qui est sans gravité */
const codes = new Map()

function newCode(uid) {
  const bytes = randomBytes(8)
  const raw = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
  const expiresAt = Date.now() + CODE_TTL
  codes.set(raw, { uid, expires: expiresAt })
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, codeExpiresAt: expiresAt }
}
function dropCodes(uid) {
  for (const [c, v] of codes) if (v.uid === uid) codes.delete(c)
}

// Essais ratés limités, pour tout le serveur : 20 par tranche de 10 minutes
let failures = { since: Date.now(), count: 0 }

async function handleRedeem(req, res) {
  if (Date.now() - failures.since > 10 * 60 * 1000) failures = { since: Date.now(), count: 0 }
  if (failures.count >= 20) return send(res, 429, 'Trop d’essais : réessaie dans quelques minutes')
  const body = await readJson(req)
  const raw = String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  for (const [c, v] of codes) if (v.expires < Date.now()) codes.delete(c)
  const found = codes.get(raw)
  if (!found) {
    failures.count += 1
    return send(res, 404, 'Code inconnu ou expiré : demande un nouveau code')
  }
  codes.delete(raw)
  const key = newKey()
  if (found.uid === ADMIN.id) users.adminKeys.push(sha256(key))
  else {
    const u = users.users.find((x) => x.id === found.uid)
    if (!u || u.revoked) return send(res, 404, 'Accès coupé : demande un nouveau code')
    u.keys.push(sha256(key))
  }
  saveUsers()
  send(res, 200, { key, name: userName(found.uid) })
}

/** Code pour connecter un autre appareil : le sien, ou celui d'une personne (administrateur). */
async function handleNewCode(req, res, user) {
  const body = await readJson(req)
  const uid = body.user && user.admin ? String(body.user) : user.id
  if (uid !== ADMIN.id && !users.users.some((u) => u.id === uid && !u.revoked)) return send(res, 404, 'Personne inconnue')
  send(res, 200, newCode(uid))
}

async function handleUsers(req, res, user, path) {
  if (!user.admin) return send(res, 403, "Réservé à l'administrateur")
  const list = () =>
    users.users.map((u) => ({
      id: u.id,
      name: u.name,
      createdAt: u.createdAt,
      revoked: !!u.revoked,
      books: Object.values(stateOf(u.id).books).filter((x) => !x.rec.deleted).length,
    }))
  if (path === '/api/users' && req.method === 'GET') return send(res, 200, { users: list() })
  if (path === '/api/users' && req.method === 'POST') {
    const body = await readJson(req)
    const name = String(body.name ?? '').trim().slice(0, 40)
    if (!name) return send(res, 400, 'Nom manquant')
    const key = newKey()
    const id = slug(name)
    users.users.push({ id, name, keys: [sha256(key)], createdAt: Date.now() })
    saveUsers()
    return send(res, 201, { user: list().at(-1), key, ...newCode(id) })
  }
  const m = path.match(/^\/api\/users\/([a-z0-9]{1,24})(\/key)?$/)
  const u = m && users.users.find((x) => x.id === m[1])
  if (!u) return send(res, 404, 'Personne inconnue')
  if (m[2] && req.method === 'POST') {
    // nouveau lien (téléphone changé ou perdu) : l'ancien ne fonctionne plus
    const key = newKey()
    u.keys = [sha256(key)] // tous ses appareils sont déconnectés
    u.revoked = false
    dropCodes(u.id)
    saveUsers()
    return send(res, 200, { user: list().find((x) => x.id === u.id), key, ...newCode(u.id) })
  }
  if (!m[2] && req.method === 'DELETE') {
    // accès coupé sur tous ses appareils ; sa bibliothèque est gardée au cas où on lui redonne un lien
    u.revoked = true
    u.keys = []
    dropCodes(u.id)
    saveUsers()
    return send(res, 200, { ok: true })
  }
  send(res, 405, 'Méthode non prise en charge')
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

// ------------------------------------------------------------------ fiche et couverture du livre
// Un appareil qui a le fichier lit ses métadonnées et sa couverture, puis les envoie ici, une fois
// par livre. La famille voit ainsi la couverture des livres qu'elle n'a pas téléchargés, et les
// outils autour de Lirr (fiches de lecture) trouvent ISBN et sujets sans ouvrir le fichier.

/** Fiche nettoyée : champs connus seulement, longueurs bornées. */
function cleanMeta(m) {
  const str = (x, n) => (typeof x === 'string' ? x.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '')
  const out = {}
  if (typeof m.isbn === 'string' && /^97[89]\d{10}$/.test(m.isbn)) out.isbn = m.isbn
  const subjects = Array.isArray(m.subjects) ? m.subjects.map((x) => str(x, 120)).filter(Boolean).slice(0, 30) : []
  if (subjects.length) out.subjects = subjects
  for (const [k, n] of [['subtitle', 300], ['publisher', 200], ['language', 20], ['published', 40], ['series', 200], ['description', 2000]]) {
    const v = str(m[k], n)
    if (v) out[k] = v
  }
  if (out.series && Number.isFinite(m.seriesIndex)) out.seriesIndex = m.seriesIndex
  return out
}

/** Livre du catalogue auquel cette personne a accès (pour lire ou compléter sa fiche), ou null. */
function bookFor(user, id) {
  const entry = catalog.books[id]
  if (!entry || entry.deleted) return null
  return canAccess(user, id) ? entry : null
}

async function handlePutMeta(req, res, user, id) {
  const entry = bookFor(user, id)
  if (!entry) return send(res, 404, 'Livre inconnu')
  const body = await readJson(req)
  const meta = cleanMeta(body)
  const cover = existsSync(coverOf(id)) ? (entry.cover || Date.now()) : 0
  if (entry.meta && JSON.stringify(entry.meta) === JSON.stringify(meta) && entry.cover === cover) return send(res, 200, { ok: true, catalogRev: catalog.rev })
  touchCatalog({ ...entry, meta, cover })
  saveCatalog()
  send(res, 200, { ok: true, catalogRev: catalog.rev })
}

function handleGetMeta(res, user, id) {
  const entry = bookFor(user, id)
  if (!entry) return send(res, 404, 'Livre inconnu')
  send(res, 200, { id, title: entry.title, author: entry.author, meta: entry.meta ?? null, cover: entry.cover ?? null })
}

/** Type d'image d'après ses premiers octets (jamais d'après ce que l'appareil annonce). */
function imageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length > 6 && buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > max) {
        reject(Object.assign(new Error('Image trop volumineuse'), { status: 413 }))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function handlePutCover(req, res, user, id) {
  const entry = bookFor(user, id)
  if (!entry) return send(res, 404, 'Livre inconnu')
  const buf = await readBody(req, MAX_COVER)
  if (!imageType(buf)) return send(res, 400, "Ce n'est pas une image")
  const p = coverOf(id)
  if (existsSync(p) && readFileSync(p).equals(buf) && entry.cover) return send(res, 200, { ok: true, cover: entry.cover })
  writeAtomic(p, buf)
  // nouvelle version : les appareils qui avaient l'ancienne la retéléchargent
  touchCatalog({ ...entry, cover: Date.now() })
  saveCatalog()
  send(res, 200, { ok: true, cover: catalog.books[id].cover, catalogRev: catalog.rev })
}

function handleGetCover(req, res, user, id) {
  if (!bookFor(user, id)) return send(res, 404, 'Livre inconnu')
  const p = coverOf(id)
  if (!existsSync(p)) return send(res, 404, 'Pas de couverture')
  const buf = readFileSync(p)
  res.writeHead(200, { 'Content-Type': imageType(buf) ?? 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' })
  res.end(req.method === 'HEAD' ? undefined : buf)
}

// ------------------------------------------------------------------ PDF d'origine
// Un PDF importé est converti en EPUB (le livre) ; l'original est gardé ici pour être affiché
// page par page. Les appareils le lisent à la demande, par plages d'octets (Range) : seules les
// pages affichées sont chargées.

async function handlePutOriginal(req, res, user, id) {
  const entry = bookFor(user, id)
  if (!entry) return send(res, 404, 'Livre inconnu')
  const tmp = `${originalOf(id)}.upload`
  const out = createWriteStream(tmp)
  let size = 0
  let head = Buffer.alloc(0)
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
    if (head.length < 5) head = Buffer.concat([head, c]).subarray(0, 5)
    if (size > MAX_FILE) {
      fail(413, 'Fichier trop volumineux')
      req.destroy()
    }
  })
  req.pipe(out)
  out.on('finish', () => {
    if (failed) return
    if (head.toString('latin1') !== '%PDF-') return fail(400, "Ce n'est pas un PDF")
    renameSync(tmp, originalOf(id))
    touchCatalog({ ...catalog.books[id], original: { format: 'pdf', size } })
    saveCatalog()
    send(res, 200, { ok: true, catalogRev: catalog.rev })
  })
  out.on('error', () => fail(500, 'Écriture impossible'))
  req.on('error', () => fail(400, 'Envoi interrompu'))
}

function handleGetOriginal(req, res, user, id) {
  if (!bookFor(user, id)) return send(res, 404, 'Livre inconnu')
  const p = originalOf(id)
  if (!existsSync(p)) return send(res, 404, 'PDF absent')
  const total = statSync(p).size
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
  const headers = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' }
  if (!range || (range[1] === '' && range[2] === '')) {
    res.writeHead(200, { ...headers, 'Content-Length': total })
    if (req.method === 'HEAD') return res.end()
    return createReadStream(p).pipe(res)
  }
  // « bytes=début-fin », « bytes=début- » ou « bytes=-n » (les n derniers octets)
  let start = range[1] === '' ? Math.max(0, total - Number(range[2])) : Number(range[1])
  let end = range[1] === '' || range[2] === '' ? total - 1 : Math.min(Number(range[2]), total - 1)
  if (start > end || start >= total) {
    res.writeHead(416, { 'Content-Range': `bytes */${total}` })
    return res.end()
  }
  res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD') return res.end()
  createReadStream(p, { start, end }).pipe(res)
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

async function handleAudioRequest(req, res, bookId, voice, user) {
  const body = await readJson(req)
  // « Régénérer » : effacer l'audio existant et tout refaire. Réservé à l'administrateur.
  const regenerate = body.regenerate === true
  if (regenerate && !user.admin) return send(res, 403, "Seul l'administrateur peut régénérer l'audio d'un livre")
  const sections = Array.isArray(body.sections) ? body.sections : []
  const valid = sections.every(
    (s) => Number.isInteger(s.index) && Array.isArray(s.units) && s.units.every((u) => typeof u.c === 'string' && typeof u.t === 'string'),
  )
  if (!sections.length || !valid) return send(res, 400, 'Texte du livre invalide')
  const dir = join(AUDIO_DIR, bookId, voice)
  mkdirSync(dir, { recursive: true })
  const previous = readJsonFile(join(dir, 'job.json'))
  if (previous && !regenerate && (!user.admin || JSON.stringify(previous.sections) === JSON.stringify(sections))) {
    // Même texte (relance après une erreur, double appui, autre appareil) : on reprend là où le
    // générateur s'était arrêté au lieu d'effacer des heures de chapitres déjà prêts. Un autre
    // membre que l'administrateur ne peut jamais remplacer un audio existant (texte différent
    // envoyé par une autre version de l'appli) : on reprend aussi la demande en place.
    const st = readJsonFile(join(dir, 'status.json'))
    if (st && st.jobCreatedAt === previous.createdAt && st.state === 'error')
      writeAtomic(join(dir, 'status.json'), JSON.stringify({ ...st, state: 'queued', error: null, queuedAt: Date.now() }))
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
    if (url.pathname === '/api/redeem' && req.method === 'POST') return await handleRedeem(req, res)
    const user = authenticate(req)
    if (!user) return send(res, 401, 'Clé secrète incorrecte')
    const path = url.pathname

    if (path === '/api/sync' && req.method === 'POST') return await handleSync(req, res, user)
    if (path === '/api/me' && req.method === 'GET') return send(res, 200, { id: user.id, name: user.name, admin: user.admin })
    if (path.startsWith('/api/users')) return await handleUsers(req, res, user, path)
    if (path === '/api/codes' && req.method === 'POST') return await handleNewCode(req, res, user)
    const c = path.match(/^\/api\/catalog\/([0-9a-f]{16})$/)
    if (c && (req.method === 'POST' || req.method === 'DELETE')) return await handleCatalogChange(req, res, user, c[1])
    const mc = path.match(/^\/api\/(meta|covers|originals)\/([0-9a-f]{16})$/)
    if (mc && mc[1] === 'originals') {
      if (req.method === 'GET' || req.method === 'HEAD') return handleGetOriginal(req, res, user, mc[2])
      if (req.method === 'PUT') return await handlePutOriginal(req, res, user, mc[2])
    }
    if (mc && mc[1] === 'meta') {
      if (req.method === 'GET') return handleGetMeta(res, user, mc[2])
      if (req.method === 'PUT') return await handlePutMeta(req, res, user, mc[2])
    }
    if (mc && mc[1] === 'covers') {
      if (req.method === 'GET' || req.method === 'HEAD') return handleGetCover(req, res, user, mc[2])
      if (req.method === 'PUT') return await handlePutCover(req, res, user, mc[2])
    }
    if (path === '/api/previews' && req.method === 'GET') return send(res, 200, previewList())
    const pv = path.match(/^\/api\/previews\/([a-z]{2,20})\.m4a$/)
    if (pv && (req.method === 'GET' || req.method === 'HEAD')) return handlePreviewFile(req, res, pv[1])

    // livre et audio : seulement s'il est partagé, à soi, ou dans sa bibliothèque
    const bookId = path.match(/^\/api\/(?:audio|files)\/([0-9a-f]{16})/)?.[1]
    if (bookId && !canAccess(user, bookId)) {
      // envoi du fichier d'un livre tout juste ajouté : la fiche est arrivée juste avant
      if (!(req.method === 'PUT' && inLibrary(user.id, bookId))) return send(res, 403, 'Livre non partagé')
    }
    let a = path.match(/^\/api\/audio\/([0-9a-f]{16})$/)
    if (a && req.method === 'GET') return send(res, 200, audioStatus(a[1]))
    a = path.match(/^\/api\/audio\/([0-9a-f]{16})\/([a-z]{2,20})(\/priority)?$/)
    if (a && req.method === 'POST') return a[3] ? await handleAudioPriority(req, res, a[1], a[2]) : await handleAudioRequest(req, res, a[1], a[2], user)
    a = path.match(/^\/api\/audio\/([0-9a-f]{16})\/([a-z]{2,20})\/(\d{3}\.(?:m4a|json))$/)
    if (a && (req.method === 'GET' || req.method === 'HEAD')) return handleAudioFile(req, res, a[1], a[2], a[3])
    const m = path.match(/^\/api\/files\/([0-9a-f]{16})$/)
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
  console.log(`Serveur Lirr sur le port ${PORT} (${users.users.filter((u) => !u.revoked).length + 1} lecteurs, ${listFiles().length} livres stockés)`)
})
