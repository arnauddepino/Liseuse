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
      includeAssets: ['icon.svg', 'logo-light.svg', 'logo-dark.svg', 'wordmark-light.svg', 'wordmark-dark.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Lirr',
        short_name: 'Lirr',
        description: 'Lecteur de livres EPUB',
        lang: 'fr',
        // barre d'état et barre de gestes visibles (notifications, réglages rapides) : la barre d'état
        // prend la couleur du fond de la page (voir applyThemeVars), la barre de gestes celle-ci
        display: 'standalone',
        orientation: 'any',
        background_color: '#32170E', // fond du logo : écran de démarrage sans rupture
        theme_color: '#000000',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          // Android découpe l'icône (cercle, carré arrondi…) : logo réduit dans la zone sûre
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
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
