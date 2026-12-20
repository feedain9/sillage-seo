import test from 'node:test'
import assert from 'node:assert/strict'
import { demo, demoBefore } from '../src/demo.ts'
import { compare } from '../src/compare.ts'
import { answer } from '../src/audit.ts'
import { comparisonIntent, comparisonAnswer, comparisonPrompt } from '../src/comparison-chat.ts'
import { defaultRule, parseRule } from '../src/contracts.ts'

test('le chat distingue les liens actuels des nouveaux couples source-cible', async () => {
  const question = 'Quels liens vers des 404 sont nouveaux ?'
  const b = await demo(),
    a = await demoBefore()
  const current = answer(b, question)
  assert.equal(current.count, 4)
  const focus = comparisonIntent(question, current.filter)!
  assert.deepEqual(focus, { check: 'links404', change: 'new' })
  const result = compare(a, b, focus.check)
  const chat = comparisonAnswer(result, focus, current)
  assert.equal(chat.count, 2)
  assert.match(chat.text, /2 liens vers 1 cible/)
  const prompt = comparisonPrompt(result, question)
  assert.match(prompt, /Nouveaux/)
  assert.doesNotMatch(prompt, /maison-orme|lampe-iris|collection|https?:|catalogue.pdf/)
  assert.equal(comparisonIntent('Quelles pages pointent vers des 404 ?', current.filter), undefined)
  assert.equal(
    comparisonIntent('Combien de titres manquants depuis le dernier crawl ?', 'title')?.check,
    'title',
  )
  assert.equal(comparisonIntent('Quels liens sont résolus ?', 'incoming404')?.change, 'resolved')
})
test('un fichier de règle ne peut pas ajouter un langage de requête ou des options inconnues', () => {
  assert.deepEqual(parseRule(defaultRule), defaultRule)
  for (const field of [
    { name: '\t' },
    { threshold: 0.2 },
    { version: 2 },
    { check: '__proto__' },
    { other: 'anything' },
  ]) {
    assert.throws(() => parseRule({ ...defaultRule, ...field }))
  }
})

test('le chat sélectionne le bon contrôle pour les pages et les liens', async () => {
  const b = await demo()
  const a = await demoBefore()
  for (const [question, check, count] of [
    ['Quelles nouvelles pages en 404 ?', 'notFound', 1],
    ['Quels sont les nouveaux liens cassés ?', 'linksBroken', 2],
    ['Quelles nouvelles erreurs HTTP depuis le dernier audit ?', 'broken', 1],
    ['Quels liens vers des 404 sont nouveaux ?', 'links404', 2],
  ] as const) {
    const current = answer(b, question)
    const focus = comparisonIntent(question, current.filter)!
    assert.equal(focus.check, check)
    assert.equal(focus.change, 'new')
    const reply = comparisonAnswer(compare(a, b, focus.check), focus, current)
    assert.equal(reply.count, count)
    assert.match(reply.text, count === 1 ? /1 page/ : /2 liens vers 1 cible/)
  }
})
