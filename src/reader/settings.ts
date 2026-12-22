import { BASE_SIZE, harmonizedPercent, textScaleRules } from '../foliate/text-scale.js'
import literataN from '@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url'
import literataI from '@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url'
import literataExtN from '@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url'
import ssN from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2?url'
import ssI from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2?url'
import ahN from '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?url'
import ahI from '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-italic.woff2?url'
import ahB from '@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?url'
import { KV } from '../db'

export type TapAction = 'prev' | 'next' | 'menu' | 'none'
export type ThemeId = 'day' | 'paper' | 'sepia' | 'night' | 'black'

export interface ReaderSettings {
  theme: ThemeId
  font: string // 'publisher' | 'literata' | 'source-serif' | 'atkinson' | 'georgia' | 'system-sans'
  fontSize: number // pourcentage
  lineHeight: number
  paragraphSpacing: number // em
  indent: number // em, -1 = celui du livre
  justify: boolean
  hyphenate: boolean
  publisherStyles: boolean
  marginH: number // px
  marginV: number // px
  maxWidth: number // px, largeur maximale d'une colonne
  columns: 'auto' | '1' | '2'
  flow: 'paginated' | 'scrolled'
  /** défilement automatique : vitesse en lignes par minute */
  autoScrollLpm: number
  animated: boolean
  brightness: number // 0.2 .. 1
  /** 0 = couleur du thème, 100 = blanc pur (thèmes sombres) ou noir pur (thèmes clairs) */
  textContrast: number
  keepAwake: boolean
  tapLeft: TapAction
  tapCenter: TapAction
  tapRight: TapAction
  tapAllNext: boolean // une main : tout l'écran avance, sauf le bord gauche
  brightnessGesture: boolean
  volumeKeys: boolean
  showClock: boolean
  showBattery: boolean
  showChapter: boolean
  showPages: boolean
  showPercent: boolean
  showTimeLeft: boolean
  /** Audio des livres sur l'appareil : jamais supprimé automatiquement, ou supprimé quand le livre est terminé */
  audioCleanup: 'never' | 'finished'
}

const BASE_DEFAULTS: ReaderSettings = {
  theme: 'sepia',
  font: 'literata',
  fontSize: 100,
  lineHeight: 1.5,
  paragraphSpacing: 0.4,
  indent: 1.5,
  justify: true,
  hyphenate: true,
  publisherStyles: false,
  marginH: 24,
  marginV: 36,
  maxWidth: 720,
  columns: 'auto',
  flow: 'paginated',
  autoScrollLpm: 25,
  animated: true,
  brightness: 1,
  textContrast: 0,
  keepAwake: true,
  tapLeft: 'prev',
  tapCenter: 'menu',
  tapRight: 'next',
  tapAllNext: false,
  brightnessGesture: true,
  volumeKeys: true,
  showClock: true,
  showBattery: true,
  showChapter: true,
  showPages: true,
  showPercent: true,
  showTimeLeft: true,
  audioCleanup: 'never',
}

/** Téléphone : texte plus grand, marges fines, texte au contraste maximal et page sans barre d'infos. */
export const PHONE_DEFAULTS: Partial<ReaderSettings> = {
  fontSize: 140,
  marginH: 12,
  textContrast: 100,
  showClock: false,
  showBattery: false,
  showChapter: false,
  showPages: false,
  showPercent: false,
  showTimeLeft: false,
}

/** Écran tactile dont le petit côté fait moins de 600 px, dans les deux orientations : un téléphone, pas une tablette. */
const isPhone = () => matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600

/** Réglages de départ de cet appareil, aussi ceux de « Rétablir » et du double appui sur un curseur. */
export const DEFAULTS: ReaderSettings = isPhone() ? { ...BASE_DEFAULTS, ...PHONE_DEFAULTS } : BASE_DEFAULTS

export const THEMES: Record<ThemeId, { label: string; bg: string; fg: string; link: string; ui: string; dark: boolean }> = {
  day: { label: 'Jour', bg: '#FFFFFF', fg: '#1D1D1D', link: '#1F5FA8', ui: '#F3F2EF', dark: false },
  paper: { label: 'Papier', bg: '#EFEDE8', fg: '#262626', link: '#2F5E8E', ui: '#E4E1DA', dark: false },
  sepia: { label: 'Sépia', bg: '#F5EDDC', fg: '#3A2E1F', link: '#A84600', ui: '#EADFC8', dark: false },
  night: { label: 'Nuit', bg: '#1E1D1B', fg: '#CFC9BD', link: '#FF8A3D', ui: '#2A2826', dark: true },
  black: { label: 'Noir', bg: '#000000', fg: '#A9A49B', link: '#FF8A3D', ui: '#111111', dark: true },
}

/** Couleur du texte : celle du thème, rapprochée du blanc (ou du noir) selon le réglage Contraste. */
export function textColor(s: ReaderSettings): string {
  const t = THEMES[s.theme]
  const k = Math.min(100, Math.max(0, s.textContrast ?? 0)) / 100
  if (!k) return t.fg
  const target = t.dark ? 255 : 0
  const ch = [1, 3, 5].map((i) => parseInt(t.fg.slice(i, i + 2), 16))
  return '#' + ch.map((c) => Math.round(c + (target - c) * k).toString(16).padStart(2, '0')).join('').toUpperCase()
}

export const FONTS: { id: string; label: string; family: string }[] = [
  { id: 'publisher', label: 'Du livre', family: '' },
  { id: 'literata', label: 'Literata', family: "'Literata Liseuse', Georgia, serif" },
  { id: 'source-serif', label: 'Source Serif', family: "'Source Serif Liseuse', Georgia, serif" },
  { id: 'georgia', label: 'Georgia', family: 'Georgia, serif' },
  { id: 'atkinson', label: 'Atkinson', family: "'Atkinson Liseuse', system-ui, sans-serif" },
  { id: 'system-sans', label: 'Sans serif', family: 'system-ui, -apple-system, Roboto, sans-serif' },
]

export const HIGHLIGHT_COLORS: Record<string, { label: string; color: string }> = {
  yellow: { label: 'Jaune', color: '#F4D03F' },
  green: { label: 'Vert', color: '#7BC67E' },
  blue: { label: 'Bleu', color: '#6FA8DC' },
  pink: { label: 'Rose', color: '#F08CB4' },
  purple: { label: 'Violet', color: '#B48CDB' },
}

const abs = (u: string) => new URL(u, location.href).href

export const fontFaces = () => `
@font-face { font-family: 'Literata Liseuse'; font-style: normal; font-weight: 200 900; src: url(${abs(literataN)}) format('woff2'); unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }
@font-face { font-family: 'Literata Liseuse'; font-style: normal; font-weight: 200 900; src: url(${abs(literataExtN)}) format('woff2'); unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }
@font-face { font-family: 'Literata Liseuse'; font-style: italic; font-weight: 200 900; src: url(${abs(literataI)}) format('woff2'); }
@font-face { font-family: 'Source Serif Liseuse'; font-style: normal; font-weight: 200 900; src: url(${abs(ssN)}) format('woff2'); }
@font-face { font-family: 'Source Serif Liseuse'; font-style: italic; font-weight: 200 900; src: url(${abs(ssI)}) format('woff2'); }
@font-face { font-family: 'Atkinson Liseuse'; font-style: normal; font-weight: 400; src: url(${abs(ahN)}) format('woff2'); }
@font-face { font-family: 'Atkinson Liseuse'; font-style: italic; font-weight: 400; src: url(${abs(ahI)}) format('woff2'); }
@font-face { font-family: 'Atkinson Liseuse'; font-style: normal; font-weight: 700; src: url(${abs(ahB)}) format('woff2'); }
`

/**
 * Feuilles de style injectées dans le livre. La première passe avant le CSS de l'éditeur,
 * la seconde après : on choisit selon « respecter la mise en page du livre ».
 * `bodySize` : taille du corps du texte prévue par le livre (voir textBase.ts), ramenée à la même
 * valeur pour tous, sauf si la mise en page de l'éditeur est demandée.
 */
export function bookCSS(s: ReaderSettings, bodySize = BASE_SIZE): [string, string] {
  const size = s.publisherStyles ? s.fontSize : harmonizedPercent(s.fontSize, bodySize)
  const t = THEMES[s.theme]
  const family = FONTS.find((f) => f.id === s.font)?.family ?? ''
  const imp = s.publisherStyles ? '' : ' !important'
  const base = `
${fontFaces()}
@namespace epub "http://www.idpf.org/2007/ops";
html { color-scheme: ${t.dark ? 'dark' : 'light'}; }
html, body { background: ${t.bg} !important; color: ${textColor(s)} !important; }
${textScaleRules(size)}
a:link, a:visited { color: ${t.link} !important; }
pre { white-space: pre-wrap !important; }
img, svg, video { max-width: 100%; height: auto; object-fit: contain; }
${t.dark ? 'img { filter: brightness(0.85); }' : ''}
aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
/* appels de note : zone à toucher plus large que le petit chiffre */
sup > a[href], a[href] > sup, a[epub|type~="noteref"] { position: relative; }
sup > a[href]::after, a[href] > sup::after, a[epub|type~="noteref"]:not(:has(sup)):not(sup > a)::after { content: ''; position: absolute; inset: -14px -10px; }
::selection { background: ${t.dark ? 'rgba(217,178,106,0.45)' : 'rgba(140,90,20,0.25)'}; }
`
  const layout = `
${family ? `body, p, li, blockquote, dd, div, span, td { font-family: ${family}${imp}; }` : ''}
body *:not(h1):not(h2):not(h3):not(h4) { color: inherit${imp}; }
p, li, blockquote, dd {
  line-height: ${s.lineHeight}${imp};
  text-align: ${s.justify ? 'justify' : 'start'}${imp};
  -webkit-hyphens: ${s.hyphenate ? 'auto' : 'manual'}; hyphens: ${s.hyphenate ? 'auto' : 'manual'};
  -webkit-hyphenate-limit-before: 3; -webkit-hyphenate-limit-after: 2; hyphenate-limit-chars: 6 3 2;
  widows: 2; orphans: 2;
}
body { padding: 0${imp}; }
p { margin-top: 0${imp}; margin-bottom: ${s.paragraphSpacing}em${imp}; margin-left: 0${imp}; margin-right: 0${imp};
  ${s.indent >= 0 ? `text-indent: ${s.indent}em${imp};` : ''} }
h1 + p, h2 + p, h3 + p, hr + p { text-indent: 0${imp}; }
[align="left"] { text-align: left; } [align="right"] { text-align: right; }
[align="center"] { text-align: center; } [align="justify"] { text-align: justify; }
`
  // Mise en page du livre respectée : nos réglages passent avant son CSS (il a le dernier mot).
  return s.publisherStyles ? [base + layout, ''] : [base, layout]
}

export const loadSettings = () => KV.get<ReaderSettings>('settings', DEFAULTS).then((s) => ({ ...DEFAULTS, ...s }))
export const saveSettings = (s: ReaderSettings) => KV.set('settings', s)

/**
 * Réglages du texte qu'un livre peut garder pour lui (« Uniquement pour ce livre ») : police,
 * taille, espacements, marges. Le thème, les gestes et l'écran restent communs à tous les livres.
 */
export const BOOK_KEYS = [
  'font',
  'fontSize',
  'lineHeight',
  'paragraphSpacing',
  'indent',
  'justify',
  'hyphenate',
  'publisherStyles',
  'marginH',
  'textContrast',
] as const satisfies readonly (keyof ReaderSettings)[]

export type BookStyle = Partial<Pick<ReaderSettings, (typeof BOOK_KEYS)[number]>>

export const pickBookStyle = (s: ReaderSettings): BookStyle =>
  Object.fromEntries(BOOK_KEYS.map((k) => [k, s[k]])) as BookStyle

/** Réglages propres à un livre, ou null s'il suit les réglages communs. */
export const loadBookStyle = (bookId: string) => KV.get<BookStyle | null>(`bookStyle:${bookId}`, null)
export const saveBookStyle = (bookId: string, v: BookStyle | null) => KV.set(`bookStyle:${bookId}`, v)

/** Espacements tout faits (interligne et espace entre paragraphes) du panneau Texte. */
export const SPACING_PRESETS: { id: string; label: string; lineHeight: number; paragraphSpacing: number }[] = [
  { id: 'tight', label: 'Serré', lineHeight: 1.3, paragraphSpacing: 0.2 },
  { id: 'normal', label: 'Normal', lineHeight: 1.5, paragraphSpacing: 0.4 },
  { id: 'airy', label: 'Aéré', lineHeight: 1.8, paragraphSpacing: 0.8 },
]

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}
const hex = (c: number[]) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')

/**
 * Couleur des textes secondaires (auteur, précisions, onglets inactifs, ligne d'infos) : le texte
 * du thème mêlé au fond, juste assez pour rester à 4,6:1 au moins sur le fond et sur la couleur
 * des panneaux (WCAG AA). Une vraie couleur plutôt qu'une transparence, dont le contraste réel
 * dépendait de ce qu'il y avait derrière.
 */
export function secondaryColor(fg: string, bg: string, ui: string): string {
  const f = rgb(fg)
  const b = rgb(bg)
  const u = rgb(ui)
  for (let k = 0.55; k < 1; k += 0.01) {
    const c = f.map((v, i) => v * k + b[i] * (1 - k))
    if (ratio(c, b) >= 4.6 && ratio(c, u) >= 4.6) return hex(c)
  }
  return fg
}

/** Couleurs de l'interface (bibliothèque comprise) alignées sur le thème de lecture. */
export function applyThemeVars(s: ReaderSettings) {
  const t = THEMES[s.theme]
  const root = document.documentElement
  root.style.setProperty('--book-bg', t.bg)
  root.style.setProperty('--book-fg', textColor(s))
  root.style.setProperty('--book-fg-2', secondaryColor(textColor(s), t.bg, t.ui))
  root.style.setProperty('--book-ui', t.ui)
  root.dataset.dark = t.dark ? '1' : '0'
  // barre d'état d'Android dans la couleur du fond de la page : elle se fond dans le livre, comme
  // dans une liseuse (icônes visibles, pas de bandeau distinct)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.bg)
}
