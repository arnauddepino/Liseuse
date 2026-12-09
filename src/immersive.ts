// Mode immersif sur Android, comme une liseuse : la page occupe tout l'écran, y compris la bande
// de l'appareil photo en haut (l'application installée en « fullscreen » la laisse vide).
// L'API plein écran ne peut être appelée que pendant un geste de l'utilisateur : on la demande au
// premier appui, puis à chaque retour dans l'appli (Android la quitte quand on change d'appli).
// Lirr affiche déjà l'heure et la batterie dans sa ligne d'information.

const installed = () => ['fullscreen', 'standalone', 'minimal-ui'].some((m) => matchMedia(`(display-mode: ${m})`).matches)

export function enterImmersive() {
  if (document.fullscreenElement || !document.fullscreenEnabled) return
  if (!/Android/i.test(navigator.userAgent) || !installed()) return
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
}

/** À appeler une fois : tout appui dans l'appli (hors du livre) relance le mode immersif. */
export function watchImmersive() {
  document.addEventListener('pointerup', enterImmersive, true)
}
