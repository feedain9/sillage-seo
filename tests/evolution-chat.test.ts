import assert from 'node:assert/strict'
import test from 'node:test'
import { answer } from '../src/audit.ts'
import { answerQuestion } from '../src/chat.ts'
import { demo, demoBefore } from '../src/demo.ts'
import { countChanges, evolutionIntent, evolutionPrompt } from '../src/evolution-chat.ts'
import { measure } from '../src/measure.ts'
import type { Crawl } from '../src/types.ts'

const ask = (question: string, data: Crawl, previous?: Crawl) =>
  answerQuestion(
    {
      data,
      previous: async () => previous && { id: -1, data: previous },
      signal: new AbortController().signal,
    },
    question,
    'local',
  )

test('a question about changes opens the matching part, and no other question does', async () => {
  const data = await demo()
  const intent = (question: string) => evolutionIntent(question, answer(data, question).filter)
  const expected = {
    'Qu’est-ce qui a changé ?': 'all',
    'Qu’est-ce qui a changé depuis l’audit précédent ?': 'all',
    'Quelle est la santé du site ?': 'all',
    'Y a-t-il une régression ?': 'all',
    'Quels titres ont changé ?': 'edited',
    'Quelles pages ont été modifiées ?': 'edited',
    'Quelles pages ont disparu ?': 'gone',
    'Quelles pages ont été supprimées ?': 'gone',
    'Quelles sont les nouvelles pages ?': 'added',
    'Quels problèmes sont apparus ?': 'new',
    'Quels problèmes sont résolus ?': 'resolved',
    // Un contrôle nommé se compare lien par lien.
    'Quelles nouvelles pages en 404 ?': undefined,
    'Quels liens vers des 404 sont nouveaux ?': undefined,
    'Quels liens vers des 404 ont changé depuis le dernier crawl ?': undefined,
    'Quelles redirections ont changé ?': undefined,
    // Un texte cité ou une adresse dit où chercher.
    'Quelles pages ont un titre qui contient « changement » ?': undefined,
    'Quelles pages mènent à /pages-modifiees ?': undefined,
    // Ces évolutions viennent de Google.
    'Quelles pages ont perdu des clics ?': undefined,
    'Quels changements de position dans Google ?': undefined,
    // Un conseil n’est pas un changement.
    'Quelles pages supprimer ?': undefined,
    'Comment changer un titre ?': undefined,
    'Quelles URL sont en noindex ?': undefined,
  }
  for (const [question, part] of Object.entries(expected))
    assert.equal(intent(question), part, question)
})

test('the chat counts what the tracking screen shows and names the audit it compares', async () => {
  const [data, before] = [await demo(), await demoBefore()]
  const all = await ask('Qu’est-ce qui a changé ?', data, before)
  assert.ok('text' in all)
  assert.deepEqual(all.track, { baseline: -1 })
  assert.match(all.text, /santé du site est à 61\s%, soit 4 points de moins\./)
  assert.match(all.text, /je compte 9 problèmes apparus, .* et 2 pages modifiées\./)
  assert.match(all.text, /Une partie n’a pas pu être vérifiée/)
  const fresh = await ask('Quels problèmes sont apparus ?', data, before)
  assert.ok('text' in fresh)
  assert.deepEqual(fresh.track, { baseline: -1, part: 'new' })
  assert.equal(fresh.count, 9)
  assert.match(fresh.text, /^9 problèmes apparus sur 7 pages .* et 6 autres\./)
  const links = await ask('Quels liens vers des 404 ont changé depuis le dernier crawl ?', data, before)
  assert.ok('text' in links)
  assert.deepEqual(
    [links.focus?.check, links.focus?.baseline, links.track],
    ['links404', -1, undefined],
  )
  assert.match(links.text, /Tous les états\. Je compte 6 liens vers 3 cibles/)
  const same = await ask('Qu’est-ce qui a changé ?', data, data)
  assert.ok('text' in same)
  assert.match(same.text, /comme avant\. Depuis l’audit précédent, rien n’a changé\./)
})

test('without an earlier audit, the chat gives the health and invents no change', async () => {
  const data = await demo()
  const health = await ask('Quelle est la santé du site ?', data)
  assert.ok('text' in health)
  assert.deepEqual(health.track, {})
  assert.ok(health.text.includes(`à ${measure(data).health}\u00a0%.`))
  assert.doesNotMatch(health.text, /point|comme avant|je compte/)
  const gone = await ask('Quelles pages ont disparu ?', data)
  assert.ok('text' in gone)
  assert.match(gone.text, /^Il manque un crawl antérieur/)
  // Aucune page n’a répondu. Une santé de 0 % serait fausse.
  const silent = { ...data, pages: data.pages.map((page) => ({ ...page, status: null })) }
  const none = await ask('Quelle est la santé du site ?', silent)
  assert.ok('text' in none)
  assert.match(none.text, /^Il manque un crawl antérieur/)
})

test('an assistant receives counts, never an address or a text of the site', async () => {
  const [data, before] = [await demo(), await demoBefore()]
  const prompt = evolutionPrompt(countChanges(before, data), 'Qu’est-ce qui a changé ?')
  assert.match(prompt, /"problèmes apparus":\{"total":9,"pages":7/)
  assert.doesNotMatch(prompt, /https?:|maison-orme/)
  for (const { url, title, description, h1 } of [...data.pages, ...before.pages])
    for (const text of [new URL(url).pathname, title, description, ...h1])
      if (text.length > 1) assert.ok(!prompt.includes(text), text)
})
