import test from 'node:test'
import assert from 'node:assert/strict'
import { fullHeight } from '../src/immersive.ts'

test("iOS installé : la hauteur retirée par la barre d'état est rendue au lecteur", () => {
  assert.equal(fullHeight(793, 852, 59, true), 852, 'iPhone 15 Pro : 852 et non 793')
  assert.equal(fullHeight(852, 852, 59, true), 852, 'défaut absent ou déjà compensé : rien à ajouter')
  assert.equal(fullHeight(393, 393, 0, true), 393, 'paysage')
  assert.equal(fullHeight(500, 852, 59, true), 500, 'écart plus grand que la barre (fenêtre iPad) : on ne touche à rien')
  assert.equal(fullHeight(793, 852, 59, false), 793, 'ailleurs que sur iOS installé : inchangé')
})
