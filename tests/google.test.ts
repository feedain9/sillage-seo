import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import test from 'node:test'
import { collectGoogle, importCredential, importKey } from '../src/google-api.ts'
import { demo } from '../src/demo.ts'
import {
  demoGoogleReport,
  describeGoogle,
  emptyGoogleReport,
  exportGoogle,
  googleLocalAnswer,
  googleMetrics,
  googlePreview,
  isDemo,
  parseGoogleCommand,
  validateGoogleRequest,
} from '../src/google.ts'
import {
  googleForChat,
  googleState,
  runGoogle,
  startGoogle,
  type GoogleHost,
  type GoogleSession,
} from '../src/google-session.ts'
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
const period = { start: '2025-01-01', end: '2025-01-31' }
const all: GoogleRequest = {
  ...period,
  gsc: 'sc-domain:example.org',
  ga4: '123456789',
  device: 'both',
  pages: [1],
}
const token = 'access-test-' + 'z'.repeat(28)
const key = 'AIza' + 'X'.repeat(35)
const access = { credential: importCredential(token), key: importKey(key) }
const signal = new AbortController().signal
const gscRows = [
  { keys: [seed + 'fiche'], clicks: 10, impressions: 210, position: 7.3 },
  { keys: [seed + 'fiche?code=prive'], clicks: 0, impressions: 1, position: 23 },
  { keys: [seed + 'autre'], clicks: 9, impressions: 400, position: 1.6 },
]
const gaRows = [
  'boutique.example.org/fiche',
  'boutique.example.org/fiche?code=prive',
  'other.example.org/fiche',
].map((value, i) => ({ dimensionValues: [{ value }], metricValues: [{ value: String(23 + i) }] }))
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
})
type Call = { url: URL; init: RequestInit }
function mocked(handler: (n: number) => Response) {
  const calls: Call[] = []
  const send: typeof fetch = async (input, init) => {
    calls.push({ url: new URL(String(input)), init: init ?? {} })
    return handler(calls.length)
  }
  return { send, calls }
}
const run = (send: typeof fetch, request = all) =>
  collectGoogle(site, emptyGoogleReport(site), request, access, signal, send)

test('les commandes IPC refusent options inconnues, périodes incohérentes et pages hors périmètre', () => {
  const valid = { action: 'run', request: all }
  assert.deepEqual(parseGoogleCommand(valid), valid)
  for (const other of [
    null,
    [],
    { action: 'ouvrir' },
    { action: 'status', token },
    { action: 'export', format: 'sql' },
    { action: 'key', path: 'x' },
  ])
    assert.throws(() => parseGoogleCommand(other))
  for (const patch of [
    { pages: [0, 0] },
    { pages: [1, 2, 3, 4, 5, 6] },
    { pages: [-1] },
    { pages: [1.1] },
    { pages: '1' },
    { pages: new Array(1) },
    { ga4: 'G-AB123' },
    { ga4: '123/extra' },
    { start: '2025-01-32' },
    { start: '2024-01-01' },
    { start: '2025-02-01' },
    { end: '9999-10-10' },
    { device: 'tv' },
    { path: 'x' },
  ])
    assert.throws(() => parseGoogleCommand({ action: 'run', request: { ...all, ...patch } }))
  for (const patch of [
    { gsc: 'sc-domain:ample.org' },
    { gsc: 'https://other.example.org/' },
    { gsc: seed + 'fiche?code=prive' },
    { gsc: 'https://test:secret@boutique.example.org/' },
    { pages: [2] },
    { pages: [3] },
    { pages: [4] },
    { pages: [99] },
  ])
    assert.throws(() => validateGoogleRequest(site, { ...all, ...patch }))
  assert.doesNotThrow(() => validateGoogleRequest(site, { ...all, gsc: seed }))
})
test('les trois sources respectent l’aperçu, isolent leurs autorisations et rapprochent les URL exactes', async () => {
  const preview = googlePreview(site, all, false, true)
  assert.ok(preview.includes(seed + 'fiche') && preview.includes(all.ga4) && preview.includes(all.gsc))
  assert.doesNotMatch(preview, /code=prive|access-test|AIza/)
  const responses = [{ rows: gscRows }, { rows: gaRows, rowCount: 4 }, psi(0.79), psi(0.93)]
  const { send, calls } = mocked((n) => Response.json(responses[n - 1]))
  const result = await run(send)
  assert.deepEqual(result.errors, [])
  assert.equal(calls.length, 4)
  const [gsc, ga, mobile, desktop] = calls
  assert.equal(
    gsc.url.href,
    'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.org/searchAnalytics/query',
  )
  assert.equal(
    ga.url.href,
    'https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport',
  )
  assert.deepEqual(JSON.parse(String(gsc.init.body)), {
    startDate: period.start,
    endDate: period.end,
    dimensions: ['page'],
    type: 'web',
    dataState: 'final',
    rowLimit: 25000,
  })
  const request = JSON.parse(String(ga.init.body))
  assert.deepEqual(request.dimensions, [{ name: 'fullPageUrl' }])
  assert.deepEqual(request.metrics, [{ name: 'sessions' }])
  for (const call of calls) {
    assert.equal(call.init.redirect, 'error')
    assert.equal(call.init.credentials, 'omit')
    assert.ok(!call.url.href.includes(key) && !call.url.href.includes(token))
  }
  for (const call of [gsc, ga]) {
    const headers = new Headers(call.init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer ' + token)
    assert.equal(headers.get('X-Goog-Api-Key'), null)
    assert.doesNotMatch(String(call.init.body), /fiche|prive/)
  }
  for (const call of [mobile, desktop]) {
    const headers = new Headers(call.init.headers)
    assert.equal(call.url.hostname, 'pagespeedonline.googleapis.com')
    assert.equal(call.url.searchParams.get('url'), seed + 'fiche')
    assert.equal(call.url.searchParams.get('strategy'), call === mobile ? 'mobile' : 'desktop')
    assert.equal(headers.get('X-Goog-Api-Key'), key)
    assert.equal(headers.get('Authorization'), null)
  }
  assert.equal(result.gsc?.matched, 2)
  assert.equal(result.ga4?.matched, 2)
  assert.equal(result.ga4?.limited, true)
  assert.equal(result.rows[1].clicks, 10)
  assert.equal(result.rows[1].sessions, 23)
  assert.equal(result.rows[2].sessions, 24)
  assert.equal(result.rows[2].clicks, 0)
  assert.equal(result.rows[0].clicks, undefined)
  assert.equal(result.rows[1].mobile?.score, 79)
  assert.equal(result.rows[1].desktop?.score, 93)
  assert.equal(result.rows[1].mobile?.tbtMs, 0)
  assert.equal(googleMetrics(result).impressions, 211)
  assert.equal(googleMetrics(result).bestSessions?.sessions, 24)
  assert.deepEqual(googleLocalAnswer(result, 'Quelles opportunités SEO ?')?.urls, [seed + 'fiche'])
  assert.deepEqual(googleLocalAnswer(result, 'Quelles pages ont le plus de sessions GA4 ?')?.urls, [
    pages[2].url,
    pages[1].url,
  ])
  assert.equal(googleLocalAnswer(result, 'Pages en 404'), undefined)
  assert.equal(googleLocalAnswer(result, 'Clics Search Console')?.urls[0], pages[1].url)
  assert.deepEqual(googleLocalAnswer(result, 'Quels scores PageSpeed sur mobile ?')?.urls, [
    pages[1].url,
  ])
  for (const text of [
    describeGoogle(result),
    exportGoogle(result, 'csv'),
    exportGoogle(result, 'json'),
  ]) {
    assert.doesNotMatch(text, /code=prive|AIza|access-test|123456789|sc-domain/)
  }
  const json = JSON.parse(exportGoogle(result, 'json'))
  assert.equal(json.rows.length, 5)
  assert.equal(json.rows[1].url, json.rows[2].url)
  assert.notEqual(json.rows[1].page, json.rows[2].page)
  assert.equal(json.rows[2].clicks, 0)
  assert.equal(json.redacted, true)
})
test('une erreur de quota interrompt PageSpeed sans divulguer Google ni perdre les sessions', async () => {
  const { send, calls } = mocked((n) =>
    n === 2
      ? Response.json({ rows: gaRows })
      : new Response('détail confidentiel ' + token, { status: n === 1 ? 401 : 429 }),
  )
  const result = await run(send)
  assert.equal(calls.length, 3)
  assert.equal(result.rows[1].sessions, 23)
  assert.equal(result.gsc, undefined)
  assert.match(result.errors.join(' '), /401.*429/)
  assert.doesNotMatch(result.errors.join(' '), /confidentiel|access-test/)
  const failed = await run(async () => {
    throw new Error('détail confidentiel ' + token)
  })
  assert.doesNotMatch(JSON.stringify(failed), /confidentiel|access-test/)
})
test('une réponse mal formée invalide la source et une annulation arrête la série', async () => {
  const malformed = await run(
    async () => Response.json({ rows: [...gscRows, { keys: [seed], clicks: -1 }] }),
    { ...all, ga4: '', pages: [] },
  )
  assert.equal(malformed.gsc, undefined)
  assert.equal(malformed.rows[1].clicks, undefined)
  assert.ok(malformed.errors.length)
  const stop = new AbortController()
  const { send, calls } = mocked(() => {
    stop.abort()
    return Response.json({ rows: gscRows })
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
  const { send, calls } = mocked((n) =>
    n === 1 ? Response.json({ access_token: token }) : Response.json({ rows: gaRows }),
  )
  const result = await collectGoogle(
    site,
    emptyGoogleReport(site),
    { ...all, gsc: '', pages: [] },
    { credential },
    signal,
    send,
  )
  assert.equal(result.ga4?.matched, 2)
  assert.equal(calls.length, 2)
  const auth = calls[0]
  assert.equal(auth.url.href, 'https://oauth2.googleapis.com/token')
  const assertion = new URLSearchParams(String(auth.init.body)).get('assertion')!
  const [header, data, sig] = assertion.split('.')
  const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
  assert.equal(payload.iss, service.client_email)
  assert.equal(payload.aud, auth.url.href)
  assert.equal(payload.scope, 'https://www.googleapis.com/auth/analytics.readonly')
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
})
test('l’audit d’un serveur ne passe pas pour la démo et ne révèle pas son nom à Google', async () => {
  const at = (origin: string, server: Server): Crawl => ({
    ...site,
    seed: origin + '/',
    pages: pages.map((page) => ({ ...page, url: page.url.replace(seed, origin + '/') })),
    server,
  })
  const { send, calls } = mocked(() => Response.json({}))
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
  const preview = googlePreview({ ...site, server: local }, all, false, true)
  assert.match(preview, /mesure la version en ligne, pas http:\/\/localhost:3000\./)
  assert.doesNotMatch(googlePreview(site, all, false, true), /version en ligne/)
})

test('les domaines .test restent hors ligne et les exemples sont identifiés jusque dans le chat et les exports', async () => {
  const data = await demo()
  const sample = demoGoogleReport(data, period)
  const { send, calls } = mocked(() => Response.json({}))
  await assert.rejects(collectGoogle(data, sample, all, access, signal, send), /sites publics/)
  assert.equal(calls.length, 0)
  assert.match(googlePreview(data, all, true, true), /Aucun envoi/)
  assert.throws(() => demoGoogleReport(site))
  assert.match(describeGoogle(sample), /fictives/)
  assert.match(googleLocalAnswer(sample, 'Opportunités')!.text, /fictives/)
  assert.equal(JSON.parse(exportGoogle(sample, 'json')).demo, true)
  assert.match(exportGoogle(sample, 'csv'), /^"demo".*\r\n"true"/)
  assert.equal(sample.rows.find((row) => row.status === 404)?.sessions, undefined)
})

// Une boîte de dialogue que l’essai n’attend pas le fait échouer.
const host = (expected: Partial<GoogleHost> = {}): GoogleHost => {
  const never = async () => assert.fail('Boîte de dialogue inattendue')
  return { read: never, confirm: never, save: never, ...expected }
}
const interrupted = /^Analyse interrompue\. Les demandes déjà envoyées/

test('rien ne part sans accord, et un refus ou un arrêt laissent la session intacte', async (t) => {
  const { send, calls } = mocked(() => Response.json({ rows: gscRows }))
  const network = t.mock.method(globalThis, 'fetch', send)
  const session: GoogleSession = { ...startGoogle(site), access }
  const before = structuredClone(session)
  const command: GoogleCommand = { action: 'run', request: { ...all, ga4: '', pages: [] } }
  const run = (signal: AbortSignal, confirm: GoogleHost['confirm']) =>
    runGoogle(session, command, site, host({ confirm }), signal)
  // Une demande impossible s’arrête avant la question.
  const attempt = (session: GoogleSession, gsc: string) => {
    const request = { ...command.request, gsc }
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
  assert.equal(await run(signal, async () => true), 'Mesures reçues.')
  assert.equal(calls.length, 2)
  assert.equal(session.report.rows[1].clicks, 10)
  assert.equal(before.report.rows[1].clicks, undefined)
})
test('la confirmation coupe une très longue adresse, pas la demande', async (t) => {
  const { send, calls } = mocked(() => Response.json(psi(0.5)))
  t.mock.method(globalThis, 'fetch', send)
  const url = seed + 'fiche/' + 'x'.repeat(2000) + '/fin'
  const data = { ...site, pages: [{ ...pages[0], url }] }
  const request: GoogleRequest = { ...all, gsc: '', ga4: '', pages: [0], device: 'mobile' }
  let shown = ''
  const confirm = async (detail: string) => {
    shown = detail
    return true
  }
  await runGoogle(startGoogle(data), { action: 'run', request }, data, host({ confirm }), signal)
  assert.ok(shown.length < 800)
  assert.match(shown, /example\.org\/fiche\/x+…x+\/fin/)
  assert.equal(calls[0].url.searchParams.get('url'), url)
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
  const exporting = (format: 'json' | 'csv') =>
    runGoogle(session, { action: 'export', format }, site, host({ save }), signal)
  assert.equal(await exporting('json'), 'Export annulé.')
  assert.equal(await exporting('csv'), 'Mesures Google exportées en CSV.')
  assert.deepEqual(files[1].slice(1), ['sillage-google', 'csv'])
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
  const request: GoogleRequest = { ...period, gsc: '', ga4: '', pages: [], device: 'mobile' }
  assert.equal(await act({ action: 'run', request }), 'Exemple recalculé localement.')
  let name = ''
  const save: GoogleHost['save'] = async (_text, file) => !!(name = file)
  await act({ action: 'export', format: 'json' }, host({ save }))
  assert.equal(name, 'sillage-google-demo')
  const chat = googleForChat(session.report, 'Quelles pages ont le plus de sessions GA4 ?')
  assert.match(chat.answer()!.text, /fictives/)
  assert.match(String(chat.summary()), /fictives/)
  // Un panneau jamais ouvert, puis ouvert sans rien mesurer.
  for (const report of [undefined, emptyGoogleReport(site)])
    assert.equal(googleForChat(report, 'Opportunités').summary(), undefined)
})
