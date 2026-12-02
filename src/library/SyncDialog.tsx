import { useEffect, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import { DEFAULT_URL, connectLink, getConfig, getStatus, onStatus, setConfig, syncNow, testConfig, type SyncConfig, type SyncStatus } from '../sync'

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
  const qrSvg = (() => {
    if (!qr || !link) return ''
    const q = qrcode(0, 'M')
    q.addData(link)
    q.make()
    return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })
  })()

  return (
    <div class="modal-back" onClick={onClose}>
      <div class="modal sync-modal" onClick={(e) => e.stopPropagation()}>
        <h3>Synchronisation</h3>
        <p class="muted small">
          Livres, positions de lecture, surlignages, notes et signets sont partagés entre tes appareils via ton serveur. Les
          réglages d'affichage restent propres à chaque appareil.
        </p>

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
              <button onClick={() => setQr(!qr)}>{qr ? 'Masquer le code' : 'Connecter un autre appareil'}</button>
            </>
          )}
          {qr && (
            <div class="sync-qr">
              <div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              <p class="muted small">
                Scanne ce code avec l'appareil photo de l'autre appareil. Il contient ta clé : ne le partage pas. Sur iPad, si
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
      </div>
    </div>
  )
}
