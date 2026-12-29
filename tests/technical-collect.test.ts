import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import robotsParser from 'robots-parser'
import { pending } from '../src/checkpoint.ts'
import { crawlWithTransport, robotsReport, type Transport } from '../src/crawler.ts'
import { botRules } from '../src/geo-collect.ts'
import { code, fitProse, maxProse, prose, proseBudget } from '../src/prose.ts'
import { distance, fingerprint, neighbours } from '../src/similarity.ts'
import { isCrawl } from '../src/snapshot.ts'
import { technicalAudit } from '../src/technical-audit.ts'
import type { Crawl, TechnicalPage } from '../src/types.ts'

const seed = 'https://exemple.test/'
const fixture = JSON.parse(readFileSync(new URL('./fixtures/technical.json', import.meta.url), 'utf8'))

async function parse(body: string, url = seed, limit = 20) {
  const calls: string[] = []
  const data = await crawlWithTransport(
    url,
    async (href) => {
      calls.push(href)
      return href === url ? { status: 200, body } : { status: 404 }
    },
    { limit },
  )
  assert.deepEqual(calls, [url + 'robots.txt', url])
  assert.ok(isCrawl(data))
  return data
}

test('les deux moteurs extraient les mêmes déclarations sans interroger les ressources ni les variantes', async () => {
  const html = fixture.markup.join('')
  const { pages } = await parse(html)
  assert.deepEqual(pages[0].technical, fixture.expected)
  assert.equal(pages[0].title, 'Premier')
  assert.equal(pages[0].canonical, seed)
  assert.equal(pages[0].description, 'Contenu')
  assert.doesNotMatch(JSON.stringify(pages), /privé|secret|assets\.test|support@/)
  assert.equal((await parse(html, 'http://exemple.test/')).pages[0].technical?.insecureResources, 0)
})

test('chaque cas du jeu commun donne les mêmes relevés dans les deux moteurs', async () => {
  for (const { name, html, technical = {}, page = {}, missing } of fixture.cases) {
    const [result] = (await parse(html, seed, 1)).pages
    for (const [key, value] of Object.entries(technical))
      assert.deepEqual(result.technical![key as keyof TechnicalPage], value, name + ' · ' + key)
    for (const [key, value] of Object.entries(page))
      assert.deepEqual(result[key as keyof typeof result], value, name + ' · ' + key)
    if (missing) assert.deepEqual(result.geo?.document?.missing, missing, name)
  }
  for (const { text, invalid, sitemaps } of fixture.robots)
    assert.deepEqual(robotsReport(200, text), { robots: 200, invalid, sitemaps })
  for (const { text, path, refused } of fixture.bots) {
    const rules = robotsParser(seed + 'robots.txt', text)
    const bots = Object.entries(botRules(rules, new URL(path, seed).href))
    const found = bots.flatMap(([agent, rule]) => (rule!.allowed ? [] : [[agent, rule!.line]]))
    assert.deepEqual(Object.fromEntries(found), refused, text + path)
  }
})

test('l’empreinte rapproche deux textes presque identiques et ignore la navigation', async () => {
  const { base, close, other, short, expected } = fixture.similarity
  for (const [key, text] of Object.entries({ base, close, other, short }))
    assert.equal(fingerprint(text as string), expected[key], key)
  assert.ok(distance(expected.base, expected.close) <= 6)
  assert.ok(distance(expected.base, expected.other) > 6)
  const near = neighbours([expected.base, expected.other, expected.close, expected.base])
  assert.deepEqual([...near.keys()].sort(), [expected.base, expected.close].sort())
  assert.equal(near.get(expected.base)?.value, expected.close)
  const page = await parse(`<nav>Accueil Boutique</nav><p>${base}</p><footer>Mentions</footer>`)
  assert.equal(page.pages[0].similarity, expected.base)
  assert.doesNotMatch(JSON.stringify(page), /chêne massif/)
  assert.equal((await parse('<p>' + short + '</p>')).pages[0].similarity, '')
})

test('chaque page garde les mots de son texte courant sous une forme commune aux deux moteurs', async () => {
  const written = (lines: string[]) => lines.map((line) => line.split(' ').map(code).join('')).join('.')
  for (const [word, expected] of Object.entries(fixture.prose.codes)) assert.equal(code(word), expected)
  for (const { name, html, words } of fixture.prose.cases) {
    const data = await parse(html, seed, 1)
    assert.equal(data.pages[0].prose, written(words), name)
    assert.ok(isCrawl(data), name)
  }
  assert.equal((await parse('')).pages[0].prose, '')
  // Une page très longue garde le début de son texte, même sans la moindre ponctuation.
  assert.equal(prose('mot '.repeat(maxProse + 500)).length, 4 * maxProse)
  const pairs = prose('deux mots. '.repeat(maxProse))
  assert.equal(pairs.split('.').length, maxProse / 2)
  assert.ok(isCrawl({ ...(await parse('')), pages: [{ ...(await parse('')).pages[0], prose: pairs }] }))
  assert.equal(prose('un. '.repeat(3) + 'mot '.repeat(maxProse - 1) + '. deux mots').length, 7996)
})

test('les relevés de mots ont leur propre place, puis manquent sans raccourcir la visite', () => {
  const page = { prose: 'a'.repeat(8) }
  assert.equal(fitProse(page, proseBudget - 8), proseBudget)
  assert.ok(page.prose)
  assert.equal(fitProse(page, proseBudget - 7), proseBudget - 7)
  assert.ok(!('prose' in page))
  assert.equal(fitProse(page, 12), 12)
})

test('un texte proche d’un seul autre est signalé quel que soit l’ordre de la visite', () => {
  // Quatre bits séparent le milieu de chaque extrémité, huit séparent les extrémités.
  const [first, middle, last] = ['00', '0f', 'ff'].map((end) => end.padStart(16, '0'))
  for (const order of [
    [first, last, middle],
    [middle, first, last],
    [last, middle, first],
  ]) {
    const near = neighbours(order)
    assert.deepEqual(near.get(first), { value: middle, distance: 4 })
    assert.deepEqual(near.get(last), { value: middle, distance: 4 })
    assert.equal(near.get(middle)?.distance, 4)
  }
  assert.equal(neighbours([first, last]).size, 0)
})

test('un graphe JSON-LD trop grand laisse les propriétés inconnues sans mettre la syntaxe en doute', async () => {
  const graph = (n: number, last: object) =>
    `<script type="application/ld+json">${JSON.stringify([...Array(n).fill({ a: 1 }), last])}</script>`
  const read = async (body: string) => (await parse(body)).pages[0].geo!.document!
  const event = { '@type': 'Event', name: 'Visite' }
  assert.deepEqual((await read(graph(200, event))).missing, ['Event.startDate', 'Event.location'])
  const large = `<script type="application/ld+json">{"mainEntity":${JSON.stringify([...Array(1000).fill({ a: 1 }), event])}}</script>`
  const document = await read(large)
  assert.equal(document.missing, undefined)
  assert.equal(document.limited, false)
  assert.equal(document.invalidJson, 0)
})

const headers = {
  'content-type': 'text/html; charset=utf-8',
  'content-encoding': 'gzip',
  'x-robots-tag': 'nofollow',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}
const site =
  (routes: Record<string, Awaited<ReturnType<Transport>>>): Transport =>
  async (url) =>
    routes[url.slice(seed.length)] ?? { status: 404 }

test('la réponse HTTP est mesurée après décompression et ses protections sont résumées', async () => {
  const body = gzipSync('<title>Été</title><a href="/nue"></a><a href="/pdf"></a>')
  const robots = 'User-agent: Googlebot\nDisallow: /nue\nUser-agent: Bingbot\nDisallow: /\nrègle'
  const data = await crawlWithTransport(seed, async (url, signal) =>
    url === seed
      ? { status: 200, headers, body: body as unknown as string, ms: 42 }
      : site({
          'robots.txt': { status: 200, body: robots },
          nue: { status: 200, headers: { 'strict-transport-security': 'max-age=0' }, body: 'é' },
          pdf: { status: 200, headers: { 'content-type': 'application/pdf' } },
        })(url, signal),
  )
  assert.ok(isCrawl(data))
  const [home, bare, pdf] = data.pages
  assert.equal(home.title, 'Été')
  assert.deepEqual(home.http, {
    ms: 42,
    bytes: Buffer.byteLength('<title>Été</title><a href="/nue"></a><a href="/pdf"></a>'),
    gzip: true,
    charset: true,
    nofollow: true,
    hsts: true,
    csp: true,
    nosniff: true,
    frame: true,
  })
  assert.deepEqual(home.site, { robots: 200, invalid: 1, sitemaps: 0 })
  assert.deepEqual(home.searchBlocked, ['Bingbot'])
  assert.deepEqual(bare.http, {
    bytes: 2,
    gzip: false,
    charset: false,
    nofollow: false,
    hsts: false,
    csp: false,
    nosniff: false,
    frame: false,
  })
  assert.deepEqual(bare.searchBlocked, ['Googlebot', 'Bingbot'])
  assert.equal(bare.site, undefined)
  assert.equal(pdf.http, undefined)
  const absent = await crawlWithTransport(seed, site({ '': { status: 200, body: '' } }))
  assert.deepEqual(absent.pages[0].site, { robots: 404, invalid: 0, sitemaps: 0 })
})

test('une page de plus de 2 Mio est distinguée d’une panne, même compressée', async () => {
  const large = Buffer.alloc(2 * 1024 * 1024 + 1, 32)
  const read = (body: Buffer, encoding?: string) =>
    crawlWithTransport(
      seed,
      site({
        '': { status: 200, body: '<a href="/lourde"></a>' },
        lourde: {
          status: 200,
          headers: { 'content-encoding': encoding },
          body: body as unknown as string,
        },
      }),
    )
  for (const data of [await read(large), await read(gzipSync(large), 'gzip')]) {
    assert.deepEqual(data.reasons, ['size'])
    assert.equal(data.pages[1].error, 'size')
    assert.equal(data.pages[1].status, null)
  }
  for (const broken of [gzipSync('<p>Coupé</p>').subarray(0, 20), Buffer.from('<p>Pas du gzip</p>')])
    assert.deepEqual((await read(broken, 'gzip')).reasons, ['fetch'])
  const first = await crawlWithTransport(
    seed,
    site({ '': { status: 200, body: ' '.repeat(large.length) } }),
  )
  assert.equal(first.pages.length, 1)
  assert.equal(first.pages[0].error, 'size')
})

/** Petit site du jeu commun, avec la liste des adresses demandées. */
function resourceSite() {
  const calls: string[] = []
  const { robots, pages, files } = fixture.resources
  const transport: Transport = async (url) => {
    const key = url.slice(seed.length)
    calls.push(key)
    if (key === 'robots.txt') return { status: 200, body: robots }
    if (key in pages) return { status: 200, headers: { 'content-type': 'text/html' }, body: pages[key] }
    if (key in files) return files[key]
    throw new Error('Aucune réponse')
  }
  return { calls, transport }
}

test('chaque fichier du site est demandé une seule fois, redirections comprises, si l’option le demande', async () => {
  const { calls, transport } = resourceSite()
  const data = await crawlWithTransport(seed, transport, { resources: true })
  assert.deepEqual(calls, fixture.resources.calls)
  assert.deepEqual(
    data.pages.map((page) => page.resources),
    fixture.resources.expected,
  )
  assert.ok(isCrawl(data))
  // Un fichier absent ou muet ne rend pas la visite des pages incomplète.
  assert.equal(data.truncated, false)
  const plain = resourceSite()
  const pages = await crawlWithTransport(seed, plain.transport)
  assert.deepEqual(plain.calls, ['robots.txt', '', 'deux', 'trois'])
  assert.ok(pages.pages.every((page) => page.resources === undefined))
})

test('une visite suspendue pendant un fichier reprend sans redemander ceux des pages terminées', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-fichiers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkpoint = join(dir, 'reprise.sqlite')
  const pause = new AbortController()
  const first = resourceSite()
  await assert.rejects(
    crawlWithTransport(
      seed,
      async (url, signal) => {
        if (url.endsWith('/logo.png')) pause.abort()
        return first.transport(url, signal)
      },
      { checkpoint, resources: true, signal: pause.signal },
    ),
  )
  assert.deepEqual(pending(checkpoint), {
    seed,
    limit: 20,
    javascript: false,
    resources: true,
    total: 1,
  })
  const second = resourceSite()
  await assert.rejects(crawlWithTransport(seed, second.transport, { checkpoint }), /paramètres/)
  const data = await crawlWithTransport(seed, second.transport, { checkpoint, resources: true })
  const { calls, expected } = fixture.resources
  assert.deepEqual(second.calls, ['robots.txt', ...calls.slice(calls.indexOf('deux'))])
  assert.deepEqual(
    data.pages.map((page) => page.resources),
    expected,
  )
})

test('un fichier en panne n’arrête pas la visite. Le budget, un arrêt et des refus répétés laissent un reste compté.', async () => {
  const image = (i: number) => `<img src="/${i}.png">`
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => image(from + i))
  const pages: Record<string, string> = {
    '': range(0, 498).join('') + '<a href="/suite"></a><a href="/fin"></a>',
    suite: range(490, 505).join(''),
    fin: image(0) + image(600),
  }
  let files = 0
  const read = (
    reply: (n: number) => Awaited<ReturnType<Transport>>,
    { finish, robots, limit }: { finish?: AbortSignal; robots?: string; limit?: number } = {},
  ) => {
    files = 0
    return crawlWithTransport(
      seed,
      async (url) => {
        const key = url.slice(seed.length)
        if (key in pages) return { status: 200, body: pages[key] }
        if (key === 'robots.txt' && robots) return { status: 200, body: robots }
        return key.endsWith('.png') ? reply(++files) : { status: 404 }
      },
      { resources: true, finish, limit },
    )
  }
  const counts = (data: Crawl) => data.pages.map(({ resources: r }) => [r!.used.length, r!.unchecked])
  const all = [
    [498, 0],
    [10, 5],
    [1, 1],
  ]
  const three = [
    [3, 495],
    [0, 15],
    [1, 1],
  ]
  for (const [status, requested, expected] of [
    [() => 200, 500, all],
    [(n) => (n % 3 ? 503 : 200), 500, all],
    [() => 503, 3, three],
    [(n) => (n === 3 ? 429 : 200), 3, three],
  ] as [(n: number) => number, number, number[][]][]) {
    const data = await read((n) => ({ status: status(n) }))
    assert.equal(files, requested)
    assert.deepEqual(counts(data), expected)
    // Les pages sont toutes lues. La visite reste complète.
    assert.deepEqual(data.reasons, [])
  }
  // Un fichier interdit ou sans réponse n’interrompt pas une suite de refus.
  const silent = await read(
    (n) => {
      if (n % 2) return { status: 503 }
      throw new Error('panne')
    },
    { robots: 'User-agent: *\nDisallow: /3.png' },
  )
  assert.equal(files, 5)
  assert.deepEqual(counts(silent), [
    [6, 492],
    [0, 15],
    [1, 1],
  ])
  const stop = new AbortController()
  const stopped = await read(
    (n) => {
      if (n === 7) stop.abort()
      return { status: 200 }
    },
    { finish: stop.signal },
  )
  assert.deepEqual(counts(stopped), [[7, 491]])
  assert.deepEqual(stopped.reasons, ['stopped'])
  // Même sans page suivante, les fichiers qui manquent rendent la visite incomplète.
  const last = new AbortController()
  const cut = await read(
    () => {
      last.abort()
      return { status: 200 }
    },
    { finish: last.signal, limit: 1 },
  )
  assert.deepEqual(counts(cut), [[1, 497]])
  assert.deepEqual(cut.reasons, ['limit', 'stopped'])
})

test('un statut hors norme est gardé tel quel et l’audit reste enregistrable', async () => {
  const data = await crawlWithTransport(
    seed,
    async (url) =>
      url === seed
        ? { status: 200, body: '<script src="/a.js"></script><a href="/mur"></a>' }
        : { status: url.endsWith('/robots.txt') ? 404 : 999 },
    { resources: true },
  )
  assert.deepEqual([data.pages[1].status, data.pages[0].resources?.checked[0].status], [999, 999])
  assert.ok(isCrawl(data))
  assert.deepEqual(
    technicalAudit(data)
      .findings.filter(({ code }) => code === 'http_5xx' || code === 'asset_broken')
      .map(({ code, evidence }) => [code, evidence]),
    [
      ['asset_broken', 'JavaScript · HTTP 999'],
      ['http_5xx', 'HTTP 999'],
    ],
  )
})

test('la source et la base déterminent les ressources mixtes, les champs vides ne sont pas déclarés', async () => {
  const { pages } = await parse(`
    <html lang=" "><base href="http://autre.test/">
    <meta name="viewport" content=" "><meta property="og:title" content=""><meta property="og:image">
    <link rel="preload" href="/fonts">
    <img src="/image"><audio src="//assets.test/audio"></audio><iframe src=""></iframe>`)
  const signals = pages[0].technical!
  assert.equal(signals.insecureResources, 3)
  assert.equal(signals.lang, '')
  assert.ok(!signals.viewport && !signals.ogTitle && !signals.ogImage)
  const pdf = await crawlWithTransport(seed, async (url) =>
    url === seed
      ? { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7' }
      : { status: 404 },
  )
  assert.equal(pdf.pages[0].technical, undefined)
})

test('la limite fait état des variantes non conservées, sans les qualifier de malformées', async () => {
  const alternate = (path: string) =>
    '<link rel="alternate" hreflang="en-US" href="' + seed + path + '">'
  const read = async (body: string) => (await parse(body)).pages[0].technical!
  const full = alternate('us').repeat(32)
  assert.equal((await read(full)).hreflangTruncated, false)
  const many = await read(full + alternate('more'))
  assert.equal(many.hreflang.length, 32)
  assert.equal(many.hreflangTruncated, true)
  assert.equal(many.hreflangInvalid, 0)
  const large = await read(alternate('a'.repeat(4000)).repeat(9))
  assert.equal(large.hreflang.length, 8)
  assert.equal(large.hreflangTruncated, true)
  assert.equal(large.hreflangInvalid, 0)
})

test('les anciennes captures restent lisibles et les signaux importés sont bornés et validés', async () => {
  const data = await parse(fixture.markup.join(''))
  const page = data.pages[0]
  const signals = ['technical', 'http', 'similarity', 'prose', 'searchBlocked', 'site'] as const
  const { ...complete } = page
  for (const key of signals) {
    delete page[key]
    assert.ok(isCrawl(data), key)
  }
  const variant = { lang: 'fr', url: seed }
  for (const changes of [
    { images: 2 },
    { misplaced: -1 },
    { doctype: undefined },
    { ogUrl: 'javascript:1' },
    { nofollowLinks: [0] },
    { nofollowLinks: '0' },
    { missingDimensions: 5 },
    { missingAlt: -1 },
    { emptyAlt: 0.1 },
    { lang: 'x'.repeat(65) },
    { lang: '<html>' },
    { ogTitle: 'yes' },
    { viewport: 1 },
    { canonicalCount: undefined },
    { hreflang: Array(33).fill(variant) },
    { hreflang: Array(10).fill({ ...variant, url: seed + 'a'.repeat(3800) }) },
    { hreflang: [{ ...variant, lang: '**' }] },
    { hreflang: [{ ...variant, url: 'https://demo:pass@exemple.test/' }] },
    { hreflang: [{ ...variant, url: 'javascript:void(0)' }] },
    { hreflang: [{ ...variant, url: '/fr' }] },
    { hreflang: [{ ...variant, url: seed + '#fragment' }] },
  ]) {
    page.technical = { ...fixture.expected, ...changes }
    assert.equal(isCrawl(data), false, JSON.stringify(changes).slice(0, 80))
  }
  Object.assign(page, complete, { links: [seed + 'a', seed + 'b'] })
  const accepted = (changes: object) =>
    isCrawl({ ...data, pages: [{ ...page, ...changes }] } as unknown as Crawl)
  const nofollow = (...nofollowLinks: number[]) => ({
    technical: { ...fixture.expected, nofollowLinks },
  })
  assert.ok(accepted(nofollow(0, 1)))
  assert.ok(!accepted(nofollow(1, 0)) && !accepted(nofollow(1, 1)) && !accepted(nofollow(2)))
  for (const changes of [
    { http: { ...page.http, bytes: 2_097_153 } },
    { http: { ...page.http, gzip: 'oui' } },
    { http: { ...page.http, ms: -1 } },
    { similarity: 'xyz' },
    { similarity: '0'.repeat(15) },
    { prose: 'abcd' },
    { prose: 'abcdefgh.' },
    { prose: 'abcdefg' },
    { prose: 'abcd fgh' },
    { prose: 'abcdefgh.'.repeat(999) + 'abcdefghijkl' },
    { prose: null },
    { searchBlocked: ['Autre'] },
    { searchBlocked: ['Bingbot', 'Bingbot'] },
    { searchBlocked: 'Googlebot' },
    { site: { robots: 200, invalid: 0 } },
    { site: { robots: 99, invalid: 0, sitemaps: 0 } },
    { site: { robots: 200, invalid: 0, sitemaps: 0, closed: false } },
    { serverUrls: 'http://localhost:3000' },
  ])
    assert.equal(accepted(changes), false, JSON.stringify(changes))
  const closed = { robots: 200, invalid: 0, sitemaps: 0, closed: true }
  const served = (server: object, changes = {}) =>
    isCrawl({ ...data, server, pages: [{ ...page, ...changes }] } as unknown as Crawl)
  const local = { origin: 'http://localhost:3000', network: 'local' }
  assert.ok(served(local, { site: closed, serverUrls: true }))
  assert.ok(served({ ...local, declared: true }))
  for (const server of [
    { ...local, origin: 'http://localhost:3000/' },
    { ...local, origin: 'http://nom:mdp@localhost:3000' },
    { ...local, network: 'autre' },
    { ...local, network: undefined },
    { ...local, declared: 'oui' },
  ])
    assert.equal(served(server), false, JSON.stringify(server))
  const [resources] = fixture.resources.expected
  const [file] = resources.checked
  assert.ok(accepted({ resources }))
  for (const changes of [
    { used: [1, 0] },
    { used: [500] },
    { used: undefined },
    { unchecked: -1 },
    { external: undefined },
    { checked: Array(501).fill(file) },
    ...[
      { url: 'https://autre.test/a.png' },
      { url: seed + 'a.png', kind: 'font' },
      { status: 99 },
      { error: 'texte du site' },
      { redirect: 'javascript:1' },
      { bytes: -1 },
      { bytes: undefined },
      { cached: 'oui' },
      { html: undefined },
      { blocked: ['Autre'] },
    ].map((change) => ({ checked: [{ ...file, ...change }] })),
  ])
    assert.equal(
      accepted({ resources: { ...resources, ...changes } }),
      false,
      JSON.stringify(changes).slice(0, 200),
    )
})

test('la reprise rejette des signaux altérés avant toute requête', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-tech-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkpoint = join(dir, 'reprise.sqlite')
  const data = await crawlWithTransport(
    seed,
    async (url) => (url === seed ? { status: 200, body: '<img src="/icon.svg">' } : { status: 404 }),
    { checkpoint },
  )
  const page = data.pages[0]
  page.technical!.emptyAlt = 1 // The same image cannot both lack alt and have an empty alt.
  const db = new DatabaseSync(checkpoint)
  try {
    db.prepare('UPDATE queue SET page=? WHERE id=1').run(JSON.stringify(page))
  } finally {
    db.close()
  }
  const calls: string[] = []
  await assert.rejects(
    crawlWithTransport(
      seed,
      async (url) => {
        calls.push(url)
        return { status: 404 }
      },
      { checkpoint },
    ),
    /invalide/,
  )
  assert.deepEqual(calls, [])
})
