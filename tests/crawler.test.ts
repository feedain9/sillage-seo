import assert from 'node:assert/strict'
import { isIP } from 'node:net'
import test from 'node:test'
import { technicalAudit } from '../src/technical-audit.ts'
import { reachable } from '../src/address.ts'
import { crawlWithTransport, type Transport } from '../src/crawler.ts'

const origin = 'https://exemple.test'
const start = origin + '/'
type Reply = Awaited<ReturnType<Transport>>

function site(routes: Record<string, Reply>) {
  const calls: string[] = []
  const transport: Transport = async (url) => {
    calls.push(url)
    return routes[url.slice(origin.length)] ?? { status: 404 }
  }
  return { calls, transport }
}

test('extracts static SEO fields, resolves URLs, deduplicates targets and visits breadth-first', async () => {
  const { calls, transport } = site({
    '/': {
      status: 200,
      headers: { 'Content-Type': 'text/HTML; charset=utf-8' },
      body: `
      <title> Café &amp; thé </title><base href="/fr/">
      <meta name="Description" content=" Conseils ">
      <link rel="alternate CANONICAL" href="./accueil">
      <h1>Des <em>feuilles</em> <br>de thé</h1><h1>Conseils</h1>
      <a href="blog#haut">Blog</a><a href="/fr/blog">Blog</a>
      <a href="?q=th%C3%A9">Rechercher</a>
      <script>document.write('<a href="/faux">')</script>
      <template><a href="/invisible"></a></template>`,
    },
    '/fr/blog': { status: 200, body: '<a href="/archive">Lire</a><a href="/">Retour</a>' },
    '/fr/?q=th%C3%A9': { status: 404, body: '<a href="/pas-ici">Erreur</a>' },
    '/archive': { status: 200, body: '<meta name="robots" content="NOINDEX, follow">' },
  })
  const seen: string[] = []
  const result = await crawlWithTransport(start + '#intro', transport, {
    onPage: (p) => seen.push(p.url),
  })
  assert.equal(result.seed, start)
  assert.equal(result.truncated, false)
  assert.equal(result.limit, 20)
  assert.equal(result.rulesVersion, '0.5')
  assert.equal(result.javascript, false)
  assert.deepEqual(result.reasons, [])
  assert.ok(result.created)
  assert.equal(new Date(result.created).toISOString(), result.created)
  assert.deepEqual(
    calls,
    ['robots.txt', '', 'fr/blog', 'fr/?q=th%C3%A9', 'archive'].map((s) => start + s),
  )
  assert.deepEqual(seen, calls.slice(1))
  assert.deepEqual(
    result.pages.map((p) => p.depth),
    [0, 1, 1, 2],
  )
  const { geo, technical, http, site: robots, ...first } = result.pages[0]
  assert.ok(geo && http)
  assert.deepEqual(robots, { robots: 404, invalid: 0, sitemaps: 0 })
  assert.equal(technical?.canonicalCount, 1)
  assert.equal(technical?.hreflangInvalid, 0)
  assert.deepEqual(first, {
    url: start,
    status: 200,
    depth: 0,
    title: 'Café & thé',
    description: 'Conseils',
    canonical: start + 'fr/accueil',
    h1: ['Des feuilles de thé', 'Conseils'],
    links: [start + 'fr/blog', start + 'fr/?q=th%C3%A9'],
    contentType: 'text/html',
    contentHash: '46ca8a9b1e2b7546ac46002cfffaa927dfad472a6f860a7b7a1ee30206ff7bf7',
    wordCount: 8,
    similarity: '',
    prose: '',
    searchBlocked: [],
    redirect: '',
    error: '',
    noindex: false,
  })
  assert.equal(result.pages[2].status, 404)
  assert.equal(result.pages[3].noindex, true)
})

test('never follows other origins, non-HTTP schemes, credentialed URLs or redirect loops', async () => {
  const { calls, transport } = site({
    '/': {
      status: 200,
      body: `
      <a href="http://exemple.test/page"></a><a href="https://exemple.test:8443/"></a>
      <a href="//autre.test/"></a><a href="https://nom:mdp@exemple.test/"></a>
      <a href="javascript:void(0)"></a><a href="mailto:test@exemple.test"></a>
      <a href="/externe"></a><a href="/interne"></a>`,
    },
    '/externe': { status: 302, headers: { Location: 'https://autre.test/cible' } },
    '/interne': { status: 301, headers: { location: 'fin#ici' } },
    '/fin': { status: 308, headers: { location: '/' } },
  })
  const { pages } = await crawlWithTransport(start, transport)
  assert.deepEqual(
    calls,
    ['robots.txt', '', 'externe', 'interne', 'fin'].map((s) => start + s),
  )
  assert.deepEqual(
    pages.map((p) => p.redirect),
    ['', 'https://autre.test/cible', start + 'fin', start],
  )
})

test('enforces robots rules on links and redirects, with a specific allow exception', async () => {
  const { calls, transport } = site({
    '/robots.txt': { status: 307, headers: { location: '/bot' } },
    '/bot': { status: 200, body: 'User-agent: SillageBot\nDisallow: /prive\nAllow: /prive/public$' },
    '/': { status: 200, body: '<a href="/prive/1"></a><a href="/prive/public"></a><a href="/go"></a>' },
    '/go': { status: 302, headers: { Location: '/prive/2' } },
  })
  const { pages } = await crawlWithTransport(start, transport)
  assert.deepEqual(
    calls,
    ['robots.txt', 'bot', '', 'prive/public', 'go'].map((s) => start + s),
  )
  assert.deepEqual(
    pages.filter((p) => p.error === 'robots').map((p) => p.url),
    [start + 'prive/1', start + 'prive/2'],
  )
})

test('fails closed when robots rules are unavailable or outside the origin', async () => {
  for (const robots of [
    { status: 403 },
    { status: 429 },
    { status: 503 },
    { status: 302, headers: { location: '//autre.test/robots.txt' } },
    { status: 200, body: 'User-agent: *\nCrawl-delay: 80' },
  ]) {
    const { calls, transport } = site({ '/robots.txt': robots })
    const { pages, truncated, reasons } = await crawlWithTransport(start, transport)
    assert.deepEqual(calls, [start + 'robots.txt'])
    assert.equal(pages[0].error, 'robots-unavailable')
    assert.equal(pages[0].status, null)
    assert.equal(truncated, true)
    assert.ok(reasons?.includes('robots-unavailable'))
  }
  const offline = await crawlWithTransport(start, async () => {
    throw new Error('offline')
  })
  assert.equal(offline.pages[0].error, 'robots-unavailable')
})

test('honors noindex for non-HTML responses without parsing the body or applying unrelated bot rules', async () => {
  const { transport } = site({
    '/': { status: 200, headers: { 'X-Robots-Tag': 'OtherBot: noindex' }, body: '<a href="/doc"></a>' },
    '/doc': {
      status: 200,
      headers: { 'X-Robots-Tag': 'none', 'content-type': 'application/pdf' },
      body: '<title>Invalid</title><a href="/skip"></a>',
    },
  })
  const { pages } = await crawlWithTransport(start, transport)
  assert.deepEqual(
    pages.map((p) => [p.noindex, p.title]),
    [
      [false, ''],
      [true, ''],
    ],
  )
})

test('bounds queue, stops on rate limiting, reports oversized bodies and supports cancellation', async () => {
  const { transport } = site({
    '/': { status: 200, body: '<a href="/gros"></a><a href="/pause"></a><a href="/apres"></a>' },
    '/gros': { status: 200, body: 'a'.repeat(2 * 1024 * 1024 + 1) },
    '/pause': { status: 429 },
  })
  const limited = await crawlWithTransport(start, transport, { limit: 1 })
  assert.equal(limited.truncated, true)
  assert.equal(limited.pages.length, 1)
  assert.equal(limited.limit, 1)
  assert.deepEqual(limited.reasons, ['limit'])
  assert.equal(limited.pages[0].links.length, 3)
  assert.ok(!limited.pages[0].linksTruncated)
  const stopped = await crawlWithTransport(start, transport)
  assert.deepEqual(
    stopped.pages.map((p) => p.status),
    [200, null, 429],
  )
  assert.equal(stopped.pages[1].error, 'size')
  assert.equal(stopped.truncated, true)
  assert.deepEqual(stopped.reasons, ['size', 'rate-limit'])
  const controller = new AbortController()
  await assert.rejects(
    crawlWithTransport(start, transport, {
      signal: controller.signal,
      onPage: () => controller.abort(),
    }),
    { name: 'AbortError' },
  )
})

test('rejects invalid limits, credentials and non-public destinations before transport', async () => {
  const { calls, transport } = site({})
  for (const seed of [
    'not a URL',
    'file:///etc/hosts',
    'https://user:test@exemple.test',
    'http://localhost',
    'https://dev.local',
    'http://2130706433',
    'http://0x7f000001',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[fe80::1]',
    'http://[fc00::1]',
    'http://0.0.0.0',
    'http://10.2.3.4',
    'http://192.168.10.1',
    'http://169.254.169.254',
  ])
    await assert.rejects(crawlWithTransport(seed, transport))
  for (const limit of [0, 1.5, 10_001, NaN])
    await assert.rejects(crawlWithTransport(start, transport, { limit }))
  assert.equal(calls.length, 0)
})

test('DNS validation rejects an entire response mixing public and private records', () => {
  const asRecord = (address: string) => ({ address, family: isIP(address) })
  const valid = ['1.1.1.1', '2606:4700:4700::1111'].map(asRecord)
  assert.deepEqual(reachable(valid, 'public'), valid)
  assert.deepEqual(reachable([], 'public'), [])
  for (const ip of [
    '127.0.0.1',
    '172.16.0.2',
    '100.64.0.4',
    '192.0.2.1',
    '2001:db8::1',
    '64:ff9b::1',
  ]) {
    assert.deepEqual(reachable([...valid, asRecord(ip)], 'public'), [], ip)
  }
})

test('limits total stored edges across a dense website', async () => {
  const body = Array.from({ length: 1000 }, (_, i) => '<a href="/page-' + i + '"></a>').join('')
  const result = await crawlWithTransport(
    start,
    async (url) => (url.endsWith('/robots.txt') ? { status: 404 } : { status: 200, body }),
    { limit: 12 },
  )
  assert.equal(result.pages.length, 12)
  assert.equal(
    result.pages.reduce((n, p) => n + p.links.length, 0),
    10000,
  )
  assert.equal(result.truncated, true)
  assert.deepEqual(result.reasons, ['limit', 'link-budget'])
  assert.deepEqual(
    result.pages.filter((p) => p.linksTruncated).map((p) => p.url),
    [start + 'page-9', start + 'page-10'],
  )
})

test('marks 429 and 503 partial even when no further URL is queued', async () => {
  for (const [status, reason] of [
    [429, 'rate-limit'],
    [503, 'unavailable'],
  ] as const) {
    const { transport } = site({ '/': { status } })
    const result = await crawlWithTransport(start, transport)
    assert.equal(result.truncated, true)
    assert.deepEqual(result.reasons, [reason])
    assert.equal(result.pages[0].status, status)
  }
})

test('distinguishes heading limits from incomplete links and from a TLS error', async () => {
  const links = Array.from({ length: 1002 }, (_, i) => '<a href="/page-' + i + '"></a>').join('')
  const result = await crawlWithTransport(
    start,
    async (url) => {
      if (url === start + 'robots.txt') return { status: 404 }
      if (url === start)
        return { status: 200, body: '<h1>Titre</h1>'.repeat(51) + '<a href="/suite"></a>' }
      if (url === start + 'suite') return { status: 200, body: links }
      throw Object.assign(new Error('certificate'), { code: 'CERT_HAS_EXPIRED' })
    },
    { limit: 4 },
  )
  assert.deepEqual(result.reasons, ['headings', 'links', 'limit', 'tls'])
  assert.equal(result.pages[0].h1.length, 50)
  assert.ok(!result.pages[0].linksTruncated)
  assert.equal(result.pages[1].links.length, 1000)
  assert.equal(result.pages[1].linksTruncated, true)
  assert.equal(result.pages[2].error, 'tls')
})

test('reports TLS failure without visiting the site when robots cannot be verified', async () => {
  const calls: string[] = []
  await assert.rejects(
    crawlWithTransport(start, async (url) => {
      calls.push(url)
      throw Object.assign(new Error('private error'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })
    }),
    /Certificat HTTPS non vérifiable/,
  )
  assert.deepEqual(calls, [origin + '/robots.txt'])
})

test('fingerprints normalized body text without script, style, head, template or persistent raw text', async () => {
  const { transport } = site({
    '/': { status: 200, body: '<title>Premier</title><p>Le café   du matin</p><a href="/bis"></a>' },
    '/bis': {
      status: 200,
      body: '<title>Autre</title><style>body{}</style><h1>Le cafe\u0301</h1><template>annonce</template>du matin<script>code()</script><a href="/vide"></a>',
    },
    '/vide': { status: 200, body: '<title>Sans corps</title>' },
  })
  const { pages } = await crawlWithTransport(start, transport)
  assert.equal(pages[0].wordCount, 4)
  assert.equal(pages[0].contentHash, pages[1].contentHash)
  assert.equal(pages[2].wordCount, 0)
  assert.equal(pages[2].contentHash, undefined)
  assert.ok(!JSON.stringify(pages).includes('du matin'))
})

test('applies rendering only to HTML 200 and verifies both origin and robots for script requests', async () => {
  const { transport, calls } = site({
    '/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /interdit.js' },
    '/': { status: 200, body: '<title>Avant</title>' },
    '/app.js': {
      status: 200,
      headers: { 'content-type': 'application/javascript' },
      body: 'const title = "Après"',
    },
    '/style.css': { status: 200, headers: { 'content-type': 'text/css' } },
    '/echec': { status: 500 },
  })
  const rendered: string[] = []
  const result = await crawlWithTransport(start, transport, {
    render: async (url, html, signal, read) => {
      rendered.push(url)
      assert.equal(html, '<title>Avant</title>')
      assert.ok(!signal.aborted)
      await assert.rejects(read('https://autre.test/script.js'))
      await assert.rejects(read(start + 'interdit.js'))
      await assert.rejects(read('https://secret@exemple.test/'))
      const response = await read(start + 'app.js')
      assert.match(response.body, /Après/)
      return '<title>Après</title><a href="/style.css"></a><a href="/echec"></a>'
    },
  })
  assert.equal(result.javascript, true)
  assert.equal(result.truncated, false)
  assert.deepEqual(rendered, [start])
  assert.equal(result.pages[0].title, 'Après')
  assert.deepEqual(
    calls,
    ['robots.txt', '', 'app.js', 'style.css', 'echec'].map((path) => start + path),
  )
})

test('a rendered page tells the site what it expects and nothing else', async () => {
  const sent: unknown[] = []
  await crawlWithTransport(
    start,
    async (url, _signal, kind, headers) => {
      if (kind === 'script') sent.push(headers)
      return url.endsWith('robots.txt') ? { status: 404 } : { status: 200, body: '<p>Fragment</p>' }
    },
    {
      render: async (_url, _html, _signal, read) => {
        await read(start + 'liste', {
          Accept: 'text/html',
          'HX-Request': 'true',
          'hx-target': 'liste',
          Authorization: 'Bearer a',
          Cookie: 'a=b',
          Host: 'autre.test',
          Range: 'bytes=0-1',
          'Turbo-Frame': 'a\r\nHost: autre.test',
          'X-PJAX': 'é',
          'X-Requested-With': 'a'.repeat(201),
        })
        return (await read(start + 'pied')).body
      },
    },
  )
  assert.deepEqual(sent, [{ Accept: 'text/html', 'HX-Request': 'true', 'hx-target': 'liste' }, {}])
})

test('serializes simultaneous script requests and signals a render failure at the resource limit', async () => {
  let inflight = 0
  let peak = 0
  const calls: string[] = []
  const result = await crawlWithTransport(
    start,
    async (url) => {
      if (url.endsWith('robots.txt')) return { status: 404 }
      if (url === start) return { status: 200 }
      calls.push(url)
      peak = Math.max(peak, ++inflight)
      await new Promise((resolve) => setImmediate(resolve))
      inflight--
      return { status: 200, body: 'let a = 1' }
    },
    {
      render: async (_url, _html, _signal, read) => {
        await Promise.all(Array.from({ length: 12 }, (_, i) => read(start + i + '.js')))
        await read(start + 'overflow.js')
        return '<p>unreachable</p>'
      },
    },
  )
  assert.equal(calls.length, 12)
  assert.equal(peak, 1)
  assert.deepEqual(result.reasons, ['render'])
  assert.equal(result.pages[0].error, 'render')
  assert.equal(result.pages[0].status, 200)
  assert.equal(result.truncated, true)
})

test('cancellation interrupts a renderer that never resolves', async () => {
  const stop = new AbortController()
  const { transport } = site({ '/': { status: 200 } })
  await assert.rejects(
    crawlWithTransport(start, transport, {
      signal: stop.signal,
      render: async () => {
        setImmediate(() => stop.abort())
        return new Promise<string>(() => {})
      },
    }),
    { name: 'AbortError' },
  )
})

test('discovers the first declared sitemap of the same origin only when asked', async () => {
  const xml = (path: string) => ({
    status: 200,
    body: `<urlset><url><loc>${origin}${path}</loc></url></urlset>`,
  })
  const { calls, transport } = site({
    '/robots.txt': {
      status: 200,
      body: [
        'User-agent: *',
        'Disallow: /prive',
        'Sitemap: https://autre.test/plan.xml',
        `Sitemap: ${origin}/prive/plan.xml`,
        `Sitemap: ${origin}/plan.xml`,
        `Sitemap: ${origin}/second.xml`,
      ].join('\n'),
    },
    '/': { status: 200, body: 'Accueil' },
    '/page': { status: 200, body: 'Page' },
    '/plan.xml': xml('/page'),
  })
  const plain = await crawlWithTransport(start, transport)
  assert.equal(plain.sitemap, undefined)
  calls.length = 0
  const result = await crawlWithTransport(start, transport, { discoverSitemap: true })
  assert.equal(result.sitemap?.url, origin + '/plan.xml')
  assert.deepEqual(
    calls.map((url) => url.slice(origin.length)),
    ['/robots.txt', '/', '/plan.xml', '/page'],
  )
  await assert.rejects(
    crawlWithTransport(start, transport, { discoverSitemap: true, checkpoint: ':memory:' }),
    /sitemap/,
  )
})

test('un arrêt pendant la lecture du sitemap ne demande plus aucun fichier XML', async () => {
  const xml = (root: string, entry: string, paths: string[]) => ({
    status: 200,
    headers: { 'content-type': 'application/xml' },
    body: `<${root}>${paths.map((path) => `<${entry}><loc>${start}${path}</loc></${entry}>`).join('')}</${root}>`,
  })
  const files = Array.from({ length: 20 }, (_, i) => `plan-${i}.xml`)
  const stop = new AbortController()
  const calls: string[] = []
  const data = await crawlWithTransport(
    start,
    async (url) => {
      const path = url.slice(start.length)
      calls.push(path)
      if (path === 'index.xml') return xml('sitemapindex', 'sitemap', files)
      if (path === files[1]) stop.abort()
      if (files.includes(path)) return xml('urlset', 'url', ['page-' + files.indexOf(path)])
      return { status: path ? 404 : 200, body: '' }
    },
    { sitemap: start + 'index.xml', finish: stop.signal },
  )
  assert.deepEqual(calls, ['robots.txt', '', 'index.xml', files[0], files[1]])
  assert.deepEqual(data.reasons, ['stopped'])
  assert.deepEqual(data.sitemap?.urls, [start + 'page-0', start + 'page-1'])
  assert.deepEqual([data.sitemap?.skipped, data.sitemap?.errors], [18, []])
  // Les fichiers non lus viennent de l’arrêt, pas d’un défaut du site.
  const { state } = technicalAudit(data)
  assert.equal(state('sitemap_skipped', start), 'unknown')
  assert.equal(state('sitemap_unreadable', start), 'clear')
  assert.equal(state('sitemap_missing', start), 'unknown')
})

test('finish keeps the pages already read and reports a partial crawl', async () => {
  const { transport } = site({
    '/': { status: 200, body: '<a href="/a">A</a><a href="/b">B</a>' },
    '/a': { status: 200, body: 'A' },
    '/b': { status: 200, body: 'B' },
  })
  const stop = new AbortController()
  const partial = await crawlWithTransport(start, transport, {
    finish: stop.signal,
    onPage: ({ url }) => url.endsWith('/a') && stop.abort(),
  })
  assert.deepEqual(
    partial.pages.map((p) => p.url),
    [start, origin + '/a'],
  )
  assert.equal(partial.truncated, true)
  assert.deepEqual(partial.reasons, ['stopped'])
  // La page de départ est lue même si l’arrêt précède la première réponse.
  const first = await crawlWithTransport(start, transport, { finish: AbortSignal.abort() })
  assert.equal(first.pages.length, 1)
  // Un arrêt demandé après la dernière page ne rend pas la visite partielle.
  const late = new AbortController()
  const complete = await crawlWithTransport(start, transport, {
    finish: late.signal,
    onPage: ({ url }) => url.endsWith('/b') && late.abort(),
  })
  assert.equal(complete.pages.length, 3)
  assert.deepEqual(complete.reasons, [])
})

test('sitemap discovery runs after natural navigation and respects budgets and robots', async () => {
  const sitemap = start + 'plan.xml'
  const { transport, calls } = site({
    '/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /prive' },
    '/': { status: 200, body: '<a href="/page"></a>' },
    '/page': { status: 200 },
    '/plan.xml': {
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body:
        '<urlset>' +
        ['page', 'autre', 'prive', 'suite']
          .map((path) => '<url><loc>' + start + path + '</loc></url>')
          .join('') +
        '</urlset>',
    },
    '/autre': { status: 200 },
  })
  const result = await crawlWithTransport(start, transport, { sitemap, limit: 4 })
  assert.deepEqual(
    calls,
    ['robots.txt', '', 'page', 'plan.xml', 'autre'].map((p) => start + p),
  )
  assert.equal(result.pages[2].depth, 0)
  assert.equal(result.pages[3].error, 'robots')
  assert.deepEqual(result.reasons, ['limit'])
  assert.deepEqual(result.sitemap, {
    url: sitemap,
    files: 1,
    skipped: 0,
    errors: [],
    urls: ['page', 'autre', 'prive', 'suite'].map((p) => start + p),
  })
  await assert.rejects(
    crawlWithTransport(start, transport, { sitemap: 'https://autre.test/plan.xml' }),
    /origine/,
  )
  assert.equal(calls.length, 5)
})
