import assert from 'node:assert/strict'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { crawlWithTransport } from '../src/crawler.ts'
import { readSitemap } from '../src/sitemap.ts'

const origin = 'https://exemple.test'
const root = origin + '/sitemap.xml'
const ns = 'http://www.sitemaps.org/schemas/sitemap/0.9'
const allow = () => true
const xml = (body: string) => ({ status: 200, headers: {}, body })
const redirect = (location: string) => ({ status: 302, headers: { location }, body: '' })
const item = (url: string) => `<url><loc>${url}</loc></url>`
const pages = (...paths: string[]) =>
  '<urlset>' + paths.map((path) => item(origin + path)).join('') + '</urlset>'
const index = (...paths: string[]) =>
  `<sitemapindex xmlns="${ns}">` +
  paths.map((path) => `<sitemap><loc>${origin + path}</loc></sitemap>`).join('') +
  '</sitemapindex>'

function fixture(routes: Record<string, string | ReturnType<typeof redirect> | number>) {
  const calls: string[] = []
  async function read(url: string) {
    calls.push(url)
    const response = routes[new URL(url).pathname] ?? 404
    if (typeof response === 'number') return { ...xml(''), status: response }
    return typeof response === 'string' ? xml(response) : response
  }
  return { calls, read }
}

test('extrait les loc XML, décode les entités et ignore les extensions et fragments', async () => {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
    <s:urlset xmlns:s="${ns}" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
      <s:url>
        <s:loc> ${origin}/été?a=1&amp;b=&#50;#haut </s:loc>
        <image:image><image:loc>${origin}/photo</image:loc></image:image>
        <image:loc>${origin}/autre</image:loc>
      </s:url>
      <s:url><s:loc><![CDATA[${origin}/été?a=1&b=2]]></s:loc></s:url>
      <s:url><s:loc><![CDATA[${origin}/produit?q=1&x=3]]></s:loc></s:url>
    </s:urlset>`
  const report = await readSitemap(root + '#v1', origin, async () => xml(body), allow)
  assert.deepEqual(report, {
    url: root,
    files: 1,
    skipped: 1,
    errors: [],
    urls: [origin + '/%C3%A9t%C3%A9?a=1&b=2', origin + '/produit?q=1&x=3'],
  })
})

test('écarte les entrées ambiguës, hors origine, non HTTP ou avec identifiants', async () => {
  const ignored = [
    'http://exemple.test/page',
    'https://exemple.test:8443/page',
    'https://externe.test/page',
    'https://a:b@exemple.test/page',
    'javascript:noop',
    '/relative',
    'file:///local',
    '',
    origin + '/' + 'a'.repeat(4096),
  ]
  const body = `<urlset>${ignored.map(item).join('')}
    <url><loc>${origin}/a</loc><loc>${origin}/b</loc></url>
    <url><loc>${origin}/a<b/>c</loc></url><url/><url><loc>${origin}/ok</loc></url></urlset>`
  const report = await readSitemap(root, origin, async () => xml(body), allow)
  assert.deepEqual(report.urls, [origin + '/ok'])
  assert.equal(report.skipped, ignored.length + 3)
})

test('index, sous-index et redirections sont lus une seule fois sans charger les pages', async () => {
  const { calls, read } = fixture({
    '/sitemap.xml': index('/pages.xml', '/pages.xml', '/sous-index.xml', '/bloque.xml'),
    '/pages.xml': redirect('autre.xml#section'),
    '/autre.xml': pages('/a', '/b'),
    '/sous-index.xml': index('/autre.xml', '/suite.xml', '/sitemap.xml'),
    '/suite.xml': pages('/b', '/c'),
  })
  const checked: string[] = []
  const report = await readSitemap(root, origin, read, (url) => {
    checked.push(url)
    return !url.endsWith('bloque.xml')
  })
  assert.deepEqual(
    report.urls,
    ['/a', '/b', '/c'].map((p) => origin + p),
  )
  assert.equal(report.files, 4)
  assert.deepEqual(
    calls,
    ['/sitemap.xml', '/pages.xml', '/autre.xml', '/sous-index.xml', '/suite.xml'].map(
      (p) => origin + p,
    ),
  )
  assert.ok(calls.every((url) => checked.includes(url)))
  assert.match(report.errors.join(' '), /robots\.txt/)
  assert.match(report.errors.join(' '), /Cycle/)
})

test('refuse une origine privée, une adresse avec identifiants et une racine interdite avant toute lecture', async () => {
  const { calls, read } = fixture({})
  for (const scope of [
    'https://localhost',
    'https://service.local',
    'http://[::1]',
    'https://[::ffff:127.0.0.1]',
    'http://0x7f000001',
    'https://10.1.1.1',
    'http://169.254.169.254',
    'file:///tmp',
    'https://a:b@exemple.test',
  ]) {
    const result = await readSitemap(scope + '/sitemap.xml', scope, read, allow)
    assert.ok(result.errors.length, scope)
    assert.equal(result.files, 0)
  }
  assert.equal((await readSitemap(root, 'http://exemple.test', read, allow)).files, 0)
  assert.match((await readSitemap(root, origin, read, () => false)).errors.join(' '), /robots\.txt/)
  assert.deepEqual(calls, [])
})

test('vérifie les index et chaque saut avant de suivre une redirection', async () => {
  const body = index('/ok.xml', '/externe.xml', '/interdit.xml', '/boucle.xml').replace(
    '</sitemapindex>',
    '<sitemap><loc>https://autre.test/index.xml</loc></sitemap></sitemapindex>',
  )
  const { calls, read } = fixture({
    '/sitemap.xml': body,
    '/ok.xml': pages('/visible', '/interdit'),
    '/externe.xml': redirect('//autre.test/s.xml?token=secret'),
    '/interdit.xml': redirect('/interdit'),
    '/boucle.xml': redirect('/boucle.xml'),
  })
  const result = await readSitemap(root, origin, read, (url) => !url.endsWith('/interdit'))
  assert.deepEqual(result.urls, [origin + '/visible', origin + '/interdit'])
  assert.equal(calls.length, 5)
  assert.ok(calls.every((url) => new URL(url).origin === origin && !url.endsWith('/interdit')))
  assert.match(result.errors.join(' '), /hors origine/)
  assert.match(result.errors.join(' '), /robots\.txt/)
  assert.match(result.errors.join(' '), /Cycle/)
  assert.doesNotMatch(result.errors.join(' '), /secret/)
})

test('rejette un document XML mal formé en entier, les DTD et les entités indéfinies', async () => {
  for (const body of [
    pages('/non-retenu') + '<xml>',
    '<html><body>Erreur</body></html>',
    '<!DOCTYPE urlset SYSTEM "https://externe.test/dtd"><urlset/>',
    '<!DOCTYPE urlset [<!ENTITY x SYSTEM "file:///local">]><urlset><url><loc>&x;</loc></url></urlset>',
    pages('/entite&custom;'),
    '<urlset>' + '<url>'.repeat(65) + '</url>'.repeat(65) + '</urlset>',
    '<urlset>' + 'x'.repeat(2 * 1024 * 1024) + '</urlset>',
  ]) {
    const { calls, read } = fixture({ '/sitemap.xml': body })
    const report = await readSitemap(root, origin, read, allow)
    assert.deepEqual(calls, [root])
    assert.ok(report.errors.length)
    assert.deepEqual(report.urls, [])
  }
})

test('borne les documents, les redirections, les niveaux d’index et le nombre d’URL', async () => {
  const files = await readSitemap(
    root,
    origin,
    async (url) =>
      xml(
        url === root ? index(...Array.from({ length: 30 }, (_, n) => '/' + n + '.xml')) : pages('/ok'),
      ),
    allow,
  )
  assert.equal(files.files, 25)
  assert.match(files.errors.join(' '), /25 documents/)
  let redirects = 0
  const chain = await readSitemap(root, origin, async () => redirect('/r' + ++redirects), allow)
  assert.equal(redirects, 6)
  assert.match(chain.errors.join(' '), /cinq redirections/)
  let depth = 0
  const nested = await readSitemap(
    root,
    origin,
    async () => xml(index('/nested' + ++depth + '.xml')),
    allow,
  )
  assert.equal(nested.files, 4)
  assert.match(nested.errors.join(' '), /Profondeur/)
  const large = await readSitemap(
    root,
    origin,
    async () => xml(pages(...Array.from({ length: 10_001 }, (_, i) => '/' + i))),
    allow,
  )
  assert.equal(large.urls.length, 10000)
  assert.equal(large.skipped, 1)
  assert.match(large.errors.join(' '), /10 000/)
})

test('lit un index gzip et ses enfants en contrôlant les redirections et robots.txt', async () => {
  const calls: string[] = []
  const sitemap = root + '.gz?lang=fr'
  const result = await crawlWithTransport(
    origin,
    async (url) => {
      calls.push(url)
      const path = new URL(url).pathname
      if (path === '/robots.txt') return { status: 200, body: 'User-agent: *\nDisallow: /cache.xml.gz' }
      if (url === sitemap)
        return {
          status: 200,
          body: gzipSync(index('/catalogue.xml.gz', '/suite', '/cache.xml.gz')),
        }
      if (path === '/catalogue.xml.gz') return { status: 200, body: gzipSync(pages('/été', '/a')) }
      if (path === '/suite') return redirect('/articles.xml')
      if (path === '/articles.xml')
        return {
          status: 200,
          headers: { 'Content-Encoding': 'gzip' },
          body: gzipSync(pages('/a', '/b')),
        }
      return { status: 200, body: '<title>Page</title>' }
    },
    { sitemap },
  )
  const expected = [origin + '/%C3%A9t%C3%A9', origin + '/a', origin + '/b']
  assert.deepEqual(result.sitemap?.urls, expected)
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [origin + '/', ...expected],
  )
  assert.equal(result.sitemap?.files, 3)
  assert.deepEqual(result.reasons, ['sitemap'])
  assert.match(result.sitemap!.errors.join(' '), /robots\.txt/)
  assert.deepEqual(calls, [
    origin + '/robots.txt',
    origin + '/',
    sitemap,
    origin + '/catalogue.xml.gz',
    origin + '/suite',
    origin + '/articles.xml',
    ...expected,
  ])
})

test('écarte un fichier invalide sans perdre les autres branches de l’index', async () => {
  const result = await readSitemap(
    root,
    origin,
    async (url) => {
      if (url === root) return xml(index('/gros.gz', '/encodage.xml', '/erreur.gz', '/ok.gz'))
      if (url.endsWith('encodage.xml'))
        return xml('<?xml version="1.0" encoding="ISO-8859-1"?>' + pages('/secret'))
      const body = url.endsWith('gros.gz')
        ? gzipSync(pages('/secret') + ' '.repeat(2 * 1024 * 1024))
        : url.endsWith('erreur.gz')
          ? gzipSync(pages('/secret')).subarray(0, -4)
          : gzipSync(pages('/ok'))
      return { status: 200, headers: {}, body }
    },
    allow,
  )
  assert.deepEqual(result.urls, [origin + '/ok'])
  assert.equal(result.skipped, 3)
  assert.equal(result.files, 5)
  assert.match(result.errors.join(' '), /2 Mio/)
  assert.match(result.errors.join(' '), /UTF-8/)
  assert.match(result.errors.join(' '), /gzip/)
  assert.doesNotMatch(result.errors.join(' '), /secret|Z_BUF_ERROR/)
})

test('gère les échecs partiels et interrompt les lectures sur 429 ou 503', async () => {
  for (const status of [429, 503]) {
    const { calls, read } = fixture({
      '/sitemap.xml': index('/ok', '/archive.xml.gz', '/absent', '/pause', '/suite'),
      '/ok': pages('/a'),
      '/archive.xml.gz': 'archive corrompue',
      '/pause': status,
      '/suite': pages('/b'),
    })
    const result = await readSitemap(root, origin, read, allow)
    assert.deepEqual(result.urls, [origin + '/a'])
    assert.deepEqual(calls, [
      root,
      origin + '/ok',
      origin + '/archive.xml.gz',
      origin + '/absent',
      origin + '/pause',
    ])
    assert.match(result.errors.join(' '), /gzip/)
    assert.match(result.errors.join(' '), /404/)
    assert.match(result.errors.join(' '), new RegExp(String(status)))
  }
})

test('propage une annulation et ne transmet pas les erreurs brutes du transport', async () => {
  const controller = new AbortController()
  await assert.rejects(
    readSitemap(
      root,
      origin,
      async () => {
        controller.abort()
        return xml(pages('/a'))
      },
      allow,
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  const report = await readSitemap(
    root,
    origin,
    async () => {
      throw new Error('données sensibles')
    },
    allow,
  )
  assert.match(report.errors.join(' '), /Lecture/)
  assert.doesNotMatch(report.errors.join(' '), /sensibles/)
})
