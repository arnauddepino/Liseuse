import { Icon } from '../ui/Icon'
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
  newCode,
  onStatus,
  redeemCode,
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

const until = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

/** Code court bien lisible, à taper dans l'appli. */
function CodeBox({ code, expiresAt, who }: { code: string; expiresAt: number; who?: string }) {
  return (
    <div class="code-box">
      <div class="code">{code}</div>
      <p class="muted small">
        {who ? `À taper par ${who}` : 'À taper'} dans Lirr, bouton Synchro, « J'ai un code ». Valable jusqu'à {until(expiresAt)}, une seule
        fois.
      </p>
    </div>
  )
}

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
  const [invite, setInvite] = useState<{ name: string; link: string; code: string; expiresAt: number } | null>(null)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  const load = () =>
    listUsers()
      .then(setList)
      .catch((e) => setErr((e as Error).message))
  useEffect(() => {
    load()
  }, [])
  const showInvite = (r: { user: UserInfo; key: string; code: string; codeExpiresAt: number }) => {
    setInvite({ name: r.user.name, link: connectLink({ url: cfg.url, secret: r.key }), code: r.code, expiresAt: r.codeExpiresAt })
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
                showInvite(await renewUserKey(u.id))
              } catch (e) {
                setErr((e as Error).message)
              }
            }}
          >
            {u.revoked ? 'Redonner accès' : 'Nouveau lien'}
          </button>
          {!u.revoked && (
            <button
              title="Connecter un appareil de plus, sans déconnecter les autres"
              onClick={async () => {
                try {
                  const c = await newCode(u.id)
                  setInvite({ name: u.name, link: '', code: c.code, expiresAt: c.codeExpiresAt })
                } catch (e) {
                  setErr((e as Error).message)
                }
              }}
            >
              Code
            </button>
          )}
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
            showInvite(r)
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
            <strong>Connexion de {invite.name}</strong>. Sur iPhone ou iPad, installe d'abord Lirr sur l'écran d'accueil (Safari,
            Partager, « Sur l'écran d'accueil »), puis tape ce code dans l'appli installée :
          </p>
          <CodeBox code={invite.code} expiresAt={invite.expiresAt} who={invite.name} />
          {invite.link && (
            <>
              <p class="muted small">Sur Android ou ordinateur, le lien ou le QR code suffisent (il ne s'affiche qu'une fois) :</p>
              <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvgOf(invite.link) }} />
              <button onClick={() => navigator.clipboard?.writeText(invite.link)}>Copier le lien de {invite.name}</button>
            </>
          )}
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
export function SyncBadge({ onClick, compact }: { onClick: () => void; compact?: boolean }) {
  const s = useSyncStatus()
  const icon = !s.configured ? 'cloud' : s.running ? 'arrows-clockwise' : s.error ? 'cloud-warning' : 'cloud-check'
  if (compact) {
    const state = !s.configured ? 'off' : s.running ? 'busy' : s.error ? 'warn' : 'ok'
    const label = { off: 'Synchronisation : non configurée', busy: 'Synchronisation en cours', warn: `Synchronisation : ${s.error ?? 'erreur'}`, ok: 'Synchronisation : à jour' }[state]
    return (
      <button class={`icon sync-dot ${state}`} onClick={onClick} aria-label={label} title={label}>
        <Icon name={icon} class={s.running ? 'spin' : ''} />
        {state !== 'off' && state !== 'busy' && <span class="dot" aria-hidden="true" />}
      </button>
    )
  }
  return (
    <button class={`sync-badge ${s.error && s.configured ? 'warn' : ''}`} onClick={onClick} title={s.error ?? ''}>
      <Icon name={icon} class={s.running ? 'spin' : ''} /> Synchro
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
  const [myCode, setMyCode] = useState<{ code: string; codeExpiresAt: number } | null>(null)
  const [code, setCode] = useState('')
  const [advanced, setAdvanced] = useState(false)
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

  async function useCode() {
    setBusy(true)
    setMsg('Vérification du code…')
    try {
      const name = await redeemCode(url || DEFAULT_URL, code)
      setCode('')
      setMsg(`Bienvenue ${name} ! Ta bibliothèque se synchronise.`)
    } catch (e) {
      setMsg((e as Error).message)
    }
    setBusy(false)
  }

  const link = cfg ? connectLink(cfg) : ''
  const qrSvg = qr && link ? qrSvgOf(link) : ''

  return (
    <div class="modal-back" onClick={onClose}>
      <div class="modal sync-modal" onClick={(e) => e.stopPropagation()}>
        <h3 class="with-brand">
          <img class="brand on-light" src="./logo-light.svg" alt="" height="28" />
          <img class="brand on-dark" src="./logo-dark.svg" alt="" height="28" />
          Synchronisation
        </h3>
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
                ? (
                    <>
                      <Icon name="warning" /> {s.error}
                    </>
                  )
                : `Dernière synchronisation : ${since(s.lastSyncAt)}`}
          </div>
        )}

        {!cfg && (
          <form
            class="code-entry"
            onSubmit={(e) => {
              e.preventDefault()
              if (code.replace(/[^a-z0-9]/gi, '').length >= 8) useCode()
            }}
          >
            <label class="field">
              <span>J'ai un code</span>
              <input
                value={code}
                placeholder="K7MP-Q2XR"
                onInput={(e) => setCode((e.target as HTMLInputElement).value.toUpperCase())}
                autocomplete="one-time-code"
                autocapitalize="characters"
                spellcheck={false}
                maxLength={12}
              />
            </label>
            <button class="btn-primary" disabled={busy || code.replace(/[^a-z0-9]/gi, '').length < 8}>
              Me connecter
            </button>
          </form>
        )}
        {!cfg && !advanced && (
          <button class="link-button" onClick={() => setAdvanced(true)}>
            Connexion avec l'adresse et la clé
          </button>
        )}
        {(advanced || cfg) && (<>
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
        </>)}
        {msg && <p class="small">{msg}</p>}

        <div class="modal-actions">
          {(advanced || cfg) && (!cfg || cfg.url !== url.trim().replace(/\/+$/, '') || cfg.secret !== secret.trim()) && (
            <button class="btn-primary" disabled={busy || !url || !secret} onClick={save}>
              {cfg ? 'Enregistrer' : 'Connecter cet appareil'}
            </button>
          )}
          {cfg && (
            <>
              <button disabled={s.running} onClick={() => syncNow()}>
                Synchroniser maintenant
              </button>
              <button
                onClick={async () => {
                  if (qr) return setQr(false)
                  setQr(true)
                  setMyCode(await newCode().catch(() => null))
                }}
              >
                {qr ? 'Masquer' : 'Connecter un autre de mes appareils'}
              </button>
            </>
          )}
          {qr && (
            <div class="sync-qr">
              {myCode && <CodeBox code={myCode.code} expiresAt={myCode.codeExpiresAt} />}
              <p class="muted small">Ou, sur Android et ordinateur, scanne ce QR code :</p>
              <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <p class="muted small">
                Scanne ce code avec l'appareil photo de ton autre appareil. Il contient ta clé personnelle : ne le donne pas à un
                autre membre de la famille, il lirait avec ton compte. Sur iPhone et iPad, utilise plutôt le code, dans l'appli
                installée sur l'écran d'accueil.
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
