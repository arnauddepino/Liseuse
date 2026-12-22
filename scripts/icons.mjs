// Génère src/ui/icons.ts à partir de @phosphor-icons/core (graisse Bold, et Fill pour les états pleins).
// Usage : node scripts/icons.mjs   (relancer après avoir ajouté un nom ci-dessous)
import { readFileSync, writeFileSync } from 'node:fs'

const BOLD = [
  'arrow-left', 'file-text', 'headphones', 'magnifying-glass', 'bookmark-simple',
  'caret-double-left', 'caret-double-right', 'list-bullets', 'note-pencil', 'text-aa',
  'battery-charging', 'skip-back', 'skip-forward', 'play', 'pause', 'stop',
  'magnifying-glass-minus', 'magnifying-glass-plus', 'plus', 'cloud-check', 'cloud-warning',
  'arrows-clockwise', 'x', 'warning', 'cloud', 'copy', 'share-network', 'trash', 'arrow-down', 'arrow-up', 'scroll', 'minus', 'caret-down', 'check', 'dots-three-vertical',
  'hand-tap', 'info', 'columns', 'device-mobile', 'arrow-counter-clockwise', 'gear-six', 'dots-three', 'book-open', 'arrows-down-up', 'caret-left', 'arrow-u-up-left',
]
const FILL = ['bookmark-simple', 'play']

const inner = (weight, name) => {
  const svg = readFileSync(
    `node_modules/@phosphor-icons/core/assets/${weight}/${name}${weight === 'regular' ? '' : '-' + weight}.svg`,
    'utf8',
  )
  return svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
}

const entries = [
  ...BOLD.map((n) => [n, inner('bold', n)]),
  ...FILL.map((n) => [n + '-fill', inner('fill', n)]),
]
const out = `// Fichier généré par scripts/icons.mjs : ne pas modifier à la main.
// Icônes Phosphor (https://phosphoricons.com), licence MIT.
export const ICONS = {
${entries.map(([n, s]) => `  '${n}': ${JSON.stringify(s)},`).join('\n')}
} as const

export type IconName = keyof typeof ICONS
`
writeFileSync('src/ui/icons.ts', out)
console.log(entries.length, 'icônes')
