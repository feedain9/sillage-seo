import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'
import { collectGoogle, importCredential, importKey } from '../src/google-api.ts'
import { demo } from '../src/demo.ts'
import { describeGoogle, googleForChat, googleLocalAnswer } from '../src/google-chat.ts'
import { demoGoogleReport } from '../src/google-demo.ts'
import { googleCsv, googleJson } from '../src/google-export.ts'
import { googleTable } from '../src/google-insights.ts'
import {
  runGoogle,
  googleState,
  startGoogle,
  type GoogleHost,
  type GoogleSession,
} from '../src/google-session.ts'
import {
  emptyGoogleReport,
  googlePeriod,
  googlePreview,
  isDemo,
  parseGoogleCommand,
  periodProblem,
  searchPeriods,
  validateGoogleRequest,
} from '../src/google.ts'
import type { GoogleCommand, GoogleRequest } from '../src/google-types.ts'
import type { Crawl, Page, Server } from '../src/types.ts'

const seed = 'https://boutique.example.org/'
const pages: Page[] = ['', 'fiche', 'fiche?code=prive', 'erreur', 'fichier.pdf'].map((path, i) => ({
  url: seed + path,
  status: i === 3 ? 404 : 200,
  depth: 0,
  title: '',
  description: '',
  canonical: '',
  noindex: false,
  h1: [],
  error: '',
  redirect: '',
  links: [],
  contentType: i === 4 ? 'application/pdf' : 'text/html',
}))
const site: Crawl = { seed, truncated: false, pages }
// Assez récente pour que Google garde encore la période d’avant.
const period = googlePeriod()
const past = searchPeriods(period).before!
const all: GoogleRequest = {
  ...period,
  gsc: 'sc-domain:example.org',
  stats: true,
  inspect: [1],
  ga4: '123456789',
  speed: [1],
  device: 'both',
}
const none = { ...all, gsc: '', stats: false, inspect: [], ga4: '', speed: [] }
const search: GoogleRequest = { ...none, gsc: all.gsc, stats: true }
const token = 'access-test-' + 'z'.repeat(28)
const key = 'AIza' + 'X'.repeat(35)
const access = { credential: importCredential(token), key: importKey(key) }
const signal = new AbortController().signal

const ranked = (path: string, clicks: number, impressions: number, position?: number) => ({
  keys: [seed + path],
  ...{ clicks, impressions, position },
})
const counted = (...values: [...string[], number]) => ({
  dimensionValues: values.slice(0, -1).map((value) => ({ value })),
  metricValues: [{ value: String(values.at(-1)) }],
})
const domain = 'boutique.example.org'
const psi = (score: number) => ({
  lighthouseResult: {
    finalUrl: seed + 'fiche',
    fetchTime: '2025-01-12T10:00:00Z',
    categories: { performance: { score } },
    audits: {
      'largest-contentful-paint': { numericValue: 2050 },
      'cumulative-layout-shift': { numericValue: 0.04 },
      'total-blocking-time': { numericValue: 0 },
    },
  },
  loadingExperience: {
    overall_category: 'AVERAGE',
    metrics: {
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2700 },
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5 },
    },
  },
})
const answers = {
  oauth: { access_token: token },
  pages: {
    rows: [
      ranked('fiche', 10, 210, 7.3),
      ranked('fiche?code=prive', 0, 1, 23),
      ranked('autre', 9, 400, 1.6),
      ranked('fiche#avis', 4, 50, 7),
    ],
  },
  before: { rows: [ranked('fiche', 40, 300, 5), ranked('perdue', 15, 90, 4), ranked('rare', 2, 9, 4)] },
  ai: { rows: [ranked('fiche', 1, 33), ranked('cachee', 0, 12)] },
  queries: {
    rows: [
      { ...ranked('fiche', 6, 120, 12.5), keys: [seed + 'fiche', 'fiche en bois'] },
      { ...ranked('autre', 1, 60, 3), keys: [seed + 'autre', 'autre bois'] },
      { ...ranked('jamais', 0, 3, 40), keys: [seed + 'jamais', 'bois rare'] },
    ],
  },
  sessions: {
    rows: [
      counted(domain + '/fiche', 23),
      counted(domain + '/fiche?code=prive', 24),
      counted('other.example.org/fiche', 25),
    ],
    rowCount: 4,
  },
  visits: {
    rows: [
      counted(domain + '/fiche', 'chatgpt.com', 5),
      counted(domain + '/fiche', 'chat.openai.com', 2),
      counted(domain + '/fiche', 'perplexity.ai', 9),
    ],
  },
  sources: { rows: [counted('chatgpt.com', 6), counted('perplexity.ai', 9)] },
  index: {
    inspectionResult: {
      indexStatusResult: {
        ...{ verdict: 'NEUTRAL', coverageState: 'Explorée, actuellement non indexée' },
        ...{ pageFetchState: 'SUCCESSFUL', robotsTxtState: 'ETAT_NOUVEAU' },
        lastCrawlTime: '2026-12-01T06:00:00Z',
      },
    },
  },
  mobile: psi(0.79),
  desktop: psi(0.93),
}
type Kind = keyof typeof answers
type Call = { kind: Kind; url: URL; init: RequestInit; body: any }
/** Ce que demande un envoi, d’après son adresse et son contenu. */
function kindOf({ hostname, searchParams }: URL, body: any): Kind {
  switch (hostname) {
    case 'oauth2.googleapis.com':
      return 'oauth'
    case 'www.googleapis.com':
      if (body.scope) return 'ai'
      if (body.dimensions.length > 1) return 'queries'
      return body.endDate === past.end ? 'before' : 'pages'
    case 'searchconsole.googleapis.com':
      return 'index'
    case 'analyticsdata.googleapis.com':
      if (!body.dimensionFilter) return 'sessions'
      return body.dimensions.length > 1 ? 'visits' : 'sources'
    case 'pagespeedonline.googleapis.com':
      return searchParams.get('strategy') as Kind
    default:
      return assert.fail('Destination inattendue ' + hostname)
  }
}
const refused = (status: number) => () => new Response('détail confidentiel ' + token, { status })
/** Google simulé. Une réponse remplacée peut être un refus, ou changer d’un appel à l’autre. */
function mocked(others: Partial<Record<Kind, object | ((call: Call) => Response)>> = {}) {
  const calls: Call[] = []
  const send: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const json = typeof init.body === 'string' && init.body.startsWith('{')
    const body = json ? JSON.parse(String(init.body)) : undefined
    const call = { kind: kindOf(url, body), url, init, body }
    calls.push(call)
    const answer = others[call.kind] ?? answers[call.kind]
    return typeof answer === 'function' ? answer(call) : Response.json(answer)
  }
  return { send, calls, kinds: () => calls.map(({ kind }) => kind).sort() }
}
const run = (send: typeof fetch, request = all, data = site) =>
  collectGoogle(data, emptyGoogleReport(data), request, access, signal, send)

test('les commandes IPC refusent options inconnues, périodes incohérentes et pages hors périmètre', () => {
  const valid = { action: 'run', request: all }
  assert.deepEqual(parseGoogleCommand(valid), valid)
  const table = { action: 'export', format: 'csv', view: 'lost' }
  assert.deepEqual(parseGoogleCommand(table), table)
  // Une propriété sans demande n’élargit pas l’autorisation.
  const speedOnly = { ...all, stats: false, inspect: [], ga4: '' }
  const parsed = parseGoogleCommand({ action: 'run', request: speedOnly })
  assert.deepEqual(parsed, { action: 'run', request: { ...speedOnly, gsc: '' } })
  for (const other of [
    null,
    [],
    { action: 'ouvrir' },
    { action: 'status', token },
    { action: 'export', format: 'sql' },
    { action: 'export', format: 'csv' },
    { action: 'export', format: 'csv', view: 'toString' },
    { action: 'export', format: 'json', view: 'pages' },
    { action: 'key', path: 'x' },
  ])
    assert.throws(() => parseGoogleCommand(other))
  for (const patch of [
    { speed: [0, 0] },
    { speed: [1, 2, 3, 4, 5, 6] },
    { speed: [-1] },
    { speed: [1.1] },
    { speed: '1' },
    { speed: new Array(1) },
    { inspect: [1, 1] },
    { inspect: [1.5] },
    { inspect: Array.from({ length: 51 }, (_, i) => i) },
    { inspect: new Array(2) },
    { stats: 'oui' },
    { gsc: '' },
    { ga4: 'G-AB123' },
    { ga4: '123/extra' },
    { start: '2025-01-32' },
    { start: '2024-01-01' },
    { start: period.end, end: period.start },
    { end: '9999-10-10' },
    { device: 'tv' },
    { path: 'x' },
    none,
  ])
    assert.throws(() => parseGoogleCommand({ action: 'run', request: { ...all, ...patch } }))
  const report = emptyGoogleReport(site)
  report.outside.push({ page: -1, url: seed + 'autre', status: null })
  const checked = (patch: Partial<GoogleRequest>) =>
    validateGoogleRequest(site, report, { ...all, ...patch })
  for (const patch of [
    { gsc: 'sc-domain:ample.org' },
    { gsc: 'https://other.example.org/' },
    { gsc: seed + 'fiche?code=prive' },
    { gsc: 'https://test:secret@boutique.example.org/' },
    { speed: [2] },
    { speed: [3] },
    { speed: [4] },
    { speed: [99] },
    { inspect: [2] },
    { inspect: [99] },
    { inspect: [-2] },
    // Une propriété limitée à un dossier ne couvre pas l’accueil.
    { gsc: seed + 'fiche', inspect: [0] },
  ])
    assert.throws(() => checked(patch), JSON.stringify(patch))
  checked({ gsc: seed })
  // Google peut aussi parler d’une page en erreur ou que le crawl n’a pas trouvée.
  checked({ inspect: [3, -1] })
})
test('chaque source respecte l’aperçu, isole ses autorisations et rapproche les URL exactes', async () => {
  const report = emptyGoogleReport(site)
  const preview = googlePreview({ data: site, report, request: all, service: false, key: true })
  for (const text of [seed + 'fiche', all.ga4, all.gsc, past.start, 'sur les 2 000 permises par jour'])
    assert.ok(preview.includes(text), text)
  assert.doesNotMatch(preview, /code=prive|access-test|AIza/)
  const { send, calls } = mocked()
  const result = await run(send)
  assert.deepEqual(result.errors, [])
  const call = Object.fromEntries(calls.map((call) => [call.kind, call])) as Record<Kind, Call>
  assert.deepEqual(
    calls.map(({ kind }) => kind).sort(),
    Object.keys(answers)
      .filter((kind) => kind !== 'oauth')
      .sort(),
  )
  const asked = { startDate: period.start, endDate: period.end, type: 'web' }
  const options = { dataState: 'final', rowLimit: 25000 }
  assert.deepEqual(call.pages.body, { ...asked, dimensions: ['page'], ...options })
  assert.deepEqual(call.queries.body, { ...asked, dimensions: ['page', 'query'], ...options })
  assert.deepEqual(call.ai.body, {
    ...asked,
    ...{ dimensions: ['page'], scope: 'generativeAi' },
    ...options,
  })
  assert.deepEqual([call.before.body.startDate, call.before.body.endDate], [past.start, past.end])
  assert.equal(
    call.pages.url.href,
    'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.org/searchAnalytics/query',
  )
  assert.equal(
    call.sessions.url.href,
    'https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport',
  )
  assert.deepEqual(call.sessions.body.dimensions, [{ name: 'fullPageUrl' }])
  assert.deepEqual(call.visits.body.dimensions, [{ name: 'fullPageUrl' }, { name: 'sessionSource' }])
  assert.deepEqual(call.sources.body.dimensions, [{ name: 'sessionSource' }])
  const pattern = call.sources.body.dimensionFilter.orGroup.expressions[1].filter.stringFilter.value
  for (const [source, matches] of [
    ['chatgpt.com', true],
    ['chat.openai.com', true],
    ['copilot.microsoft.com', true],
    ['notchatgpt.com', false],
    ['google', false],
  ] as const)
    assert.equal(new RegExp(`^(?:${pattern})$`).test(source), matches, source)
  assert.equal(
    call.index.url.href,
    'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
  )
  assert.deepEqual(call.index.body, {
    inspectionUrl: seed + 'fiche',
    siteUrl: all.gsc,
    languageCode: 'fr-FR',
  })
  for (const { kind, url, init } of calls) {
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.ok(!url.href.includes(key) && !url.href.includes(token))
    const headers = new Headers(init.headers)
    if (kind === 'mobile' || kind === 'desktop') {
      assert.equal(url.searchParams.get('url'), seed + 'fiche')
      assert.equal(headers.get('X-Goog-Api-Key'), key)
      assert.equal(headers.get('Authorization'), null)
    } else {
      assert.equal(headers.get('Authorization'), 'Bearer ' + token)
      assert.equal(headers.get('X-Goog-Api-Key'), null)
      // Seule l’indexation envoie une adresse du crawl.
      if (kind !== 'index') assert.doesNotMatch(String(init.body), /fiche|prive/)
    }
  }
  const [home, page, secret] = result.rows
  assert.deepEqual([result.gsc?.matched, result.gsc?.received], [2, 4])
  assert.deepEqual([result.ga4?.matched, result.ga4?.limited], [2, true])
  assert.deepEqual([page.clicks, page.before?.clicks, page.ai?.impressions], [10, 40, 33])
  assert.deepEqual([page.sessions, secret.sessions, secret.clicks], [23, 24, 0])
  assert.equal(home.clicks, undefined)
  // Hors du crawl, une page peu vue avant n’apprend rien. Les autres reçoivent leur ligne.
  assert.deepEqual(
    result.outside.map(({ page, url }) => [page, url.replace(seed, '')]),
    [
      [-1, 'autre'],
      [-2, 'perdue'],
      [-3, 'cachee'],
    ],
  )
  assert.deepEqual(
    result.queries.map(({ page, query }) => [page, query]),
    [
      [1, 'fiche en bois'],
      [-1, 'autre bois'],
    ],
  )
  assert.deepEqual(page.assistants, [
    { source: 'Perplexity', sessions: 9 },
    { source: 'ChatGPT', sessions: 7 },
  ])
  assert.deepEqual(result.ga4?.assistants, {
    visits: [
      { source: 'Perplexity', sessions: 9 },
      { source: 'ChatGPT', sessions: 6 },
    ],
    limited: false,
  })
  // Un code que Sillage ne connaît pas encore reste absent.
  assert.deepEqual(
    [page.index?.verdict, page.index?.fetch, page.index?.robots],
    ['NEUTRAL', 'SUCCESSFUL', undefined],
  )
  assert.deepEqual([page.mobile?.score, page.desktop?.score, page.mobile?.tbtMs], [79, 93, 0])
  const field = { category: 'AVERAGE', lcpMs: 2700, inpMs: null, cls: 0.05, origin: false }
  assert.deepEqual(page.mobile?.field, field)

  const ask = (question: string) => googleLocalAnswer(site, result, question)
  assert.deepEqual(ask('Quelles opportunités SEO ?')?.urls, [seed + 'fiche'])
  assert.deepEqual(ask('Quelles pages ont le plus de sessions GA4 ?')?.urls, [
    pages[2].url,
    pages[1].url,
  ])
  assert.equal(ask('Pages en 404'), undefined)
  assert.equal(ask('Clics Search Console')?.urls[0], pages[1].url)
  assert.deepEqual(ask('Quels scores PageSpeed sur mobile ?')?.urls, [pages[1].url])
  for (const text of [
    describeGoogle(site, result),
    googleCsv(site, result, 'pages'),
    googleJson(result),
  ])
    assert.doesNotMatch(text, /code=prive|AIza|access-test|123456789|sc-domain/)
  const json = JSON.parse(googleJson(result))
  assert.equal(json.rows.length, 5)
  assert.equal(json.rows[1].url, json.rows[2].url)
  assert.notEqual(json.rows[1].page, json.rows[2].page)
})
test('une période ancienne ne demande ni celle d’avant ni les réponses des IA', async () => {
  const old = { ...search, start: '2025-01-01', end: '2025-01-31' }
  const { send, kinds } = mocked()
  const result = await run(send, old)
  assert.deepEqual(kinds(), ['pages', 'queries'])
  assert.deepEqual(
    [result.gsc?.before, result.gsc?.ai, result.errors.length],
    [undefined, undefined, 0],
  )
  for (const view of ['lost', 'ai'] as const) assert.equal(googleTable(site, result, view), undefined)
  // Une période à cheval sur l’arrivée de cette mesure ne la demande que depuis ce jour.
  const wide = { ...search, start: '2026-05-01', end: '2026-06-15' }
  const partial = mocked()
  await run(partial.send, wide)
  const { body } = partial.calls.find(({ kind }) => kind === 'ai')!
  assert.deepEqual([body.startDate, body.endDate], ['2026-05-18', '2026-06-15'])
})
test('des jours que Google compte encore ne passent pas pour une perte', async () => {
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const days = ({ start, end }: { start: string; end: string }) =>
    (Date.parse(end) - Date.parse(start)) / 86400000
  // Jusqu’à aujourd’hui, Search Console s’arrête au dernier jour compté. GA4 garde la période choisie.
  const recent = { ...search, ga4: all.ga4, start: day(12), end: day(0) }
  const { now, before } = searchPeriods(recent)
  assert.equal(now.end, googlePeriod().end)
  assert.equal(days(now), days(before!))
  const { send, calls } = mocked()
  const result = await run(send, recent)
  const asked = (kind: Kind) => calls.filter((call) => call.kind === kind).map(({ body }) => body)
  const dates = (kind: Kind) => asked(kind).map(({ startDate, endDate }) => [startDate, endDate])
  const current = [now.start, now.end]
  assert.deepEqual(dates('pages'), [current, [before!.start, before!.end]])
  assert.deepEqual([dates('queries'), dates('ai')], [[current], [current]])
  assert.equal(asked('sessions')[0].dateRanges[0].endDate, recent.end)
  assert.deepEqual([result.gsc?.end, result.ga4?.end], [now.end, recent.end])
  const preview = (request: GoogleRequest) =>
    googlePreview({ data: site, report: result, request, service: false, key: false })
  assert.match(
    preview(recent),
    new RegExp(`au ${now.end}\\. Google n’a pas fini de compter les jours suivants`),
  )
  assert.doesNotMatch(preview(search), /fini de compter/)
  // Une période où rien n’est encore compté se refuse, sauf pour GA4.
  const fresh = { start: day(1), end: day(0) }
  assert.match(periodProblem(fresh, true)!, /Choisis un début plus ancien/)
  assert.equal(periodProblem(fresh, false), undefined)
  assert.throws(() => parseGoogleCommand({ action: 'run', request: { ...search, ...fresh } }))
  parseGoogleCommand({ action: 'run', request: { ...none, ...fresh, ga4: all.ga4 } })
  // Une date vidée ou mal saisie dans la fenêtre a une réponse, pas une erreur.
  for (const wrong of ['', '20266-12-25', '2026-02-30'])
    for (const field of ['start', 'end'])
      assert.match(periodProblem({ ...period, [field]: wrong }, true)!, /^Choisis une période/)
  assert.match(periodProblem({ start: '2026-11-01', end: '2026-11-31' }, true)!, /^Choisis une période/)
})
test('une page du crawl garde ses sessions malgré sa jumelle en HTTP', async () => {
  const twin = seed.replace('https:', 'http:') + 'fiche'
  const row = { ...ranked('fiche', 1, 5, 9), keys: [twin] }
  const result = await run(mocked({ pages: { rows: [...answers.pages.rows, row] } }).send)
  const outside = result.outside.find(({ url }) => url === twin)
  assert.deepEqual([outside?.clicks, outside?.sessions, outside?.assistants], [1, undefined, undefined])
  assert.equal(result.rows[1].sessions, 23)
  assert.equal(result.rows[1].assistants?.length, 2)
  assert.equal(result.ga4?.matched, 2)
})
test('chaque réponse coupée se voit dans les tableaux qui en viennent', async () => {
  const cut = { rows: Array.from({ length: 25000 }, () => answers.queries.rows[0]) }
  const sampled = { ...answers.sources, metadata: { subjectToThresholding: true } }
  const full = { sessions: { ...answers.sessions, rowCount: 3 } }
  const partial = async (others: Parameters<typeof mocked>[0]) => {
    const result = await run(mocked({ ...full, ...others }).send)
    const views = ['pages', 'ai', 'almost', 'gaps', 'lost'] as const
    const marked = views.filter((view) => googleCsv(site, result, view).endsWith('"true"\r\n'))
    return { result, marked, said: describeGoogle(site, result).includes('Résultats partiels.') }
  }
  const none = await partial({})
  assert.deepEqual([none.marked, none.said], [[], false])
  const queries = await partial({ queries: cut })
  assert.deepEqual([queries.marked, queries.said], [['almost'], true])
  const chat = googleLocalAnswer(
    site,
    queries.result,
    'Quelles requêtes sont presque en première page ?',
  )
  assert.match(chat!.text, /Google n’a pas tout renvoyé/)
  const visits = await partial({ sources: sampled })
  assert.deepEqual([visits.marked, visits.said], [['ai'], true])
  const before = { rows: Array.from({ length: 25000 }, () => answers.before.rows[0]) }
  assert.deepEqual((await partial({ before })).marked, ['pages', 'lost'])
})
test('une partie refusée reste inconnue sans emporter les autres', async () => {
  const { send } = mocked({
    before: refused(500),
    queries: { rows: [{ keys: [seed + 'fiche', 'bois'], clicks: 1.5, impressions: 3, position: 1 }] },
    visits: refused(400),
  })
  const result = await run(send)
  assert.equal(result.rows[1].clicks, 10)
  assert.equal(result.rows[1].sessions, 23)
  assert.equal(result.rows[1].before, undefined)
  assert.deepEqual(
    [result.gsc?.before, result.gsc?.queries, result.queries],
    [undefined, undefined, []],
  )
  assert.equal(result.ga4?.assistants, undefined)
  assert.ok(result.gsc?.ai && result.rows[1].index && result.rows[1].mobile)
  assert.deepEqual(result.errors.map((error) => error.split(' · ').slice(0, 2).join(' · ')).sort(), [
    'GA4 · sessions d’assistants',
    'Search Console · période d’avant',
    'Search Console · requêtes',
  ])
  for (const view of ['lost', 'almost', 'rivals'] as const)
    assert.equal(googleTable(site, result, view), undefined, view)
})
test('un accès ou un quota refusé arrête la série sans divulguer Google ni perdre le reste', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ ...pages[0], url: seed + 'p' + i }))
  const data = { ...site, pages: [pages[0], ...many] }
  const inspect = many.map((_, i) => i + 1)
  let left = 6
  const { send, kinds } = mocked({
    pages: refused(401),
    index: () => (left-- > 0 ? Response.json(answers.index) : refused(429)()),
    mobile: refused(429),
  })
  const result = await run(send, { ...all, inspect, speed: [1, 2, 3] }, data)
  // Quatre demandes à la fois. Celles déjà parties répondent, aucune autre ne part.
  const sent = kinds().filter((kind) => kind === 'index').length
  assert.ok(sent >= 7 && sent <= 10, String(sent))
  assert.equal(kinds().filter((kind) => kind === 'mobile').length, 1)
  assert.ok(!kinds().includes('desktop'))
  assert.equal(result.rows.filter((row) => row.index).length, 6)
  assert.equal(result.gsc, undefined)
  assert.ok(result.ga4)
  const errors = result.errors.join('\n')
  assert.match(errors, /^Search Console · HTTP 401/m)
  assert.match(errors, /^Indexation · \/p\d+(?: et \d de plus)? · HTTP 429/m)
  assert.match(errors, /^Série d’indexations interrompue/m)
  assert.match(errors, /^PageSpeed · \/p0 sur mobile · HTTP 429/m)
  assert.doesNotMatch(errors, /confidentiel|access-test/)
  const failed = await run(async () => {
    throw new Error('détail confidentiel ' + token)
  })
  assert.doesNotMatch(JSON.stringify(failed), /confidentiel|access-test/)
})
test('une nouvelle demande remplace sa source et garde les autres mesures', async () => {
  const first = await run(mocked().send)
  const again = (request: GoogleRequest, others: Parameters<typeof mocked>[0] = {}) =>
    collectGoogle(site, first, request, access, signal, mocked(others).send)
  // Une page hors du crawl s’inspecte aussi. Son numéro change, pas son adresse.
  const inspected = await again({ ...none, gsc: all.gsc, inspect: [-3] })
  assert.equal(inspected.outside[2].index?.verdict, 'NEUTRAL')
  assert.deepEqual([inspected.rows[1].clicks, inspected.rows[1].sessions], [10, 23])
  assert.equal(first.outside[2].index, undefined)
  const fresh = await again(
    { ...search, inspect: [-1] },
    { pages: { rows: [ranked('nouvelle', 1, 5, 9), ranked('fiche', 2, 9, 8)] }, before: { rows: [] } },
  )
  const byUrl = new Map(fresh.outside.map((row) => [row.url, row]))
  assert.equal(byUrl.get(seed + 'autre')?.index?.verdict, 'NEUTRAL')
  assert.equal(byUrl.get(seed + 'autre')?.clicks, undefined)
  assert.equal(byUrl.get(seed + 'nouvelle')?.clicks, 1)
  assert.deepEqual(
    [fresh.rows[1].clicks, fresh.rows[1].before, fresh.rows[1].sessions],
    [2, undefined, 23],
  )
  assert.ok(fresh.outside.every((row, i) => row.page === -1 - i))
})
test('une réponse mal formée invalide la source et une annulation arrête la série', async () => {
  const wrong = { rows: [...answers.pages.rows, { keys: [seed], clicks: -1 }] }
  const malformed = await run(mocked({ pages: wrong }).send, search)
  assert.equal(malformed.gsc, undefined)
  assert.equal(malformed.rows[1].clicks, undefined)
  assert.ok(malformed.errors.length)
  // Sans position, une page ordinaire est illisible. Dans les réponses des IA, elle est normale.
  const unplaced = { rows: [ranked('fiche', 1, 2)] }
  assert.equal((await run(mocked({ pages: unplaced }).send, search)).gsc, undefined)
  const stop = new AbortController()
  const { send, calls } = mocked({
    pages: () => {
      stop.abort()
      return Response.json(answers.pages)
    },
  })
  await assert.rejects(collectGoogle(site, emptyGoogleReport(site), all, access, stop.signal, send), {
    name: 'AbortError',
  })
  assert.equal(calls.length, 1)
})
test('le compte de service signe uniquement les droits demandés et ignore toute destination externe', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const service = {
    type: 'service_account',
    client_email: 'test@synthetic.iam.gserviceaccount.com',
    private_key: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  }
  assert.throws(() =>
    importCredential(JSON.stringify({ ...service, token_uri: 'https://autre.example.org' })),
  )
  assert.throws(() => importCredential('secret\n' + token), { message: /Choisis un compte/ })
  assert.throws(() => importKey(token))
  assert.equal(importCredential(JSON.stringify({ access_token: token })).kind, 'token')
  const credential = importCredential(JSON.stringify(service))
  const scope = 'https://www.googleapis.com/auth/'
  for (const [request, scopes] of [
    [{ ...none, ga4: all.ga4 }, [scope + 'analytics.readonly']],
    [{ ...none, gsc: all.gsc, inspect: [1] }, [scope + 'webmasters.readonly']],
    [all, [scope + 'webmasters.readonly', scope + 'analytics.readonly']],
  ] as const) {
    const { send, calls } = mocked()
    const report = emptyGoogleReport(site)
    const result = await collectGoogle(
      ...([site, report, { ...request, inspect: [...request.inspect] } as GoogleRequest] as const),
      ...([{ credential }, signal, send] as const),
    )
    assert.deepEqual(result.errors, [])
    const [auth] = calls
    assert.equal(auth.url.href, 'https://oauth2.googleapis.com/token')
    const assertion = new URLSearchParams(String(auth.init.body)).get('assertion')!
    const [header, data, sig] = assertion.split('.')
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
    assert.equal(payload.iss, service.client_email)
    assert.equal(payload.aud, auth.url.href)
    assert.equal(payload.scope, scopes.join(' '))
    assert.equal(payload.exp - payload.iat, 300)
    assert.ok(
      verify(
        'RSA-SHA256',
        Buffer.from(header + '.' + data),
        pair.publicKey,
        Buffer.from(sig, 'base64url'),
      ),
    )
    assert.doesNotMatch(String(auth.init.body), /PRIVATE KEY/)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE KEY|access-test|gserviceaccount/)
  }
  // PageSpeed seul ne demande aucun jeton.
  const alone = mocked()
  const only = { ...none, speed: [1] }
  await collectGoogle(site, emptyGoogleReport(site), only, { credential }, signal, alone.send)
  assert.deepEqual(alone.kinds(), ['desktop', 'mobile'])
})
test('l’audit d’un serveur ne passe pas pour la démo et ne révèle pas son nom à Google', async () => {
  const at = (origin: string, server: Server): Crawl => ({
    ...site,
    seed: origin + '/',
    pages: pages.map((page) => ({ ...page, url: page.url.replace(seed, origin + '/') })),
    server,
  })
  const { send, calls } = mocked()
  for (const origin of [
    'http://boutique.test',
    'https://interne.example.org',
    'http://10.0.0.5:8080',
    'http://[::1]:3000',
  ]) {
    const data = at(origin, { origin, network: 'private' })
    const report = emptyGoogleReport(data)
    assert.deepEqual([isDemo(data), report.demo], [false, false], origin)
    assert.throws(() => demoGoogleReport(data), /Exemple disponible/)
    await assert.rejects(collectGoogle(data, report, all, access, signal, send), /sites publics/)
  }
  assert.equal(calls.length, 0)
  // Avec l’adresse du site, les pages gardent leurs clics. PageSpeed lit toujours la version en ligne.
  const local = { origin: 'http://localhost:3000', network: 'local' } as const
  const shown = (data: Crawl) =>
    googlePreview({ data, report: emptyGoogleReport(data), request: all, service: false, key: true })
  assert.match(
    shown({ ...site, server: local }),
    /mesure la version en ligne, pas http:\/\/localhost:3000\./,
  )
  assert.doesNotMatch(shown(site), /version en ligne/)
})

test('les domaines .test restent hors ligne et les exemples sont identifiés jusque dans le chat et les exports', async () => {
  const data = await demo()
  const sample = demoGoogleReport(data, period)
  const { send, calls } = mocked()
  await assert.rejects(collectGoogle(data, sample, all, access, signal, send), /sites publics/)
  assert.equal(calls.length, 0)
  const preview = googlePreview({ data, report: sample, request: all, service: true, key: true })
  assert.match(preview, /Aucun envoi/)
  assert.throws(() => demoGoogleReport(site))
  assert.match(describeGoogle(data, sample), /fictives/)
  assert.match(googleLocalAnswer(data, sample, 'Opportunités')!.text, /fictives/)
  assert.equal(JSON.parse(googleJson(sample)).demo, true)
  // Chaque tableau de la démonstration montre quelque chose, et s’exporte.
  for (const view of ['pages', 'ai', 'almost', 'ctr', 'rivals', 'lost', 'gaps', 'health'] as const)
    assert.match(googleCsv(data, sample, view), /^"demo".*\r\n"true"/, view)
  assert.equal(sample.rows.find((row) => row.status === 404)?.sessions, undefined)
  // Une page en noindex n’y reçoit pas de clics, et les totaux suivent les lignes.
  assert.ok(sample.rows.every((row) => !data.pages[row.page].noindex || !row.clicks))
  assert.equal(sample.gsc?.matched, sample.rows.filter((row) => row.clicks !== undefined).length)
})

// Une boîte de dialogue que l’essai n’attend pas le fait échouer.
const host = (expected: Partial<GoogleHost> = {}): GoogleHost => {
  const never = async () => assert.fail('Boîte de dialogue inattendue')
  return { read: never, confirm: never, save: never, ...expected }
}
const interrupted = /^Analyse interrompue\. Les demandes déjà envoyées/

test('rien ne part sans accord, et un refus ou un arrêt laissent la session intacte', async (t) => {
  const { send, calls } = mocked()
  const network = t.mock.method(globalThis, 'fetch', send)
  const session: GoogleSession = { ...startGoogle(site), access }
  const before = structuredClone(session)
  const command = { action: 'run', request: search } satisfies GoogleCommand
  const run = (signal: AbortSignal, confirm: GoogleHost['confirm']) =>
    runGoogle(session, command, site, host({ confirm }), signal)
  // Une demande impossible s’arrête avant la question.
  const attempt = (session: GoogleSession, gsc: string) => {
    const request = { ...search, gsc }
    return runGoogle(session, { action: 'run', request }, site, host(), signal)
  }
  await assert.rejects(attempt(session, 'sc-domain:ample.org'), /Utilise le préfixe exact/)
  await assert.rejects(attempt(startGoogle(site), all.gsc), /Importe un accès Google/)
  let shown = ''
  const refused = await run(signal, async (detail) => {
    shown = detail
    return false
  })
  assert.equal(refused, 'Envoi annulé.')
  assert.match(shown, /sc-domain:example\.org.*consommer le quota/s)
  assert.doesNotMatch(shown, /access-test|AIza/)
  // La personne quitte le panneau pendant la question. Un clic tardif n’envoie rien.
  const early = new AbortController()
  const left = await run(early.signal, async () => {
    early.abort()
    return true
  })
  assert.match(left, interrupted)
  assert.equal(calls.length, 0)
  const late = new AbortController()
  network.mock.mockImplementationOnce(async (...args) => {
    late.abort()
    return send(...args)
  })
  assert.match(await run(late.signal, async () => true), interrupted)
  assert.deepEqual(session, before)
  assert.equal(calls.length, 1)
  assert.equal(await run(signal, async () => true), 'Mesures reçues.')
  assert.equal(calls.length, 5)
  assert.equal(session.report.rows[1].clicks, 10)
  assert.equal(before.report.rows[1].clicks, undefined)
})
test('la confirmation coupe une très longue adresse, pas la demande', async (t) => {
  const { send, calls } = mocked()
  t.mock.method(globalThis, 'fetch', send)
  const url = seed + 'fiche/' + 'x'.repeat(2000) + '/fin'
  const others = Array.from({ length: 14 }, (_, i) => ({ ...pages[0], url: seed + 'p' + i }))
  const data = { ...site, pages: [{ ...pages[0], url }, ...others] }
  const request: GoogleRequest = { ...none, speed: [0], device: 'mobile' }
  let shown = ''
  const confirm = async (detail: string) => {
    shown = detail
    return true
  }
  const ask = (request: GoogleRequest) =>
    runGoogle(
      { ...startGoogle(data), access },
      { action: 'run', request },
      data,
      host({ confirm }),
      signal,
    )
  await ask(request)
  assert.ok(shown.length < 800)
  assert.match(shown, /example\.org\/fiche\/x+…x+\/fin/)
  assert.equal(calls[0].url.searchParams.get('url'), url)
  // Cinquante adresses pousseraient les boutons hors de l’écran. Le compte reste exact.
  const inspect = data.pages.map((_, i) => i)
  await ask({ ...none, gsc: all.gsc, inspect })
  assert.match(shown, /reçoit 15 adresses.*\/p8\net 5 autres\n/s)
  assert.equal(calls.filter(({ kind }) => kind === 'index').length, 15)
})
test('un accès importé reste en mémoire, loin de l’écran, des erreurs et des exports', async () => {
  const session = startGoogle(site)
  const importing = (action: 'auth' | 'key', read: GoogleHost['read'], stop = signal) =>
    runGoogle(session, { action }, site, host({ read }), stop)
  const file = async (isKey: boolean) => (isKey ? key : token) + '\n'
  await importing('auth', file)
  assert.equal(await importing('key', file), 'Accès chargé en mémoire. Aucun envoi effectué.')
  assert.deepEqual(session.access, access)
  const state = googleState(session)
  assert.deepEqual([state.credential, state.apiKey], ['token', true])
  // Un autre fichier, refusé, illisible, oublié ou choisi trop tard, ne remplace pas l’accès.
  await assert.rejects(
    importing('auth', async () => 'Bearer ' + token),
    { message: /^Choisis un compte de service/ },
  )
  const missing = async () => {
    throw new Error('ENOENT, open /Users/personne/' + token)
  }
  await assert.rejects(importing('auth', missing), { message: /^Opération Google impossible/ })
  assert.equal(await importing('auth', async () => undefined), 'Import annulé.')
  const stop = new AbortController()
  const late = async () => {
    stop.abort()
    return 'autre-' + token
  }
  assert.match(await importing('auth', late, stop.signal), interrupted)
  assert.deepEqual(session.access, access)
  const files: string[][] = []
  const save: GoogleHost['save'] = async (...file) => files.push(file) > 1
  const exporting = (command: GoogleCommand) =>
    runGoogle(session, command, site, host({ save }), signal)
  assert.equal(await exporting({ action: 'export', format: 'json' }), 'Export annulé.')
  const table = { action: 'export', format: 'csv', view: 'pages' } as const
  assert.equal(await exporting(table), 'Mesures Google exportées en CSV.')
  assert.deepEqual(
    files.map((file) => file.slice(1)),
    [
      ['sillage-google', 'json'],
      ['sillage-google-pages-du-crawl', 'csv'],
    ],
  )
  await assert.rejects(exporting({ ...table, view: 'lost' }), /Ce tableau est vide/)
  assert.doesNotMatch(JSON.stringify([state, files]), /access-test|AIza/)
  await runGoogle(session, { action: 'clear' }, site, host(), signal)
  assert.deepEqual(session, startGoogle(site))
})
test('la démonstration ne demande ni accès ni accord, et le chat lit ses mesures', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Envoi depuis la démonstration'))
  const data = await demo()
  const session = startGoogle(data)
  const act = (command: GoogleCommand, expected = host()) =>
    runGoogle(session, command, data, expected, signal)
  await assert.rejects(act({ action: 'auth' }), /Aucun accès nécessaire/)
  const request: GoogleRequest = { ...none, gsc: data.seed, stats: true }
  assert.equal(await act({ action: 'run', request }), 'Exemple recalculé localement.')
  let name = ''
  const save: GoogleHost['save'] = async (_text, file) => !!(name = file)
  await act({ action: 'export', format: 'json' }, host({ save }))
  assert.equal(name, 'sillage-google-demo')
  await act({ action: 'export', format: 'csv', view: 'gaps' }, host({ save }))
  assert.equal(name, 'sillage-google-demo-ecarts-avec-le-crawl')
  const chat = googleForChat(data, session.report, 'Quelles pages ont le plus de sessions GA4 ?')
  assert.match(chat.answer()!.text, /fictives/)
  assert.match(String(chat.summary()), /fictives/)
  // Un panneau jamais ouvert, puis ouvert sans rien mesurer.
  for (const report of [undefined, emptyGoogleReport(site)])
    assert.equal(googleForChat(site, report, 'Opportunités').summary(), undefined)
})
