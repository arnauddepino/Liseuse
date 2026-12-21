// Dimensions de l'écran pour le lecteur.
// L'application est affichée avec sa barre d'état et sa barre de gestes (manifeste « standalone »).
// Si l'écran passe en plein écran (Android le fait parfois), une barre système qui apparaît un
// instant ne doit pas faire sauter la page.

// ------------------------------------------------------------------ dimensions stables
// Quand on fait apparaître la barre d'état d'un glissement, Android change un instant la taille
// de l'écran et ses zones sûres : la page se recalculait, d'où un petit saut. On retient donc les
// plus grandes valeurs vues (hauteur, bande de l'appareil photo) tant que le plein écran dure, et
// on ne les remet à zéro qu'en tournant l'écran ou en sortant du plein écran.

export interface Safe {
  top: number
  bottom: number
}

// iPhone et iPad, appli installée : avec la barre d'état transparente, iOS annonce une hauteur trop
// courte, amputée de cette barre (défaut WebKit 301108), d'où une bande vide sous le menu. Seule
// l'unité « lvh » donne la vraie hauteur de l'écran. styles.css agrandit la page d'autant (règle
// « ios-app ») ; ici, on donne au lecteur la même hauteur.
const iosApp = (navigator as Navigator & { standalone?: boolean }).standalone === true

/** Hauteur de la fenêtre, corrigée du manque d'iOS (jamais plus que la barre d'état). */
export function fullHeight(inner: number, large: number, safeTop: number, ios: boolean) {
  const missing = large - inner
  return ios && missing > 0 && missing <= safeTop + 1 ? large : inner
}

let probe: HTMLDivElement | null = null
let tall: HTMLDivElement | null = null
let orientation = ''
let fullscreen = false
let safe: Safe = { top: 0, bottom: 0 }
let height = 0
const listeners = new Set<(s: Safe) => void>()

function measure(): Safe {
  if (!probe) {
    probe = document.createElement('div')
    probe.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
    document.body.append(probe)
    tall = document.createElement('div')
    tall.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none'
    document.body.append(tall)
  }
  const cs = getComputedStyle(probe)
  return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 }
}

function update() {
  const o = screen.orientation?.type ?? (innerWidth > innerHeight ? 'landscape' : 'portrait')
  const fs = !!document.fullscreenElement
  // nouvelle orientation, ou entrée / sortie du plein écran : on repart de zéro
  if (o !== orientation || fs !== fullscreen) {
    orientation = o
    fullscreen = fs
    safe = { top: 0, bottom: 0 }
    height = 0
  }
  const m = measure()
  // hors plein écran (ordinateur, navigateur), on suit simplement la fenêtre
  const next = fs ? { top: Math.max(safe.top, m.top), bottom: Math.max(safe.bottom, m.bottom) } : m
  const full = fullHeight(innerHeight, tall?.offsetHeight ?? 0, m.top, iosApp)
  height = fs ? Math.max(height, full) : full
  const root = document.documentElement.style
  root.setProperty('--safe-top', `${next.top}px`)
  root.setProperty('--safe-bottom', `${next.bottom}px`)
  root.setProperty('--app-h', `${height}px`)
  if (next.top !== safe.top || next.bottom !== safe.bottom) {
    safe = next
    for (const l of listeners) l(safe)
  }
}

export const getSafe = () => safe
export function onSafe(fn: (s: Safe) => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** À appeler une fois au démarrage. */
export function watchImmersive() {
  window.addEventListener('resize', update)
  document.addEventListener('fullscreenchange', () => requestAnimationFrame(update))
  screen.orientation?.addEventListener?.('change', update)
  if (iosApp) {
    document.documentElement.classList.add('ios-app')
    // iOS ajuste parfois ses mesures après le lancement ou au retour dans l'appli, sans le signaler
    window.addEventListener('pageshow', update)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && update())
    for (const ms of [100, 500, 1500]) window.setTimeout(update, ms)
  }
  update()
}
