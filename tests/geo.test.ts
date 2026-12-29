import test from 'node:test'
import assert from 'node:assert/strict'
import { crawlWithTransport } from '../src/crawler.ts'
import { demo } from '../src/demo.ts'
import { geoAdvice, geoAnswer, geoAudit, geoStats, isGeo } from '../src/geo.ts'

const seed = 'https://atelier.test/'
const ld = (value: string) => '<script type="application/ld+json">' + value + '</script>'
const html = (body: string) =>
  crawlWithTransport(seed, async (url) =>
    url.endsWith('robots.txt') ? { status: 404 } : { status: 200, body },
  )

test('AI rules are evaluated locally per path, independently of Sillage and of training', async () => {
  const requests: string[] = []
  const data = await crawlWithTransport(seed, async (url) => {
    requests.push(url)
    if (url.endsWith('robots.txt'))
      return {
        status: 200,
        body: [
          'User-agent: *',
          'Disallow: /prive',
          '',
          'User-agent: OAI-SearchBot',
          'Disallow: /journal',
          'Allow: /journal/aide',
          '',
          'User-agent: ClaudeBot',
          'Disallow: /',
        ].join('\n'),
      }
    return {
      status: 200,
      body: '<a href="/journal"></a><a href="/journal/aide"></a><a href="/prive"></a>',
    }
  })
  assert.deepEqual(requests, [seed + 'robots.txt', seed, seed + 'journal', seed + 'journal/aide'])
  const { rows, robots, summary } = geoAudit(data)
  assert.deepEqual(rows[1].bots?.['OAI-SearchBot'], { allowed: false, line: 5 })
  assert.deepEqual(rows[2].bots?.['OAI-SearchBot'], { allowed: true, line: 6 })
  assert.equal(rows[3].bots?.['OAI-SearchBot']?.allowed, true)
  assert.equal(rows[3].bots?.PerplexityBot?.allowed, false)
  assert.equal(rows[3].document, null)
  assert.equal(rows[3].index, 'unknown')
  assert.equal(summary.searchBlocked, 2)
  assert.equal(robots.find((r) => r.agent === 'ClaudeBot')?.blocked, 4)
  assert.equal(robots.find((r) => r.agent === 'GPTBot')?.blocked, 1)
  assert.match(geoAdvice(rows[1]).join(' '), /politique/)
})

test('article extraction counts references, non-empty paragraphs, word boundaries and JSON syntax without persisting prose', async () => {
  const words = (n: number) => '<p>' + 'exemple '.repeat(n) + '</p>'
  const doc = await html(`
    <base href="https://sources.test/">
    ${ld('{"@graph":[{"@type":["Article","https://schema.org/Article"]},{"@type":"WebPage","name":"Secret JSON"}]}')}
    ${ld('[{"@type":"Person"},{"@type":"Person"}]')}
    ${ld('{incorrect}')}
    <body><header><p><a href="/header">En-tête</a></p></header>
    <h2>Explication</h2><p hidden>Invisible</p><p>   </p>
    <p>Phrase privée <a href="/preuve#abc">source</a><a href="/preuve#xyz">source</a>
      <a href="mailto:test@site.test">mail</a>
      <a href="https://u:pass@tiers.test/">mot de passe</a></p>
    <q cite="https://trois.test/"></q>
    ${words(19)}${words(20)}${words(120)}${words(121)}
    <aside><h2>Ne pas compter</h2></aside>
    <footer><p><a href="/pied">Pied</a></p></footer>
    <template><p>Faux</p>${ld('invalid')}</template>
  `)
  assert.equal(doc.pages.length, 1)
  const { rows } = geoAudit(doc)
  assert.deepEqual(rows[0].document, {
    h2: 1,
    paragraphs: 5,
    passages: 2,
    sources: 2,
    jsonLd: 3,
    invalidJson: 1,
    limited: false,
    types: ['Article', 'WebPage', 'Person'],
    missing: [],
  })
  assert.doesNotMatch(
    JSON.stringify(doc.pages[0].geo),
    /Phrase privée|Secret JSON|sources.test|trois.test/,
  )
  assert.match(geoAdvice(rows[0]).join(' '), /syntaxe/)
  assert.deepEqual(rows[0].bots?.GPTBot, { allowed: true, line: null })
})

test('JSON-LD budgets mark unevaluated data and never mislabel excessive blocks as malformed JSON', async () => {
  const large = await html(ld('z'.repeat(65537)) + ld('{}').repeat(15) + ld('{bad}'))
  const row = geoAudit(large).rows[0]
  assert.equal(row.document?.limited, true)
  assert.equal(row.document?.jsonLd, 17)
  assert.equal(row.document?.invalidJson, 0)
  assert.equal(geoAnswer(large, 'JSON-LD sans erreur')?.count, 0)
  const many = await html(ld(JSON.stringify({ '@graph': Array(300).fill({ '@type': 'Article' }) })))
  assert.equal(many.pages[0].geo?.document?.limited, true)
  const refs = await html(
    '<p>' +
      Array.from({ length: 300 }, (_, i) => '<a href="https://b.test/' + i + '">source</a>').join('') +
      '</p>',
  )
  assert.equal(refs.pages[0].geo?.document?.sources, 256)
})

test('index hints distinguish canonical, noindex, outside scope and rendered HTML', async () => {
  const data = await crawlWithTransport(
    seed,
    async (url) => {
      if (url.endsWith('robots.txt')) return { status: 404 }
      if (url.endsWith('alias')) return { status: 200, body: '<link rel="canonical" href="/original">' }
      if (url.endsWith('hidden')) return { status: 200, headers: { 'X-Robots-Tag': 'noindex' } }
      if (url.endsWith('bad')) return { status: 404 }
      if (url.endsWith('pdf')) return { status: 200, headers: { 'content-type': 'application/pdf' } }
      return {
        status: 200,
        body: '<a href="/alias"></a><a href="/hidden"></a><a href="/bad"></a><a href="/pdf"></a>',
      }
    },
    { render: async (_, raw) => raw + '<h2>Rendu</h2>' },
  )
  const { rows, summary } = geoAudit(data)
  assert.deepEqual(
    rows.map((r) => r.index),
    ['candidate', 'canonical', 'noindex', 'other', 'other'],
  )
  assert.deepEqual(
    rows.map((r) => r.document?.h2),
    [1, 1, 1, undefined, undefined],
  )
  assert.equal(summary.candidates, 1)
  assert.equal(summary.documents, 3)
})

test('missing metadata and unreadable robots remain unknown, malformed counters fail validation', async () => {
  const data = await html('<title>Avant</title>')
  const geo = data.pages[0].geo!
  assert.ok(isGeo(geo))
  assert.equal(isGeo({ ...geo, bots: {} }), false)
  assert.equal(isGeo({ ...geo, bots: { ...geo.bots, InconnuBot: null } }), false)
  assert.equal(isGeo({ ...geo, bots: { ...geo.bots, GPTBot: { allowed: 'oui', line: 9 } } }), false)
  assert.equal(isGeo({ ...geo, document: { ...geo.document, types: ['<script>'] } }), false)
  assert.equal(isGeo({ ...geo, document: { ...geo.document, passages: 2 } }), false)
  data.rulesVersion = '0.3'
  assert.deepEqual(geoStats(data), { 'URL sans collecte GEO': 1 })
  delete data.pages[0].geo
  const unavailable = await crawlWithTransport(seed, async () => ({ status: 503 }))
  for (const sample of [data, unavailable]) {
    const { summary, robots, rows } = geoAudit(sample)
    assert.equal(summary.observed, 0)
    assert.equal(rows[0].index, 'unknown')
    assert.ok(robots.every((r) => r.unknown === 1 && !r.allowed && !r.blocked))
    assert.match(geoAnswer(sample, 'Bilan GEO')!.text, /inconnus/)
  }
})

test('un audit d’avant la 0.5.0-beta.9 reste lisible, sans décision pour les agents ajoutés depuis', async () => {
  const data = await html('<title>Avant</title>')
  const { bots } = data.pages[0].geo!
  const kept = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot', 'GPTBot', 'ClaudeBot']
  data.pages[0].geo!.bots = Object.fromEntries(Object.entries(bots).filter(([a]) => kept.includes(a)))
  assert.ok(isGeo(data.pages[0].geo))
  const { robots, summary } = geoAudit(data)
  assert.equal(summary.observed, 1)
  const unknown = robots.filter((r) => r.unknown).map((r) => r.agent)
  assert.equal(unknown.length + kept.length, robots.length)
  assert.ok(unknown.every((agent) => !kept.includes(agent)))
  // Un assistant externe ne reçoit pas de zéro à la place d’une décision inconnue.
  const refusals = Object.keys(geoStats(data)).filter((name) => name.startsWith('Refus robots.txt'))
  assert.deepEqual(
    refusals.map((name) => name.split(' ').pop()),
    kept,
  )
})

test('demo and chat expose exact URL selections locally, only fixed numeric statistics for assistants', async () => {
  const data = await demo()
  assert.equal(data.pages.length, 24)
  assert.equal(geoAudit(data).summary.documents, 17)
  assert.deepEqual(geoAnswer(data, 'Quels refus pour OAI-SearchBot ?')?.urls, [
    data.seed + 'atelier',
    data.seed + 'prive',
  ])
  assert.equal(geoAnswer(data, 'Quelles pages sont autorisées à GPTBot ?')?.count, 0)
  assert.equal(geoAnswer(data, 'Quels robots IA sont bloqués ?')?.count, 3)
  assert.equal(geoAnswer(data, 'Quelles URL sont accessibles aux robots IA ?')?.count, 21)
  assert.deepEqual(geoAnswer(data, 'JSON-LD invalide')?.urls, [data.seed + 'le-bois'])
  assert.equal(geoAnswer(data, 'Avec des passages')?.count, 3)
  assert.deepEqual(geoAnswer(data, 'Sources externes')?.urls, [data.seed + 'journal'])
  assert.equal(geoAnswer(data, 'Quelles sont les sources vers des 404 ?'), null)
  assert.equal(geoAnswer(data, 'Combien de pages sont bloquées par robots.txt ?'), null)
  assert.equal(geoAnswer(data, 'Quel est le bilan SEO ?'), null)
  const stats = geoStats(data)
  assert.ok(Object.values(stats).every(Number.isInteger))
  assert.doesNotMatch(JSON.stringify(stats), /maison|journal|Blog|Organization|http/i)
})
