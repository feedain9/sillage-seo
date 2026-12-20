import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { insightAnswer, insightPrompt } from '../src/insight-chat.ts'

test('le chat ouvre les diagnostics locaux et limite le contexte externe aux chiffres', async () => {
  const data = await demo()
  for (const [question, tab, n] of [
    ['Montre le maillage', 'graph', 41],
    ['Quelles chaînes de redirection ?', 'chains', 2],
    ['Y a-t-il des contenus dupliqués ?', 'duplicates', 1],
    ['Pages orphelines du sitemap', 'sitemap', 15],
  ] as const) {
    const result = insightAnswer(data, question)!
    assert.equal(result.map, tab)
    assert.equal(result.count, n)
    assert.doesNotMatch(
      insightPrompt(result.text, question),
      /https?:|maison-orme|lampe-iris|collection|livraison|[a-f0-9]{64}/,
    )
  }
  assert.equal(insightAnswer(data, 'Quels titres dupliqués ?'), undefined)
  assert.match(insightAnswer({ ...data, sitemap: undefined }, 'Sitemap')!.text, /aucun sitemap/)
})
