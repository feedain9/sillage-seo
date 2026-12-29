import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answerQuestion } from '../src/chat.ts'
import type { ChatReply } from '../src/comparison-chat.ts'
import { demo } from '../src/demo.ts'
import { googleForChat } from '../src/google-chat.ts'
import { demoGoogleReport } from '../src/google-demo.ts'
import { insightAnswer, insightPrompt } from '../src/insight-chat.ts'
import { wantsFewLinks } from '../src/link-questions.ts'
import { ideaCode } from '../src/linking.ts'
import { createQuery, type PageQuery } from '../src/query-engine.ts'
import { ignore, untouched } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'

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
  const narrow = insightAnswer({ ...data, scope: { only: ['/assises/'] } }, 'Sitemap')!
  assert.match(narrow.text, /pages orphelines restent inconnues/)
})

test('le chat compte les liens à ajouter, d’après Google et le tri, sans citer une page', async () => {
  const sample = await demo()
  const google = demoGoogleReport(sample)
  // Le même site hors de la démonstration n’a aucune mesure inventée.
  const data = JSON.parse(JSON.stringify(sample).replaceAll('orme.test', 'orme.example')) as Crawl
  const ask = (question: string, options = {}) => insightAnswer(data, question, undefined, options)!
  for (const question of [
    'Quels liens internes ajouter ?',
    'Où créer des liens ?',
    'Quelles pages importantes sont mal reliées ?',
    'Quelles pages manquent de liens ?',
    'Quelles pages reçoivent peu de liens ?',
    'As-tu des idées de liens internes ?',
    'Comment améliorer le maillage ?',
    'Quels liens internes manquent ?',
    'Quels liens me conseilles-tu ?',
    'Quelles pages n’ont pas assez de liens ?',
    'Quelles pages citent /nuancier sans lien ?',
    'Où ajouter un lien vers /nuancier ?',
    'Comment mieux relier mes pages ?',
  ])
    assert.equal(ask(question)?.map, 'links', question)
  const plain = ask('Quels liens internes ajouter ?')
  assert.equal(plain.count, 5)
  assert.match(
    plain.text,
    /5 liens à ajouter vers 2 pages, citées ailleurs sans être liées\. Charge Search Console/,
  )
  const measured = ask('Quels liens internes ajouter ?', { google })
  assert.equal(measured.count, 6)
  assert.match(measured.text, /6 liens à ajouter vers 3 pages, citées/)
  assert.match(measured.text, /2 pages très vues sur Google.*Ces mesures Google sont fictives\./)
  assert.doesNotMatch(measured.text, /Charge Search Console/)
  // Ce que la personne ignore ne compte plus.
  const target = data.seed + 'banc-aube'
  const triage = ignore(untouched, { code: ideaCode, target })
  assert.equal(ask('Quels liens internes ajouter ?', { google, triage }).count, 3)
  for (const { text } of [plain, measured])
    assert.doesNotMatch(insightPrompt(text, 'Q'), /https?:|maison-orme|banc|nuancier|saule|collection/i)
  const none = ignore(untouched, { path: '/*' })
  assert.match(
    ask('Quels liens internes ajouter ?', { triage: none }).text,
    /^Tu ignores toutes les idées/,
  )
  // La démonstration compte comme son écran, même si le panneau Google n’a pas encore servi.
  assert.equal(insightAnswer(sample, 'Quels liens internes ajouter ?')!.text, measured.text)
  // Un audit qui ne garde pas les mots ne conclut pas à l’absence d’idée.
  const old = { ...data, pages: data.pages.map(({ prose: _, ...page }) => page) }
  const unknown = insightAnswer(old, 'Quels liens internes ajouter ?')!
  assert.equal(unknown.count, 0)
  assert.match(unknown.text, /ne garde pas les mots des pages/)
  assert.doesNotMatch(unknown.text, /Aucune page lue/)
  const hidden = { ...data, pages: data.pages.map((page) => ({ ...page, noindex: true })) }
  assert.equal(
    insightAnswer(hidden, 'Quels liens internes ajouter ?')!.text,
    'Aucune page lue ne peut figurer dans un moteur de recherche.',
  )
  const partial = insightAnswer({ ...data, truncated: true }, 'Quels liens internes ajouter ?')!
  assert.equal(partial.text.match(/partiel/g)?.length, 1)
})

test('une question sur d’autres liens garde sa réponse', async () => {
  const data = await demo()
  const signal = new AbortController().signal
  const ask = async (question: string) => {
    const google = googleForChat(data, demoGoogleReport(data), question)
    const context = { data, previous: async () => undefined, google, signal }
    return (await answerQuestion(context, question, 'local')) as ChatReply
  }
  for (const question of [
    'Quels liens ont été ajoutés ?',
    'Quels liens pointent vers des pages manquantes ?',
    'Quelles pages pointent vers des 404 ?',
    'Quels titres manquent ?',
    'Quelles pages ont moins de 2 liens entrants ?',
    'Quelles opportunités sur Google ?',
    'Quels liens cassés corriger ?',
    'Peux-tu créer un tableau des liens cassés ?',
    'Peux-tu créer un rapport sur les liens ?',
    'Quelles pages ont peu de liens sortants ?',
    'Quels liens externes ajouter ?',
    'Quels liens manquent de texte ?',
    'Faut-il ajouter une redirection pour les liens morts ?',
    'Comment obtenir des backlinks ?',
    'Comment relier Search Console ?',
  ])
    assert.notEqual((await ask(question)).map, 'links', question)
  assert.equal((await ask('Montre le maillage')).map, 'graph')
  // Un critère vise une partie des pages. Il l’emporte, et les moins liées passent d’abord.
  const index = createQuery(data, true)
  const criteria: [string, PageQuery, number][] = [
    ['de profondeur 2', { minDepth: 2, maxDepth: 2 }, 11],
    ['à 2 clics ou plus de l’accueil', { minDepth: 2 }, 14],
    ['en noindex', { filters: ['noindex'] }, 2],
    ['en HTTP 200', { status: [200] }, 17],
    ['contenant « bois »', { text: 'bois' }, 14],
    ['contenant « lien »', { text: 'lien' }, 0],
    ['de /journal', { pathPrefix: '/journal' }, 1],
    ['de la section /journal', { pathPrefix: '/journal' }, 1],
  ]
  for (const [criterion, query, n] of criteria) {
    const pages = index.select({ ...query, orderBy: 'incoming' }).map(({ url }) => url)
    assert.equal(pages.length, n, criterion)
    for (const few of ['manquent de liens', 'sont sous-maillées', 'sont moins bien reliées'])
      for (const question of [
        `Quelles pages ${criterion} ${few} ?`,
        `Quelles pages ${few}, parmi celles ${criterion}, avec beaucoup d’impressions ?`,
      ]) {
        const { map, evidence } = await ask(question)
        assert.equal(map, undefined, question)
        assert.deepEqual(evidence!.urls, pages, question)
      }
  }
  assert.equal((await ask('Top 10 des pages mal reliées')).count, 10)
  const untitled = index.select({ filters: ['title'], orderBy: 'incoming' }).map(({ url }) => url)
  assert.ok(untitled.length)
  for (const question of [
    'Quelles pages manquent de liens et de titre ?',
    'Quelles pages manquent de titre et de liens ?',
  ])
    assert.deepEqual((await ask(question)).evidence?.urls, untitled, question)
  const lost = await ask('Quelles pages qui perdent des clics ont peu de liens ?')
  assert.deepEqual([lost.map, lost.evidence?.label], [undefined, 'En perte'])
  for (const question of [
    'Quelles pages avec beaucoup d’impressions sont mal reliées ?',
    'Quelles pages très vues par Google sont mal reliées ?',
    'Quelles pages sont mal reliées à /nuancier ?',
    'Quelles pages ne sont pas très bien reliées à « /nuancier » ?',
    'Quelles pages sont mal reliées à https://maison-orme.test/nuancier ?',
    'Quelles pages de "/journal" sont mal reliées à "/nuancier" ?',
    'Quelles pages manquent de liens ou de titre ?',
  ])
    assert.equal((await ask(question)).map, 'links', question)
  // Une page nommée a sa propre réponse. Pour savoir où poser un lien, l’écran répond mieux.
  for (const question of [
    'Pourquoi /nuancier a peu de liens ?',
    'Pourquoi /nuancier est sous-maillée ?',
    'Pourquoi /nuancier manque de liens par rapport aux autres pages ?',
    '/nuancier est-elle assez reliée ?',
  ]) {
    const { map, text, evidence } = await ask(question)
    assert.deepEqual([map, evidence?.urls], [undefined, [data.seed + 'nuancier']], question)
    assert.match(text, /^HTTP 200 · profondeur 2 · 1 liens entrants/)
  }
  for (const links of ['liens', 'liens internes']) {
    const { evidence } = await ask(`Quelles pages ont peu de ${links} vers /nuancier ?`)
    assert.equal(evidence?.label, 'Liens entrants')
    assert.deepEqual(evidence?.urls, index.graph.incoming.get(data.seed + 'nuancier'))
  }
  const both = await ask('Quelles pages de /journal ont peu de liens vers /nuancier ?')
  assert.deepEqual(both.evidence?.urls, [data.seed + 'journal'])
  // Un texte cité ou une adresse ne disent pas ce que la question demande.
  const cited = await ask('Quelles pages contiennent « ajouter un lien » ?')
  assert.deepEqual([cited.map, cited.evidence?.label], [undefined, '« ajouter un lien »'])
  assert.ok(wantsFewLinks('quelles pages de /erreurs sont mal reliees ?'))
  for (const question of [
    '/nuancier manque de liens, où en ajouter ?',
    'Quelles pages citent /nuancier sans lien ?',
    'Quels liens ajouter vers les pages à 2 clics qui ont peu de liens ?',
  ])
    assert.equal((await ask(question)).map, 'links', question)
  // Une question sur les liens à ajouter cite Google sans devenir une question sur Google.
  const important = await ask('Quelles pages importantes sur Google sont mal reliées ?')
  assert.equal(important.map, 'links')
  assert.equal(important.evidence, undefined)
})
