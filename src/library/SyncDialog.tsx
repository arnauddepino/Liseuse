import { useEffect, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import {
  DEFAULT_URL,
  connectLink,
  createUser,
  getConfig,
  getMe,
  getStatus,
  listUsers,
  onStatus,
  renewUserKey,
  revokeUser,
  setConfig,
  syncNow,
  testConfig,
  type Me,
  type SyncConfig,
  type SyncStatus,
  type UserInfo,
} from '../sync'

function qrSvgOf(text: string) {
  const q = qrcode(0, 'M')
  q.addData(text)
  q.make()
  return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })
}

/** Accès de la famille : réservé à l'administrateur. */
function FamilyAdmin({ cfg }: { cfg: SyncConfig }) {
  const [list, setList] = useState<UserInfo[] | null>(null)
  const [name, setName] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [invite, setInvite] = useState<{ name: string; link: string } | null>(null)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  const load = () =>
    listUsers()
      .then(setList)
      .catch((e) => setErr((e as Error).message))
  useEffect(() => {
    load()
  }, [])
  const showInvite = (u: UserInfo, key: string) => {
    setInvite({ name: u.name, link: connectLink({ url: cfg.url, secret: key }) })
    load()
  }
  return (
    <div class="family-admin">
      <h4>Famille</h4>
      <p class="muted small">
        Chaque personne a son propre lien de connexion : sa bibliothèque, sa progression et ses notes restent à elle. Les
        livres partagés sont visibles par tous dans l'onglet Famille.
      </p>
      {list?.map((u) => (
        <div class={`person ${u.revoked ? 'revoked' : ''}`} key={u.id}>
          <div class="who">
            {u.name}
            <small>{u.revoked ? 'accès coupé' : `${u.books} livre${u.books > 1 ? 's' : ''} dans sa bibliothèque`}</small>
          </div>
          <button
            onClick={async () => {
              try {
                const r = await renewUserKey(u.id)
                showInvite(r.user, r.key)
              } catch (e) {
                setErr((e as Error).message)
              }
            }}
          >
            {u.revoked ? 'Redonner accès' : 'Nouveau lien'}
          </button>
          {!u.revoked && (
            <button
              class="danger"
              onClick={async () => {
                if (confirmRevoke !== u.id) return setConfirmRevoke(u.id)
                setConfirmRevoke(null)
                await revokeUser(u.id).catch((e) => setErr((e as Error).message))
                if (invite?.name === u.name) setInvite(null)
                load()
              }}
            >
              {confirmRevoke === u.id ? 'Confirmer' : "Couper l'accès"}
            </button>
          )}
        </div>
      ))}
      {list && list.length === 0 && <p class="small muted">Personne d'autre pour l'instant.</p>}
      <form
        class="add-person"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim()) return
          try {
            const r = await createUser(name.trim())
            setName('')
            showInvite(r.user, r.key)
          } catch (e) {
            setErr((e as Error).message)
          }
        }}
      >
        <input placeholder="Prénom" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} maxLength={40} />
        <button class="btn-primary" disabled={!name.trim()}>
          Ajouter
        </button>
      </form>
      {err && <p class="small warn-text">{err}</p>}
      {invite && (
        <div class="sync-qr">
          <p class="small">
            <strong>Lien de {invite.name}</strong> : à lui transmettre à lui seul (scan du code, ou lien copié dans un message).
            Il ne s'affiche qu'une fois ; en cas de perte, crée un nouveau lien.
          </p>
          <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvgOf(invite.link) }} />
          <button onClick={() => navigator.clipboard?.writeText(invite.link)}>Copier le lien de {invite.name}</button>
          <button onClick={() => setInvite(null)}>Masquer</button>
        </div>
      )}
    </div>
  )
}

export function useSyncStatus() {
  const [s, setS] = useState<SyncStatus>(getStatus)
  useEffect(() => {
    const off = onStatus(setS)
    return () => {
      off()
    }
  }, [])
  return s
}

export const since = (t: number) => {
  if (!t) return 'jamais'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "à l'instant"
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`
  return new Date(t).toLocaleDateString('fr-FR')
}

/** Petit bouton d'état dans l'en-tête de la bibliothèque. */
export function SyncBadge({ onClick }: { onClick: () => void }) {
  const s = useSyncStatus()
  const label = !s.configured ? 'Synchro' : s.running ? 'Synchro…' : s.error ? 'Synchro ⚠' : 'Synchro ✓'
  return (
    <button class={`sync-badge ${s.error && s.configured ? 'warn' : ''}`} onClick={onClick} title={s.error ?? ''}>
      {label}
    </button>
  )
}

export function SyncDialog({ onClose, justConnected }: { onClose: () => void; justConnected?: boolean }) {
  const s = useSyncStatus()
  const [cfg, setCfg] = useState<SyncConfig | null>(null)
  const [url, setUrl] = useState(DEFAULT_URL)
  const [secret, setSecret] = useState('')
  const [msg, setMsg] = useState<string | null>(justConnected ? 'Appareil connecté : la synchronisation démarre.' : null)
  const [busy, setBusy] = useState(false)
  const [qr, setQr] = useState(false)
  const [me, setMe] = useState<Me | null>(null)
  useEffect(() => {
    getMe().then(setMe)
  }, [s.lastSyncAt, s.configured])

  useEffect(() => {
    getConfig().then((c) => {
      setCfg(c)
      if (c) {
        setUrl(c.url)
        setSecret(c.secret)
      }
    })
  }, [s.configured])

  async function save() {
    setBusy(true)
    setMsg('Vérification…')
    const err = await testConfig({ url, secret })
    if (err) {
      setMsg(err)
      setBusy(false)
      return
    }
    setMsg('Connecté : première synchronisation en cours…')
    const c = { url, secret }
    setCfg(c)
    await setConfig(c)
    setBusy(false)
    setMsg(null)
  }

  const link = cfg ? connectLink(cfg) : ''
  const qrSvg = qr && link ? qrSvgOf(link) : ''

  return (
    <div class="modal-back" onClick={onClose}>
      <div class="modal sync-modal" onClick={(e) => e.stopPropagation()}>
        <h3>Synchronisation</h3>
        <p class="muted small">
          Livres, positions de lecture, surlignages, notes et signets sont partagés entre tes appareils via le serveur. Les
          réglages d'affichage restent propres à chaque appareil.
        </p>

        {cfg && me && (
          <p class="small">
            Connecté en tant que <strong>{me.name}</strong>
            {me.admin ? ' (administrateur)' : ''}
          </p>
        )}
        {cfg && (
          <div class="sync-state">
            {s.running
              ? s.detail ?? 'Synchronisation en cours…'
              : s.error
                ? `⚠ ${s.error}`
                : `Dernière synchronisation : ${since(s.lastSyncAt)}`}
          </div>
        )}

        <label class="field">
          <span>Adresse du serveur</span>
          <input value={url} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} autocomplete="off" spellcheck={false} />
        </label>
        <label class="field">
          <span>Clé secrète</span>
          <input
            type="password"
            value={secret}
            onInput={(e) => setSecret((e.target as HTMLInputElement).value)}
            autocomplete="off"
            spellcheck={false}
          />
        </label>
        {msg && <p class="small">{msg}</p>}

        <div class="modal-actions">
          {(!cfg || cfg.url !== url.trim().replace(/\/+$/, '') || cfg.secret !== secret.trim()) && (
            <button class="btn-primary" disabled={busy || !url || !secret} onClick={save}>
              {cfg ? 'Enregistrer' : 'Connecter cet appareil'}
            </button>
          )}
          {cfg && (
            <>
              <button disabled={s.running} onClick={() => syncNow()}>
                Synchroniser maintenant
              </button>
              <button onClick={() => setQr(!qr)}>{qr ? 'Masquer le code' : 'Connecter un autre de mes appareils'}</button>
            </>
          )}
          {qr && (
            <div class="sync-qr">
              <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <p class="muted small">
                Scanne ce code avec l'appareil photo de ton autre appareil. Il contient ta clé personnelle : ne le donne pas à un
                autre membre de la famille, il lirait avec ton compte. Sur iPad, si
                l'appli est installée sur l'écran d'accueil, saisis plutôt l'adresse et la clé dans l'appli elle-même.
              </p>
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(link)
                  setMsg('Lien de connexion copié.')
                }}
              >
                Copier le lien de connexion
              </button>
            </div>
          )}
          {cfg && (
            <button
              class="danger"
              onClick={async () => {
                await setConfig(null)
                setCfg(null)
                setSecret('')
                setQr(false)
                setMsg('Synchronisation désactivée sur cet appareil. Tes livres restent ici.')
              }}
            >
              Déconnecter cet appareil
            </button>
          )}
          <button onClick={onClose}>Fermer</button>
        </div>
        {cfg && me?.admin && <FamilyAdmin cfg={cfg} />}
      </div>
    </div>
  )
}
