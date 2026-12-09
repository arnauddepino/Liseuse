import { overlayDepth } from './ui/backstack'
import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { Library } from './library/Library'
import { Reader } from './reader/Reader'
import './styles.css'
import { applyThemeVars, loadSettings } from './reader/settings'
import { consumeConnectLink, startAutoSync } from './sync'
import { startAudioMaintenance } from './audio/offline'
import { watchImmersive } from './immersive'

loadSettings().then(applyThemeVars)

// Ouverture par un lien « Connecter un autre appareil » : on enregistre la configuration
let connecting = /^#\/connexion\?/.test(location.hash)
consumeConnectLink().finally(() => startAutoSync())
startAudioMaintenance()

const parse = () => {
  const m = location.hash.match(/^#\/livre\/([0-9a-f]+)/)
  return m ? m[1] : null
}

function App() {
  const [bookId, setBookId] = useState<string | null>(parse)
  useEffect(() => {
    const on = () => setBookId(parse())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  // Demande au navigateur de ne pas effacer la bibliothèque en cas de manque de place
  useEffect(() => {
    navigator.storage?.persist?.().catch(() => {})
  }, [])
  if (bookId)
    return (
      <Reader
        key={bookId}
        bookId={bookId}
        onClose={() => {
          // les panneaux encore ouverts ont chacun leur entrée d'historique : on remonte au-dessus
          if (history.length > 1 && location.hash.startsWith('#/livre/')) history.go(-(overlayDepth() + 1))
          else location.hash = ''
        }}
      />
    )
  // fenêtre « Appareil connecté » montrée une seule fois, pas à chaque retour à la bibliothèque
  const justConnected = connecting
  connecting = false
  return <Library justConnected={justConnected} onOpen={(id) => (location.hash = `#/livre/${id}`)} />
}

watchImmersive()
render(<App />, document.getElementById('app')!)
