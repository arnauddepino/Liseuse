// Le découpage en phrases ne doit pas couper après une abréviation : la voix recevrait
// « voir chap. » puis « IV, p. » puis « 12. » et lirait des bouts de phrase.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { sentences } = await import('../src/audio/extract.ts')
const cut = (t: string) => sentences(t).map(([a, b]) => t.slice(a, b).trim())

test('pas de coupure après chap., p., pp., art., fig., §', () => {
  assert.deepEqual(cut('Voir chap. IV, p. 12 et pp. 46 à 50. La suite.'), ['Voir chap. IV, p. 12 et pp. 46 à 50.', 'La suite.'])
  assert.deepEqual(cut("Selon l'art. 1240, § 2."), ["Selon l'art. 1240, § 2."])
  assert.deepEqual(cut('Cf. la fig. 3. Ensuite.'), ['Cf. la fig. 3.', 'Ensuite.'])
})

test('pas de coupure après un titre : M., MM., Dr', () => {
  assert.deepEqual(cut('M. Dupont arrive. Il sort.'), ['M. Dupont arrive.', 'Il sort.'])
  assert.deepEqual(cut('Le Dr Morel et MM. Martin sont là.'), ['Le Dr Morel et MM. Martin sont là.'])
})

test('« av. J.-C. » reste entier, mais la phrase suivante est bien séparée', () => {
  assert.deepEqual(cut('Au Ve siècle av. J.-C. Puis il partit.'), ['Au Ve siècle av. J.-C.', 'Puis il partit.'])
})

test('« etc. » en fin de phrase coupe normalement', () => {
  assert.deepEqual(cut('Des fruits, etc. Et des légumes.'), ['Des fruits, etc.', 'Et des légumes.'])
})
