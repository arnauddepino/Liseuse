import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version) },
  plugins: [
    preact(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Lirr',
        short_name: 'Lirr',
        description: 'Lecteur de livres EPUB',
        lang: 'fr',
        // plein écran, comme une liseuse : pas de barre d'état ni de bande de navigation par gestes
        // (un glissement depuis le bord les fait réapparaître ; Lirr affiche déjà l'heure et la batterie).
        // La bande de l'appareil photo est occupée à son tour au premier appui (voir immersive.ts).
        display: 'fullscreen',
        orientation: 'any',
        background_color: '#F5EDDC',
        // couleur des barres système quand elles réapparaissent (celle des barres du thème Noir)
        theme_color: '#111111',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,svg,png}'],
        globIgnores: ['**/pdfjs/**', '**/pdf-*.js'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
  ],
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
})
