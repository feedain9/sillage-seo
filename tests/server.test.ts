import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { locate, networkOfName, reachable, servedUrl } from '../src/address.ts'
import { pending } from '../src/checkpoint.ts'
import { compare } from '../src/compare.ts'
import { failure } from '../src/coverage.ts'
import { crawl, crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import { geoAudit } from '../src/geo.ts'
import { createQuery } from '../src/query-engine.ts'
import { defaultReportOptions, reportHtml, reportModel } from '../src/report.ts'
import { queryAnswer } from '../src/query.ts'
import { continues, open, target } from '../src/server.ts'
import { technicalAudit } from '../src/technical-audit.ts'
import { accessNotes, sealed, servedBy, serverNotes } from '../src/technical-server.ts'
import { transport } from '../src/transport.ts'
import type { AuditCode } from '../src/technical-rules.ts'
import type { Crawl, Network, Server } from '../src/types.ts'
import { mapping, typedUrl, written } from '../src/urls.ts'

const site = 'https://exemple.test'
const local: Server = { origin: 'http://localhost:3000', network: 'local' }
const record = (address: string) => ({ address, family: address.includes(':') ? 6 : 4 })
const servers: (() => void)[] = []
after(() => servers.forEach((close) => close()))

/** Vrai serveur HTTP. Les requêtes reçues prouvent que rien ne part vers le site public. */
async function serve(handler: RequestListener, host?: string) {
  const requests: { host?: string; path?: string }[] = []
  const server = createServer((req, res) => {
    requests.push({ host: req.headers.host, path: req.url })
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  servers.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return { origin: `http://localhost:${port}`, port, requests }
}
function html(res: Parameters<RequestListener>[1], body: string, head = '') {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(`<!doctype html><html lang="fr"><head>${head}</head><body>${body}</body></html>`)
}
async function visit(url: string, address?: string, options: CrawlOptions = {}) {
  const start = await target(url, address)
  return crawl(start.seed, { ...start, ...options })
}
const states = (data: Crawl, url: string, ...codes: AuditCode[]) => {
  const { state } = technicalAudit(data)
  return Object.fromEntries(codes.map((code) => [code, state(code, url)]))
}

test('classe chaque adresse et refuse celles qui ne sont jamais explorées', async () => {
  const names: Record<string, string[]> = {
    'boutique.test': ['127.0.0.1'],
    'staging.exemple.com': ['10.0.0.5'],
    'tailscale.exemple.com': ['100.100.1.2', 'fd7a:115c:a1e0::1'],
    // Bonjour ajoute une adresse de lien, inutilisable sans nom d’interface.
    'mac.local': ['fe80::1', '192.168.1.26'],
    'exemple.com': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
    'melange.exemple.com': ['93.184.215.14', '127.0.0.1'],
    'metadata.google.internal': ['169.254.169.254'],
  }
  const resolve = async (host: string) => {
    if (!names[host]) throw new Error('ENOTFOUND')
    return names[host].map(record)
  }
  const find = (url: string) => locate(url, resolve)
  for (const [url, origin, network] of [
    ['http://localhost:3000/fr?a=1', 'http://localhost:3000', 'local'],
    ['http://boutique.localhost:8080', 'http://boutique.localhost:8080', 'local'],
    ['https://127.0.0.1:8443', 'https://127.0.0.1:8443', 'local'],
    ['http://[::1]:5173/', 'http://[::1]:5173', 'local'],
    ['http://0.0.0.0:4321', 'http://localhost:4321', 'local'],
    ['http://boutique.test', 'http://boutique.test', 'local'],
    ['https://staging.exemple.com', 'https://staging.exemple.com', 'private'],
    ['http://192.168.1.20:8080', 'http://192.168.1.20:8080', 'private'],
    ['http://tailscale.exemple.com', 'http://tailscale.exemple.com', 'private'],
    ['http://mac.local:3000', 'http://mac.local:3000', 'private'],
    ['https://exemple.com/a', 'https://exemple.com', 'public'],
  ] as const)
    assert.deepEqual(await find(url), { origin, network }, url)
  for (const url of [
    'http://169.254.169.254/',
    'http://metadata.google.internal/',
    'http://melange.exemple.com/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://224.0.0.1/',
    'http://192.0.2.1/',
    'http://inconnu.exemple.com/',
    'http://nom:mdp@localhost:3000/',
    'ftp://localhost/',
    'localhost:3000',
  ])
    await assert.rejects(find(url), Error, url)
})

test('verrouille la connexion sur le réseau trouvé, même si le DNS change de réponse', () => {
  const answers = ['1.1.1.1', '127.0.0.1', '10.0.0.5', '169.254.169.254'].map(record)
  const kept = (network: Network) => reachable(answers, network).map((r) => r.address)
  assert.deepEqual(kept('public'), [])
  assert.deepEqual(kept('local'), ['127.0.0.1'])
  assert.deepEqual(kept('private'), ['10.0.0.5'])
  assert.equal(networkOfName(answers), null)
  assert.equal(networkOfName(answers.slice(1)), 'local')
  assert.equal(networkOfName([]), null)
  // Une adresse IP ne passe pas par le DNS. Elle doit correspondre au réseau annoncé.
  for (const [origin, network] of [
    ['http://10.0.0.5', 'local'],
    ['http://127.0.0.1:3000', 'private'],
    ['http://localhost:3000', 'public'],
    ['http://169.254.169.254', 'private'],
    ['http://localhost:3000/', 'local'],
    ['http://localhost:3000', 'autre'],
  ] as [string, Network][])
    assert.throws(() => servedUrl(site + '/', { origin, network }), /serveur invalide/, origin)
  assert.throws(() => servedUrl('http://localhost:4000/', local), /publiques/)
  assert.equal(servedUrl('http://localhost:3000/a#b', local).href, 'http://localhost:3000/a')
})

test('complète une adresse saisie sans http ni https', () => {
  for (const [raw, url] of [
    ['localhost:3000', 'http://localhost:3000'],
    [' 127.0.0.1:8080/a?b=1 ', 'http://127.0.0.1:8080/a?b=1'],
    ['[::1]:3000', 'http://[::1]:3000'],
    ['mac.local:4321', 'http://mac.local:4321'],
    ['boutique.test', 'http://boutique.test'],
    ['exemple.com/a', 'https://exemple.com/a'],
    ['exemple.com:8443', 'https://exemple.com:8443'],
    ['localhost.exemple.com', 'https://localhost.exemple.com'],
    ['HTTP://exemple.com', 'HTTP://exemple.com'],
    ['mailto:a@exemple.com', 'mailto:a@exemple.com'],
    ['/tarifs', '/tarifs'],
    ['éléphant.exemple.com', 'https://éléphant.exemple.com'],
    ['file:///etc/passwd', 'file:///etc/passwd'],
    ['  ', ''],
  ])
    assert.equal(typedUrl(raw), url)
})

test('ramène au site les adresses du serveur, quelle que soit leur écriture', () => {
  const { address, home } = mapping(site, local)
  assert.equal(address(site + '/a?b=1'), 'http://localhost:3000/a?b=1')
  for (const [from, to] of [
    ['http://localhost:3000/a?b=1#c', site + '/a?b=1#c'],
    ['https://localhost:3000/a', site + '/a'],
    ['http://127.0.0.1:3000/a', site + '/a'],
    ['http://[::1]:3000/a', site + '/a'],
    ['http://0.0.0.0:3000/a', site + '/a'],
    ['http://localhost:4000/a', 'http://localhost:4000/a'],
    ['http://boutique.localhost:3000/a', 'http://boutique.localhost:3000/a'],
    ['http://nom:mdp@localhost:3000/a', 'http://nom:mdp@localhost:3000/a'],
    [site + '/a', site + '/a'],
  ])
    assert.equal(home(new URL(from)).href, to)
  const preview = mapping(site, { origin: 'https://preprod.exemple.test', network: 'public' })
  assert.equal(preview.home(new URL('http://preprod.exemple.test/a')).href, site + '/a')
  for (const raw of ['http://a', ' HTTPS://a', '//a', '\\\\a']) assert.ok(written(raw), raw)
  for (const raw of ['/a', 'a', '?a', 'http:a', 'mailto:a']) assert.ok(!written(raw), raw)
})

const page = (base: string) => `
  <a href="/guide">Guide du thé</a><a href="${base}/ancien">Ancien guide</a>
  <a href="http://localhost:4999/admin">Administration</a>
  <img src="${base}/photo.png" alt="Feuilles de thé" width="2" height="2">
  <form action="${base}/envoi"></form>`
const head = (base: string, path: string) => `<title>Boutique de thé en feuilles</title>
  <link rel="canonical" href="${base}${path}"><meta property="og:url" content="${base}${path}">
  <link rel="alternate" hreflang="fr" href="${base || site}${path}">`

for (const [written, base] of [
  ['du serveur', undefined],
  ['du site', site],
  ['sans domaine', ''],
] as const)
  test(`explore un serveur local dont les pages écrivent leurs adresses ${written}`, async () => {
    const { origin, requests } = await serve((req, res) => {
      const own = base ?? `http://${req.headers.host}`
      const full = own || `http://${req.headers.host}`
      switch (req.url) {
        case '/robots.txt':
          return res.end(`User-agent: *\nCrawl-delay: 20\nDisallow: /admin\nSitemap: ${full}/plan.xml`)
        case '/plan.xml':
          return res.end(
            `<urlset><url><loc>${full}/</loc></url><url><loc>${full}/seule</loc></url></urlset>`,
          )
        case '/ancien':
          res.writeHead(301, { location: own + '/guide' })
          return res.end()
        case '/photo.png':
          res.writeHead(200, { 'content-type': 'image/png', 'content-length': '3' })
          return res.end('png')
        default:
          html(res, page(own), head(own, req.url!))
      }
    })
    const started = performance.now()
    const data = await visit(site + '/', origin, { resources: true, discoverSitemap: true })
    assert.ok(performance.now() - started < 5000, 'aucun délai de politesse sur cet ordinateur')
    assert.deepEqual(data.server, { origin, network: 'local' })
    assert.equal(data.seed, site + '/')
    assert.deepEqual(
      data.pages.map((p) => [p.url, p.status, p.redirect]),
      [
        [site + '/', 200, ''],
        [site + '/guide', 200, ''],
        [site + '/ancien', 301, site + '/guide'],
        [site + '/seule', 200, ''],
      ],
    )
    const [first] = data.pages
    assert.equal(first.canonical, site + '/')
    assert.equal(first.technical?.ogUrl, 'same')
    assert.deepEqual(first.technical?.hreflang, [{ lang: 'fr', url: site + '/' }])
    assert.deepEqual(
      first.resources?.checked.map((file) => [file.url, file.status]),
      [[site + '/photo.png', 200]],
    )
    assert.equal(first.resources?.external, 0)
    assert.equal(first.serverUrls, base === undefined ? true : undefined)
    // Le lien vers un autre service local compte, comme les adresses du serveur écrites en entier.
    assert.equal(first.technical?.localUrls, base === undefined ? 4 : 1)
    assert.equal(first.technical?.insecureResources, 0)
    assert.equal(first.technical?.insecureForms, 0)
    assert.deepEqual(data.sitemap?.urls, [site + '/', site + '/seule'])
    assert.equal(data.sitemap?.skipped, 0)
    assert.ok(requests.every(({ host }) => 'http://' + host === origin))
    const doubt = base === undefined ? 'unknown' : 'clear'
    assert.deepEqual(
      states(data, site + '/', 'canonical_external', 'og_url_mismatch', 'hreflang_self_missing'),
      { canonical_external: doubt, og_url_mismatch: doubt, hreflang_self_missing: doubt },
    )
    assert.deepEqual(
      states(data, site + '/', 'local_url', 'csp_missing', 'slow_response', 'redirected_link'),
      {
        local_url: 'unknown',
        csp_missing: 'unknown',
        slow_response: 'unknown',
        redirected_link: 'affected',
      },
    )
  })

test('nomme le site d’après la canonique de la page de départ, sans la croire sur parole', async () => {
  const canonical = (value: string) => `<title>Thé</title><link rel="canonical" href="${value}">`
  let announced = 'https://www.exemple.test/fr'
  const { origin } = await serve((req, res) => {
    if (req.url === '/robots.txt') return res.writeHead(500).end()
    if (req.url === '/') return res.writeHead(302, { location: '/fr/' }).end()
    html(res, '<a href="/fr/a">Suite</a>', canonical(announced))
  })
  const data = await visit(origin)
  assert.deepEqual(data.server, { origin, network: 'local', declared: true })
  assert.deepEqual(
    data.pages.map((p) => p.url),
    ['/', '/fr/', '/fr/a'].map((path) => 'https://www.exemple.test' + path),
  )
  assert.deepEqual(states(data, 'https://www.exemple.test/fr/', 'canonical_external'), {
    canonical_external: 'unknown',
  })
  // Un robots.txt illisible n’empêche rien ici. Ce qu’il dit aux moteurs reste inconnu.
  assert.equal(data.pages[0].site, undefined)
  assert.deepEqual(states(data, data.seed, 'robots_missing', 'search_engine_blocked'), {
    robots_missing: 'unknown',
    search_engine_blocked: 'unknown',
  })
  for (const value of [
    'https://www.exemple.test/autre',
    'http://192.168.1.4/fr/',
    'http://boutique.local/fr/',
    '/fr/',
    '',
  ]) {
    announced = value
    const { seed, server } = await target(origin + '/fr/?a=1')
    assert.deepEqual([seed, server], [origin + '/fr/?a=1', { origin, network: 'local' }], value)
  }
})

test('explique pourquoi un serveur ne peut pas être exploré', async () => {
  const { origin, port } = await serve((req, res) => {
    if (req.url === '/prive') return res.writeHead(401).end()
    if (req.url === '/boucle') return res.writeHead(302, { location: '/boucle' }).end()
    if (req.url === '/lourde') return html(res, 'mot '.repeat(600_000))
    const location = req.url === '/https' ? `https://localhost:${port}/` : site + '/'
    res.writeHead(301, { location }).end()
  })
  await assert.rejects(target(origin), /redirige vers https:\/\/exemple\.test\./)
  await assert.rejects(target(site + '/https', origin), new RegExp(`vers https://localhost:${port}\\.`))
  await assert.rejects(target(site + '/prive', origin), /demande un mot de passe \(HTTP 401\)/)
  assert.equal((await target(site + '/boucle', origin)).seed, site + '/boucle')
  const heavy = await visit(origin + '/lourde')
  assert.deepEqual([heavy.pages.length, heavy.pages[0].error], [1, 'size'])
  await assert.rejects(target(site, origin + '/fr'), /sans chemin/)
  await assert.rejects(target('http://localhost:4000', origin), /publiques/)
  await assert.rejects(target('http://169.254.169.254/'), /ne peut pas être explorée/)
  await assert.rejects(crawl('http://localhost:3000'), /publiques/)
  // Un site public suit son parcours habituel, sans lecture préalable.
  assert.deepEqual(await target('https://93.184.215.14/a'), { seed: 'https://93.184.215.14/a' })
  const preview: Server = { origin: 'https://93.184.215.14', network: 'public' }
  assert.deepEqual(await open(preview, site), { seed: site + '/', server: preview })
  await assert.rejects(open(preview, 'http://93.184.215.14/'), /même adresse/)
})

type Reply = Awaited<ReturnType<Transport>>
function simulate(
  server: Server,
  routes: Record<string, Reply>,
  { seed = site + '/', ...options }: CrawlOptions & { seed?: string } = {},
) {
  const calls: string[] = []
  const transport: Transport = async (url) => {
    calls.push(url)
    const reply = routes[url.slice(server.origin.length)]
    return typeof reply?.body === 'string' ? reply : (reply ?? { status: 404 })
  }
  return { calls, done: crawlWithTransport(seed, transport, { server, ...options }) }
}
const document = (body: string, headers: Record<string, string> = {}, head = '') => ({
  status: 200,
  body: `<!doctype html><title>Page de test assez longue</title>${head}${body}`,
  headers,
})

test('les deux moteurs relèvent les mêmes adresses dans une page de serveur', async () => {
  const { served } = JSON.parse(
    readFileSync(new URL('./fixtures/technical.json', import.meta.url), 'utf8'),
  )
  assert.equal(served.length, 7)
  for (const { name, html, server = local, url = site + '/', sources, ...expected } of served) {
    const { pages } = await crawlWithTransport(
      url,
      async (url) => (url.endsWith('/robots.txt') ? { status: 404 } : { status: 200, body: html }),
      { server, limit: 1 },
    )
    const [page] = pages
    assert.equal(page.geo?.document?.sources, sources, name)
    for (const [found, values] of [
      [page, expected.page],
      [page.technical, expected.technical],
    ])
      for (const [key, value] of Object.entries(values))
        assert.deepEqual(found[key as keyof typeof found] ?? null, value, `${name} · ${key}`)
  }
})

test('laisse un serveur de développement livrer ses modules un par un pendant le rendu', async () => {
  const files = Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [`/src/${i}.js`, { status: 200, body: 'export {}' }]),
  )
  // react-dom en développement, avec sa carte source.
  const library = { status: 200, body: '/'.repeat(3 * 1024 * 1024) }
  const routes = { '/': document(''), '/react-dom.js': library, ...files }
  const visit = async (server: Server) => {
    const { calls, done } = simulate(server, routes, {
      render: async (url, _html, _signal, read, budget) => {
        assert.equal(url, server.origin + '/')
        for (const path of Object.keys(files)) await read(server.origin + path)
        await read(server.origin + '/react-dom.js')
        return `<h1>${budget.requests} fichiers au plus</h1>`
      },
    })
    const { pages, reasons } = await done
    return { h1: pages[0].h1[0], reasons, files: calls.length - 2 }
  }
  for (const [origin, network] of [
    [local.origin, 'local'],
    ['http://10.0.0.5', 'private'],
  ] as const)
    assert.deepEqual(await visit({ origin, network }), {
      h1: '2000 fichiers au plus',
      reasons: [],
      files: 41,
    })
  const preview = await visit({ origin: 'https://preprod.exemple.test', network: 'public' })
  assert.deepEqual(preview, { h1: undefined, reasons: ['render'], files: 12 })
})

test('envoie le mot de passe au seul serveur visité, sans jamais l’écrire', async () => {
  const seen: (string | undefined)[] = []
  const login = 'été:mot de:passe'
  const expected = 'Basic ' + Buffer.from(login).toString('base64')
  const { origin } = await serve((req, res) => {
    seen.push(req.headers.authorization)
    if (req.url === '/robots.txt') return res.writeHead(404).end()
    if (req.headers.authorization !== expected)
      return res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="essai"' }).end()
    if (req.url === '/style.css') return res.writeHead(200, { 'content-type': 'text/css' }).end('a{}')
    if (req.url === '/p') return res.writeHead(302, { location: 'http://127.0.0.1:1/ailleurs' }).end()
    html(
      res,
      '<a href="/p">P</a><a href="https://autre.example/">Autre</a>',
      '<link rel=stylesheet href="/style.css">',
    )
  })
  const locked = new RegExp(`${origin} demande un mot de passe \\(HTTP 401\\)`)
  await assert.rejects(target(origin), locked)
  await assert.rejects(target(origin, undefined, undefined, 'a:b'), /refuse cet identifiant/)
  const start = await target(origin, undefined, undefined, login)
  await assert.rejects(crawl(start.seed, start), locked)
  await assert.rejects(crawl(start.seed, { ...start, login: 'a:b' }), /refuse cet identifiant/)
  seen.length = 0
  const dir = mkdtempSync(join(tmpdir(), 'sillage-login-'))
  try {
    const checkpoint = join(dir, 'reprise.sqlite')
    const options = { ...start, login, checkpoint, resources: true }
    const stop = new AbortController()
    await assert.rejects(
      crawl(start.seed, { ...options, signal: stop.signal, onPage: () => stop.abort() }),
    )
    assert.equal(pending(checkpoint)?.login, true)
    // Reprendre sans mot de passe reviendrait à explorer un autre site.
    await assert.rejects(crawl(start.seed, { ...options, login: undefined }), /doivent correspondre/)
    const audit = await crawl(start.seed, options)
    assert.deepEqual(
      audit.pages.map((page) => page.status),
      [200, 302],
    )
    assert.ok(seen.length >= 5 && seen.every((value) => value === expected))
    for (const text of [JSON.stringify(audit), readFileSync(checkpoint, 'latin1')])
      for (const secret of ['mot de:passe', 'passe', expected.slice(6)])
        assert.ok(!text.includes(secret), secret)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('refuse d’envoyer un mot de passe en clair sur Internet', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-refus-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const send: Transport = async () => ({ status: 401 })
  const visit = (seed: string, options: CrawlOptions) => crawlWithTransport(seed, send, options)
  await assert.rejects(visit('http://exemple.com/', { login: 'a:b' }), /n’est pas en HTTPS/)
  await assert.rejects(visit('https://exemple.com/', { login: 'a:b' }), /refuse cet identifiant/)
  await assert.rejects(
    visit('https://exemple.com/', {}),
    /https:\/\/exemple\.com demande un mot de passe/,
  )
  const preview: Server = { origin: 'http://preprod.exemple.com', network: 'public' }
  await assert.rejects(open(preview, site, undefined, 'a:b'), /n’est pas en HTTPS/)
  for (const login of ['a', ':b', 'a:', 'a:b\r\nX: y', 'a'.repeat(1000) + ':b'])
    await assert.rejects(visit('https://exemple.com/', { login }), /un identifiant et un mot de passe/)
  // robots.txt ouvert, page de départ fermée. Aucun audit d’une seule page 401.
  const start: Transport = async (url) => ({ status: url.endsWith('/robots.txt') ? 200 : 401 })
  await assert.rejects(crawlWithTransport('https://exemple.com/', start), /demande un mot de passe/)
  // Rien n’a été lu. Un crawl en pause empêcherait de recommencer avec le bon mot de passe.
  const checkpoint = join(dir, 'pause.sqlite')
  for (const refuse of [send, start])
    for (const login of [undefined, 'a:b']) {
      await assert.rejects(
        crawlWithTransport('https://exemple.com/', refuse, { checkpoint, login }),
        /\(HTTP 401\)/,
      )
      assert.deepEqual(readdirSync(dir), [])
    }
  // Un autre mot de passe à la reprise laisse les pages déjà lues.
  const stop = new AbortController()
  const accept: Transport = async () => ({ status: 200, body: '<a href="/suite">Suite</a>' })
  const paused = { checkpoint, login: 'a:b', signal: stop.signal, onPage: () => stop.abort() }
  await assert.rejects(crawlWithTransport('https://exemple.com/', accept, paused), {
    name: 'AbortError',
  })
  await assert.rejects(
    crawlWithTransport('https://exemple.com/', send, { checkpoint, login: 'a:c' }),
    /refuse cet identifiant/,
  )
  assert.equal(pending(checkpoint)?.total, 1)
  // Une autre page fermée reste un constat ordinaire.
  const inner: Transport = async (url) =>
    url.endsWith('/compte') ? { status: 401 } : { status: 200, body: '<a href="/compte">Compte</a>' }
  const { pages } = await crawlWithTransport('https://exemple.com/', inner)
  assert.deepEqual(
    pages.map((page) => page.status),
    [200, 401],
  )
})

test('se présente comme un téléphone sans cacher son nom', async () => {
  const agents: (string | undefined)[] = []
  const { origin } = await serve((req, res) => {
    agents.push(req.headers['user-agent'])
    if (req.url === '/robots.txt') {
      res.setHeader('content-type', 'text/plain')
      return res.end('User-agent: SillageBot\nDisallow: /prive\n\nUser-agent: *\nAllow: /')
    }
    html(res, '<a href="/prive">Privé</a>')
  })
  const start = { seed: origin + '/', server: { origin, network: 'local' as const } }
  const desktop = await crawl(start.seed, start)
  const phone = await crawl(start.seed, { ...start, mobile: true })
  assert.deepEqual([desktop.mobile, phone.mobile], [undefined, true])
  assert.equal(new Set(agents.slice(0, 2)).size, 1)
  assert.match(agents[0]!, /^SillageBot\/0\.5$/)
  assert.equal(new Set(agents.slice(2)).size, 1)
  assert.match(
    agents[2]!,
    /^Mozilla\/5\.0 \(Linux; Android .*Mobile Safari.*\(compatible; SillageBot\/0\.5\)$/,
  )
  // Les règles écrites pour Sillage valent dans les deux cas.
  assert.deepEqual(
    [desktop, phone].map((audit) => audit.pages[1].error),
    ['robots', 'robots'],
  )
})

test('lit l’en-tête d’un lien externe sans télécharger sa page', async () => {
  let sent = 0
  const { origin } = await serve((req, res) => {
    if (req.url === '/ancien') return res.writeHead(301, { location: '/lourd' }).end()
    res.writeHead(200, { 'content-type': 'video/mp4' })
    const send = () => {
      if (res.destroyed) return
      sent += 65_536
      if (res.write(Buffer.alloc(65_536))) setImmediate(send)
      else res.once('drain', send)
    }
    send()
  })
  const { readLink } = transport({ trusted: () => true, reasons: new Set(), network: 'local' })
  const moved = await readLink(origin + '/ancien')
  assert.deepEqual([moved.status, moved.headers.location], [301, '/lourd'])
  assert.equal((await readLink(origin + '/lourd')).status, 200)
  assert.ok(sent < 8 * 1024 * 1024, String(sent))
  // Le même lien n’est jamais demandé sur ce Mac pendant une vraie visite.
  const online = transport({ trusted: () => true, reasons: new Set() })
  await assert.rejects(online.readLink(origin + '/lourd'), /hors du réseau/)
})

test('ignore un robots.txt qui ferme un serveur local et le respecte en ligne', async () => {
  const robots = { status: 200, body: 'User-agent: *\nDisallow: /' }
  const routes = { '/robots.txt': robots, '/': document('<a href="/a">Suite</a>'), '/a': document('') }
  for (const network of ['local', 'private'] as const) {
    const origin = network === 'local' ? local.origin : 'http://10.0.0.5'
    const data = await simulate({ origin, network }, routes).done
    assert.deepEqual(
      data.pages.map((p) => [p.url, p.status]),
      [
        [site + '/', 200],
        [site + '/a', 200],
      ],
    )
    assert.deepEqual(data.pages[0].site, { robots: 200, invalid: 0, sitemaps: 0, closed: true })
    assert.equal(data.pages[0].searchBlocked, undefined)
    assert.equal(data.pages[0].geo?.bots.GPTBot, null)
    assert.deepEqual(
      states(
        data,
        site + '/',
        'robots_blocked',
        'search_engine_blocked',
        'search_bot_blocked',
        'user_bot_blocked',
        'robots_missing',
      ),
      {
        robots_blocked: 'unknown',
        search_engine_blocked: 'unknown',
        search_bot_blocked: 'unknown',
        user_bot_blocked: 'unknown',
        robots_missing: 'unknown',
      },
    )
  }
  const preview: Server = { origin: 'https://preprod.exemple.test', network: 'public' }
  const refused = await simulate(preview, routes).done
  assert.deepEqual([refused.pages.length, refused.pages[0].error], [1, 'robots'])
  // Un groupe pour SillageBot suffit. Le refus fait aux autres robots ne vaut que pour ce serveur.
  const opened = 'User-agent: *\nDisallow: /\n\nUser-agent: SillageBot\nAllow: /'
  const data = await simulate(preview, { ...routes, '/robots.txt': { status: 200, body: opened } }).done
  assert.equal(data.pages.length, 2)
  assert.equal(states(data, site + '/', 'search_engine_blocked').search_engine_blocked, 'unknown')
  // Une règle partielle décrit le site. Elle reste appliquée et jugée.
  const partial = await simulate(local, {
    ...routes,
    '/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /a' },
  }).done
  assert.equal(partial.pages[1].error, 'robots')
  assert.equal(states(partial, site + '/a', 'robots_blocked').robots_blocked, 'affected')
})

test('lit la page de départ d’un serveur local, même si son robots.txt est en panne', async () => {
  const page = { '/': document('<a href="/a">Suite</a>'), '/a': document('') }
  const gzip = { 'content-encoding': 'gzip' }
  for (const robots of [
    { status: 503 },
    { status: 429 },
    { status: 200, body: 'User-agent: *\nDisallow: /', headers: gzip },
    { status: 200, body: '#'.repeat(3 * 1024 * 1024) },
  ]) {
    const data = await simulate(local, { ...page, '/robots.txt': robots }).done
    assert.deepEqual([data.pages.length, data.reasons, data.pages[0].site], [2, [], undefined])
  }
  const down = await simulate(local, { '/robots.txt': { status: 503 }, '/': { status: 503 } }).done
  assert.deepEqual([down.pages.map((p) => p.status), down.reasons], [[503], ['unavailable']])
  // Sur Internet, un robots.txt en panne arrête la visite avant la première page.
  const preview: Server = { origin: 'https://preprod.exemple.test', network: 'public' }
  const refused = await simulate(preview, { ...page, '/robots.txt': { status: 503 } }).done
  assert.deepEqual(
    refused.pages.map((p) => p.error),
    ['robots-unavailable'],
  )
})

test('attribue au serveur un noindex posé sur toutes ses pages', async () => {
  const noindex = { 'x-robots-tag': 'noindex' }
  const text = 'mot '.repeat(300)
  const routes = {
    '/': document(`<a href="/a">Suite</a>${text}`, noindex),
    '/a': document(text, noindex),
  }
  const data = await simulate(local, routes).done
  assert.ok(sealed(data))
  assert.deepEqual(states(data, site + '/a', 'noindex', 'duplicate_title', 'duplicate_content'), {
    noindex: 'unknown',
    duplicate_title: 'affected',
    duplicate_content: 'clear',
  })
  assert.match(serverNotes(data).join(' '), /Toutes les pages portent noindex/)
  const single = await simulate(local, { ...routes, '/': document(`<a href="/a">Suite</a>${text}`) })
    .done
  assert.ok(!sealed(single))
  assert.deepEqual(
    [states(single, site + '/a', 'noindex').noindex, states(single, site + '/', 'noindex').noindex],
    ['affected', 'clear'],
  )
  // Le site en ligne garde son jugement, même si toutes ses pages sont exclues.
  const { server: _, ...online } = data
  assert.equal(states(online, site + '/a', 'noindex').noindex, 'affected')
  assert.deepEqual(serverNotes(online), [])
  const rows = compare({ ...online, created: undefined }, data, 'noindex')
  assert.deepEqual([...new Set(rows.rows.map((row) => row.change))], ['unknown'])
  // Le rapport remis à un client nomme le serveur, sans ordonner de retirer noindex de chaque page.
  const options = { ...defaultReportOptions, sections: ['seo' as const] }
  const labels = (crawl: Crawl) => reportModel(crawl, options).rows.flatMap((row) => row.labels)
  assert.ok(labels(online).includes('Noindex') && !labels(data).includes('Noindex'))
  assert.match(reportHtml(data, options), /Pages lues sur le serveur local localhost:3000\./)
  assert.doesNotMatch(reportHtml(online, options), /Pages lues sur/)
})

test('attribue au serveur un nofollow posé avec le noindex sur toutes ses pages', async () => {
  const closed = { 'x-robots-tag': 'noindex, nofollow' }
  const codes = ['page_nofollow', 'nofollow_only_incoming', 'nofollow_link'] as const
  const routes = {
    '/': document('<a href="/a">A</a><a href="/b" rel="nofollow">B</a>', closed),
    '/a': document('Page', closed),
    '/b': document('Page', { 'x-robots-tag': 'noindex' }, '<meta name="robots" content="nofollow">'),
  }
  const data = await simulate(local, routes).done
  assert.deepEqual(states(data, site + '/', ...codes), {
    page_nofollow: 'unknown',
    nofollow_only_incoming: 'outside',
    nofollow_link: 'affected',
  })
  // Sans la directive du serveur, seul le lien vers /b reste fermé.
  const incoming = (data: Crawl) =>
    ['/a', '/b'].map((path) => states(data, site + path, codes[1])[codes[1]])
  assert.deepEqual(incoming(data), ['clear', 'affected'])
  assert.deepEqual(accessNotes(data), [
    'Toutes les pages portent noindex et nofollow. À vérifier en ligne.',
  ])
  // La capture garde ce que le serveur a répondu.
  assert.ok(data.pages[0].http?.nofollow)
  const { server: _, ...online } = data
  assert.deepEqual(incoming(online), ['affected', 'affected'])
  // Une seule page en nofollow n’accuse pas le serveur.
  const single = await simulate(local, {
    ...routes,
    '/a': document('Page', { 'x-robots-tag': 'noindex' }),
  }).done
  assert.deepEqual(
    ['/', '/a'].map((path) => states(single, site + path, codes[0])[codes[0]]),
    ['affected', 'clear'],
  )
})

test('un serveur exploré seul garde ses pages dans les contrôles, malgré leur canonique publique', async () => {
  const { origin } = local
  const text = 'mot '.repeat(300)
  const page = (canonical: string, head = '', body = '') =>
    document(
      `<a href="/a">A</a>${body}${text}`,
      {},
      `<link rel="canonical" href="${canonical}">${head}`,
    )
  const hreflang = `<link rel="alternate" hreflang="en" href="${origin}/en">`
  const routes = {
    // La page d’accueil n’annonce aucune adresse publique.
    '/': document(
      ['a', 'b', 'variante', 'cachee', 'accueil', 'relative', 'en']
        .map((path) => `<a href="/${path}">${path}</a>`)
        .join(''),
    ),
    '/a': page(site + '/a', hreflang, '<p>Un</p>'),
    '/b': page(site + '/b', '', '<p>Deux</p>'),
    // La canonique règle déjà ce doublon.
    '/variante': page(site + '/a', '', '<p>Trois</p>'),
    '/cachee': page(site + '/cachee', '<meta name="robots" content="noindex">'),
    '/accueil': page(site + '/'),
    '/relative': page('/', '<meta name="robots" content="noindex">'),
    '/en': page(site + '/en'),
    '/plan.xml': {
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/a', '/relative']
        .map((path) => `<url><loc>${origin + path}</loc></url>`)
        .join('')}</urlset>`,
    },
  }
  const seed = origin + '/'
  const data = await simulate(local, routes, { seed, sitemap: origin + '/plan.xml' }).done
  const read = (path: string, ...codes: AuditCode[]) =>
    Object.values(states(data, origin + path, ...codes))
  // Titre commun à toutes ces pages. La canonique publique de /a et de /b les désigne elles-mêmes.
  assert.deepEqual(
    ['/a', '/b', '/variante'].map((path) => read(path, 'duplicate_title')[0]),
    ['affected', 'affected', 'outside'],
  )
  assert.deepEqual(read('/b', 'content_thin', 'single_incoming_link', 'sitemap_missing'), [
    'clear',
    'affected',
    'affected',
  ])
  // Sans l’adresse publique, dire si la canonique désigne une autre page reste une supposition.
  assert.deepEqual(read('/a', 'sitemap_noncanonical', 'hreflang_noncanonical'), ['unknown', 'unknown'])
  assert.deepEqual(read('/cachee', 'noindex', 'noindex_canonical'), ['affected', 'unknown'])
  assert.deepEqual(read('/accueil', 'canonical_homepage'), ['unknown'])
  // Une canonique écrite pour ce serveur se juge normalement.
  assert.deepEqual(
    read('/relative', 'canonical_homepage', 'noindex_canonical', 'sitemap_noncanonical'),
    ['affected', 'affected', 'affected'],
  )
  const labels = Object.fromEntries(
    geoAudit(data).rows.map((row) => [new URL(row.url).pathname, row.index]),
  )
  assert.deepEqual(
    [labels['/a'], labels['/variante'], labels['/cachee']],
    ['candidate', 'canonical', 'noindex'],
  )
  // /variante, /accueil et /relative.
  assert.equal(createQuery(data).pages({ filters: ['otherCanonical'] }).total, 3)
})

test('attend un serveur qui redémarre, et s’arrête sans fausse erreur s’il ne revient pas', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'sillage-redemarrage-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  /**
   * Le serveur tombe à la première demande de /b et à chaque demande de /fatale, puis revient sur
   * le même port après ce délai. Derrière Docker, le port reste ouvert et coupe chaque connexion.
   */
  async function unstable(paths: string[], docker: boolean, delay?: number) {
    const requests: string[] = []
    const count = (path: string) => requests.filter((other) => other === path).length
    let server: ReturnType<typeof createServer> | undefined
    let port = 0
    let down = false
    const start = async () => {
      down = false
      if (server?.listening) return
      server = createServer((req, res) => {
        if (down) return req.socket.destroy()
        const path = req.url!
        requests.push(path)
        if (path === '/robots.txt') return res.writeHead(404).end()
        if (path === '/coupee') return req.socket.destroy()
        if (path !== '/fatale' && (path !== '/b' || count(path) > 1))
          return html(res, paths.map((path) => `<a href="${path}">${path}</a>`).join(''))
        down = true
        if (!docker) server!.close()
        server!.closeAllConnections()
        if (delay !== undefined) setTimeout(start, delay)
      })
      await new Promise<void>((next) => server!.listen(port, 'localhost', next))
    }
    await start()
    port = (server!.address() as AddressInfo).port
    servers.push(() => {
      server!.closeAllConnections()
      server!.close()
    })
    return { origin: `http://localhost:${port}`, count, start }
  }
  const summary = ({ pages }: Crawl) =>
    pages.map(({ url, status, error }) => `${new URL(url).pathname} ${status ?? error}`).join(', ')

  const check = async (docker: boolean) => {
    const back = await unstable(['/a', '/b', '/coupee', '/fatale', '/c'], docker, 200)
    assert.equal(
      summary(await visit(back.origin)),
      '/ 200, /a 200, /b 200, /coupee fetch, /fatale fetch, /c 200',
    )
    assert.deepEqual(['/coupee', '/fatale'].map(back.count), [3, 3])

    const lost = await unstable(['/a', '/b', '/c'], docker)
    const checkpoint = join(folder, `${docker}.sqlite`)
    const start = await target(lost.origin)
    const options = { ...start, checkpoint, restart: 400 }
    await assert.rejects(crawl(start.seed, options), {
      message: `${lost.origin} ne répond plus depuis /b. Redémarre le serveur, puis reprends ou relance le crawl.`,
    })
    assert.equal(pending(checkpoint)?.total, 2)
    await lost.start()
    assert.equal(summary(await crawl(start.seed, options)), '/ 200, /a 200, /b 200, /c 200')
  }
  await Promise.all([check(false), check(true)])
})

test('attend un serveur qui démarre, et signale vite une adresse fausse', async () => {
  /** Serveur absent pendant ce délai, avant sa première réponse à ce chemin. */
  async function late(path: string, delay?: number) {
    const requests: string[] = []
    let port = 0
    let absent = path === '/'
    const start = async () => {
      const server = createServer((req, res) => {
        if (!absent && req.url === path && !requests.includes(path)) {
          absent = true
          server.close()
          server.closeAllConnections()
          if (delay !== undefined) setTimeout(start, delay)
          return
        }
        requests.push(req.url!)
        if (req.url === '/robots.txt') return res.writeHead(404).end()
        html(res, 'Page')
      })
      await new Promise<void>((next) => server.listen(port, 'localhost', next))
      port = (server.address() as AddressInfo).port
      servers.push(() => {
        server.closeAllConnections()
        server.close()
      })
      return server
    }
    const first = await start()
    if (absent) {
      first.close()
      if (delay !== undefined) setTimeout(start, delay)
    }
    return { origin: `http://localhost:${port}`, requests }
  }
  const starting = await late('/', 700)
  const restarting = await late('/robots.txt', 700)
  const stopped = await late('/')
  const reads = async ({ origin, requests }: typeof starting) => {
    assert.equal((await visit(origin)).pages[0].status, 200)
    // Une lecture pour connaître le site, puis la visite. Aucune demande en double.
    assert.deepEqual(requests, ['/', '/robots.txt', '/'])
  }
  const refuses = async (work: Promise<unknown>) => {
    const began = performance.now()
    await assert.rejects(work, /ne répond pas\. Démarre le serveur/)
    const waited = performance.now() - began
    assert.ok(waited > 4500 && waited < 8000, `${Math.round(waited)} ms`)
  }
  const server: Server = { origin: stopped.origin, network: 'local' }
  await Promise.all([
    reads(starting),
    reads(restarting),
    refuses(target(stopped.origin)),
    refuses(crawl(site, { server })),
    // La personne n’attend pas la fin de ce délai pour arrêter.
    assert.rejects(target(stopped.origin, undefined, AbortSignal.timeout(300)), {
      name: 'TimeoutError',
    }),
  ])
})

test('retrouve un dossier ou une page cités avec l’adresse du serveur', async () => {
  const routes = {
    '/': document('<a href="/blog/un">Un</a><a href="/contact">Contact</a>'),
    '/blog/un': document('Un'),
    '/contact': document('Contact'),
  }
  const data = await simulate(local, routes).done
  for (const address of ['/blog/', site + '/blog/', local.origin + '/blog/'])
    assert.deepEqual(queryAnswer(data, `pages sans description sous ${address}`)?.urls, [
      site + '/blog/un',
    ])
  assert.deepEqual(queryAnswer(data, `fiche ${local.origin}/contact`)?.urls, [site + '/contact'])
  assert.equal(
    queryAnswer(data, 'pages sans description sous http://localhost:4000/blog/')?.label,
    'Page introuvable',
  )
})

test('une reprise reconnaît sa demande sans relire le serveur', () => {
  const declared = { seed: site + '/fr', server: { ...local, declared: true as const } }
  const alone = { seed: local.origin + '/fr', server: local }
  for (const [saved, url, address, expected] of [
    [{ seed: site + '/' }, site, undefined, true],
    [{ seed: site + '/' }, site + '/fr', undefined, false],
    [{ seed: site + '/' }, site, local.origin, false],
    [declared, local.origin + '/fr', undefined, true],
    [declared, 'http://127.0.0.1:3000/fr', undefined, true],
    [declared, site + '/fr', local.origin, true],
    [declared, site + '/fr', undefined, false],
    [declared, local.origin + '/en', undefined, false],
    [declared, site + '/fr', 'http://localhost:4000', false],
    [alone, local.origin + '/fr', undefined, true],
    [alone, site + '/fr', local.origin, false],
  ] as const)
    assert.equal(continues(saved, url, address), expected, `${saved.seed} ${url} ${address}`)
})

test('une seule page en noindex reste un problème, faute de pouvoir accuser le serveur', async () => {
  const noindex = { 'x-robots-tag': 'noindex' }
  const data = await simulate(local, { '/': document('Page', noindex) }).done
  assert.ok(!sealed(data))
  assert.deepEqual(accessNotes(data), [])
  assert.deepEqual(states(data, site + '/', 'noindex'), { noindex: 'affected' })
})

test('nomme le serveur et dit pourquoi rien n’a pu être lu', async () => {
  assert.equal(servedBy(site + '/', local.origin), 'localhost:3000')
  assert.equal(servedBy(local.origin + '/', local.origin), undefined)
  assert.equal(servedBy(site + '/'), undefined)
  const closed = { status: 200, body: 'User-agent: *\nDisallow: /' }
  const page = document('Page')
  const preview: Server = { origin: 'https://preprod.exemple.test', network: 'public' }
  const refused = await simulate(preview, { '/': page, '/robots.txt': closed }).done
  assert.match(failure(refused)!, /preprod\.exemple\.test interdit.*User-agent: SillageBot/)
  const { server: _, ...online } = refused
  assert.equal(failure(online), 'robots.txt interdit cette adresse à Sillage.')
  const opened = await simulate(local, { '/': page, '/robots.txt': closed }).done
  assert.equal(failure(opened), undefined)
  assert.deepEqual(accessNotes(opened), [
    'robots.txt ferme ce serveur aux moteurs. Celui du site en ligne reste à vérifier.',
  ])
  for (const [error, message] of [
    ['robots-unavailable', /^https:\/\/preprod\.exemple\.test ne répond pas, ou son robots\.txt/],
    ['tls', /^Le certificat HTTPS de https:\/\/preprod\.exemple\.test/],
    ['size', /dépasse 2 Mio/],
    ['fetch', /Vérifie son adresse/],
  ] as const) {
    const [first] = refused.pages
    assert.match(failure({ server: preview, pages: [{ ...first, error }] })!, message)
    assert.doesNotMatch(failure({ pages: [{ ...first, error }] })!, /preprod/)
  }
})

test('une préproduction en ligne garde les contrôles que son hébergement permet', async () => {
  const preview: Server = { origin: 'https://preprod.exemple.test', network: 'public' }
  const link = '<a href="http://localhost:3000/oubli">Oubli</a>'
  const routes = { '/': document(link, { 'content-type': 'text/html' }) }
  const online = await simulate(preview, routes).done
  const near = await simulate(local, routes).done
  const codes = ['local_url', 'hsts_missing', 'slow_response'] as const
  assert.deepEqual(states(online, site + '/', ...codes), {
    local_url: 'affected',
    hsts_missing: 'affected',
    slow_response: 'unknown',
  })
  assert.deepEqual(states(near, site + '/', ...codes), {
    local_url: 'unknown',
    hsts_missing: 'unknown',
    slow_response: 'unknown',
  })
  // La redirection vers HTTPS ou vers le site en ligne revient à la même page.
  const moved = simulate(preview, { '/': { status: 301, headers: { location: site + '/' } } })
  await assert.rejects(moved.done, /Indique son adresse finale/)
})
