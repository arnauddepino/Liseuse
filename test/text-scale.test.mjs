// Taille du texte : elle doit agir aussi sur les livres dont le CSS fixe des tailles absolues
// (« La mort d'Ivan Ilitch » : tous les paragraphes en `font-size: medium`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dominantSize, harmonizedPercent, scaleCSS, scaleHTML, textScaleRules } from '../src/foliate/text-scale.js'

const x = (v) => `calc(${v} * var(--lirr-text-scale, 1))`

test('mots clés et longueurs absolues suivent le réglage, en gardant leurs proportions', () => {
  assert.equal(scaleCSS('.dev-txt-j { font-size: medium; text-indent: 20px;}'), `.dev-txt-j { font-size: ${x('16px')}; text-indent: 20px;}`)
  assert.equal(scaleCSS('.chap-n{font-size:large}'), `.chap-n{font-size:${x('18px')}}`)
  assert.equal(scaleCSS('p{font-size : 12pt !important}'), `p{font-size : ${x('12pt')} !important}`)
  assert.equal(scaleCSS('p{font-size:.9rem}'), `p{font-size:${x('.9rem')}}`)
  assert.equal(scaleCSS('p{font-size:XX-Small}'), `p{font-size:${x('9px')}}`)
  assert.equal(scaleCSS('p{font-size:calc(1rem + 2px)}'), `p{font-size:calc(${x('1rem')} + ${x('2px')})}`)
})

test('les tailles relatives héritent déjà du réglage : inchangées', () => {
  for (const v of ['1.2em', '75%', 'smaller', 'larger', 'inherit', 'mediul'])
    assert.equal(scaleCSS(`p{font-size:${v}}`), `p{font-size:${v}}`)
  assert.equal(scaleCSS('p{line-height:1.4}'), 'p{line-height:1.4}')
})

test('interligne absolu et raccourci font', () => {
  assert.equal(scaleCSS('p{line-height:14pt}'), `p{line-height:${x('14pt')}}`)
  assert.equal(scaleCSS('p{font:italic 700 12px/14px "Small 10px",serif}'), `p{font:italic 700 ${x('12px')}/${x('14px')} "Small 10px",serif}`)
  assert.equal(scaleCSS('p{font:small-caps medium/1.2 serif}'), `p{font:small-caps ${x('16px')}/1.2 serif}`)
})

test('le reste de la feuille est intact, et une seconde passe ne change rien', () => {
  const css = '@font-face{font-family:Medium;src:url(a-12px.ttf)} .medium{margin:12px;--my-font-size:12px}'
  assert.equal(scaleCSS(css), css)
  const once = scaleCSS('p{font-size:12px}')
  assert.equal(scaleCSS(once), once)
})

test('pages : <style> et attributs style, jamais le texte du livre', () => {
  assert.equal(scaleHTML('<style type="text/css">p{font-size:12px}</style>'), `<style type="text/css">p{font-size:${x('12px')}}</style>`)
  assert.equal(scaleHTML('<p class="a" style="font-size:12px">x</p>'), `<p class="a" style="font-size:${x('12px')}">x</p>`)
  const prose = '<p>Écrire style="font-size:12px" ou font-size: medium;</p>'
  assert.equal(scaleHTML(prose), prose)
})

test('le réglage pilote la variable, et le lecteur branche bien la conversion', () => {
  assert.match(textScaleRules(150), /body \{ font-size: 150% !important; --lirr-text-scale: 1\.5; \}/)
  assert.match(textScaleRules(150), /svg \{ --lirr-text-scale: 1; \}/)
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  assert.match(src('reader/settings.ts'), /\$\{textScaleRules\(size\)\}/)
  assert.match(src('foliate/paginator.js'), /then\(data => scaleCSS\(data\)/)
  assert.match(src('foliate/paginator.js'), /then\(scaleHTML\)/)
})

test('un même réglage donne la même taille de texte dans tous les livres', () => {
  for (const base of [10, 13, 13.6, 16, 18.7, 24])
    assert.ok(Math.abs((base * harmonizedPercent(140, base)) / 100 - 22.4) < 0.01, `base ${base}`)
  assert.equal(harmonizedPercent(140, 16), 140)
  assert.equal(harmonizedPercent(100, 1), 250) // mesure aberrante : agrandissement limité
})

test('corps du texte : la taille qui couvre le plus de caractères', () => {
  // beaucoup de notes courtes et de titres, mais le récit l'emporte
  const notes = Array.from({ length: 50 }, () => [12, 80])
  assert.equal(dominantSize([[28, 40], ...notes, [18.66, 9000], [18.7, 4000]]), 18.7)
  assert.equal(dominantSize([[30, 60]]), 16) // livre d'images : pas assez de texte pour juger
  assert.equal(dominantSize([]), 16)
})
