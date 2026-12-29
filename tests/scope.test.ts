import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pending } from '../src/checkpoint.ts'
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import {
  cleaner,
  entries,
  listLimit,
  narrowed,
  outside,
  readScope,
  repeated,
  sameParameters,
  sameScope,
  scopeNotes,
  scopeOptions,
  within,
} from '../src/scope.ts'
import { isCrawl } from '../src/snapshot.ts'

const origin = 'https://exemple.test'
const start = origin + '/'
type Reply = Awaited<ReturnType<Transport>>

function site(routes: Record<string, Reply | string>) {
  const calls: string[] = []
  const transport: Transport = async (url) => {
    calls.push(url.slice(origin.length))
    const reply = routes[url.slice(origin.length)] ?? { status: 404 }
    return typeof reply === 'string' ? { status: 200, body: reply } : reply
  }
  return { calls, visit: (options: CrawlOptions) => crawlWithTransport(start, transport, options) }
}
const paths = (crawl: { pages: { url: string }[] }) =>
  crawl.pages.map((page) => page.url.slice(origin.length))

test('reads one address per line and keeps the path only', () => {
  const list = `
    https://exemple.test/a?x=1#haut
    /b
    exemple.test/été
    https://exemple.test/a?x=1
    http://exemple.test/c d
  `
  assert.deepEqual(readScope({ list }, 'exemple.test'), {
    list: ['/a?x=1', '/b', '/%C3%A9t%C3%A9', '/c%20d'],
  })
  assert.deepEqual(readScope({ list: ['//autre.test/x'] }, start), { list: ['//autre.test/x'] })
  assert.equal(readScope({ list: ' \n ', only: '', exclude: [] }, start), undefined)
})

test('refuses an address from another host and quotes the line', () => {
  for (const line of [
    'https://autre.test/a',
    'https://www.exemple.test/',
    'https://exemple.test:8443/a',
    'autre.test/a',
    'page.html',
  ])
    assert.throws(
      () => readScope({ list: line }, start),
      new RegExp(`« ${line}.* exemple\\.test\\. Retire`),
    )
  for (const line of ['ftp://exemple.test/a', 'https://nom:mdp@exemple.test/', '?page=2', 'https://'])
    assert.throws(() => readScope({ list: line }, start), /n’est pas une adresse/)
  assert.throws(() => readScope({ list: 'https://autre.test/' }, ''), /le site à explorer/)
  // Le serveur saisi porte les mêmes chemins que le site.
  assert.deepEqual(
    readScope({ list: 'http://localhost:3000/a\nhttps://exemple.test/b' }, start, 'localhost:3000'),
    { list: ['/a', '/b'] },
  )
})

test('writes folders as robots.txt does', () => {
  const text =
    'blog/\n/guide\nhttps://exemple.test/fr/*?page=\n*.pdf$\nmon-dossier/page.html\n/recherche?'
  assert.deepEqual(readScope({ only: text }, start), {
    only: ['/blog/', '/guide', '/fr/*?page=', '*.pdf$', '/mon-dossier/page.html', '/recherche?'],
  })
  // Sans son étoile, ce motif oublierait /page/2. Avec une barre devant, il l’oublierait aussi.
  assert.deepEqual(readScope({ exclude: '*/page/\n/*/page/\n*/été#haut' }, start), {
    exclude: ['*/page/', '/*/page/', '*/%C3%A9t%C3%A9'],
  })
  // Dans une liste, une étoile ne désigne rien.
  assert.throws(() => readScope({ list: '*/page/' }, start), /« \*\/page\/ » n’est pas une adresse/)
  assert.throws(() => readScope({ exclude: 'https://autre.test/blog' }, start), /n’est pas sur/)
  assert.deepEqual(readScope({ ignore: '?utm_*, gclid;fbclid\nsid=12' }, start), {
    ignore: ['utm_*', 'gclid', 'fbclid', 'sid'],
  })
  assert.throws(() => readScope({ ignore: 'utm_*_x' }, start), /« utm_\*_x » n’est pas un nom/)
  assert.throws(() => readScope({ exclude: '/' + 'a'.repeat(2000) }, start), /trop long/)
  const many = Array.from({ length: 101 }, (_, i) => '/d' + i)
  assert.throws(() => readScope({ exclude: many }, start), /Plus de 100 dossiers à exclure/)
})

test('accepts only the form that the engines expect', () => {
  assert.equal(scopeOptions(undefined), undefined)
  assert.equal(scopeOptions({}), undefined)
  const json = JSON.stringify(scopeOptions({ ignore: ['x'], exclude: ['/b'], list: ['/a'] }))
  assert.equal(json, '{"list":["/a"],"exclude":["/b"],"ignore":["x"]}')
  assert.deepEqual(scopeOptions({ only: ['*'] }), { only: ['*'] })
  for (const value of [
    null,
    'x',
    { list: [] },
    { list: ['a'] },
    { list: ['/a b'] },
    { list: ['*/a'] },
    { only: ['* /a'] },
    { only: ['/a\nAllow: /'] },
    { only: ['/a#b'] },
    { ignore: ['a*b'] },
    { ignore: [''] },
    { autre: ['/a'] },
    { exclude: [1] },
  ])
    assert.throws(() => scopeOptions(value), /invalides/)
})

test('lets an exclusion win over a folder to explore', () => {
  const kept = within({ only: ['/blog/', '/*.pdf$'], exclude: ['/blog/prive', '*?tri='] }, origin)
  for (const path of ['/blog/', '/blog/a', '/docs/x.pdf']) assert.equal(kept(origin + path), true, path)
  for (const path of ['/', '/blog', '/blog/prive/x', '/blog/a?tri=prix', '/docs/x.pdf?v=2'])
    assert.equal(kept(origin + path), false, path)
  assert.equal(kept(start, true), true)
  assert.equal(kept(origin + '/blog/prive', true), false)
  assert.equal(within({}, origin)(origin + '/x'), true)
  const paged = within({ exclude: ['*/page/'] }, origin)
  for (const path of ['/page/2', '/blog/page/2', '/a/b/page/']) assert.ok(!paged(origin + path), path)
  for (const path of ['/homepage/', '/page', '/blog/page?n=2']) assert.ok(paged(origin + path), path)
})

test('removes ignored parameters without rewriting the others', () => {
  const clean = cleaner(['utm_*', 'sid', 'é'])
  const cases = {
    '/a?utm_source=x': '/a',
    '/a?b=1&utm_source=x&c=%7E+d': '/a?b=1&c=%7E+d',
    '/a?SID=1&sid=2': '/a?SID=1',
    '/a?%75tm_source=x&b': '/a?b',
    '/a?%C3%A9=1': '/a',
    '/a?utm=1&&': '/a?utm=1&&',
    '/a?x=utm_source': '/a?x=utm_source',
    '/a?': '/a?',
    '/a??sid=1': '/a??sid=1',
    '/a??b=1&sid=1': '/a??b=1',
  }
  for (const [raw, expected] of Object.entries(cases))
    assert.equal(clean(new URL(origin + raw)).href, origin + expected, raw)
  assert.equal(cleaner(['*'])(new URL(start + '?a&b=2')).href, start)
})

test('reads the start page and the list, follows their redirects and no link', async () => {
  const { calls, visit } = site({
    '/': '<a href="/lien">Lien</a>',
    '/a': '<a href="/b">B</a><a href="/lien">Lien</a>',
    '/b': { status: 301, headers: { location: '/c' } },
    '/c': '<a href="/lien">Lien</a>',
    '/sitemap.xml':
      '<urlset><url><loc>https://exemple.test/a</loc></url><url><loc>https://exemple.test/oubli</loc></url></urlset>',
  })
  const crawl = await visit({
    scope: { list: ['/a', '/b', '/', '/a'] },
    sitemap: start + 'sitemap.xml',
  })
  assert.deepEqual(calls, ['/robots.txt', '/', '/a', '/b', '/c', '/sitemap.xml'])
  assert.deepEqual(
    crawl.pages.map((page) => page.depth),
    [0, 0, 0, 1],
  )
  assert.deepEqual(crawl.scope, { list: 2 })
  assert.deepEqual(crawl.sitemap?.urls, [start + 'a', start + 'oubli'])
  assert.equal(crawl.truncated, false)
  assert.ok(isCrawl(JSON.parse(JSON.stringify(crawl))))
  assert.ok(narrowed(crawl))
  assert.equal(outside(crawl)(start + 'lien'), true)
  await assert.rejects(
    visit({ scope: { list: ['/a', '/b'] }, limit: 2 }),
    /La liste demande 3 URL .* fixée à 2/,
  )
})

test('does not say what a list left out when it was not read to the end', async () => {
  const { visit } = site({
    '/': '',
    '/a': { status: 301, headers: { location: '/c' } },
    '/b': { status: 429 },
  })
  // La visite s’arrête à /b. Elle devait encore lire /c, où /a redirige.
  const read = await visit({ scope: { list: ['/a', '/b'] } })
  assert.deepEqual(paths(read), ['/', '/a', '/b'])
  assert.deepEqual([outside(read)(start + 'lien'), outside(read)(start + 'c')], [true, false])
  const cut = await visit({ scope: { list: ['/a', '/b', '/lien'] } })
  assert.deepEqual([paths(cut).length, cut.scope], [3, { list: 3 }])
  assert.equal(outside(cut)(start + 'lien'), false)
  // Un dossier exclu l’est toujours.
  const closed = await visit({ scope: { list: ['/a', '/b', '/lien'], exclude: ['/c'] } })
  assert.deepEqual([outside(closed)(start + 'lien'), outside(closed)(start + 'c')], [false, true])
})

test('stays in the chosen folders, whatever leads out of them', async () => {
  const { calls, visit } = site({
    '/': { status: 302, headers: { location: '/fr/' } },
    '/fr/': '<a href="/blog/a">A</a><a href="/contact">Contact</a>',
    '/blog/a': '<a href="/blog/b">B</a><a href="/blog/prive">P</a><a href="/blog/sortie">S</a>',
    '/blog/b': '<a href="/fr/">Accueil</a>',
    '/blog/sortie': { status: 301, headers: { location: '/contact' } },
    '/sitemap.xml':
      '<urlset><url><loc>https://exemple.test/contact</loc></url><url><loc>https://exemple.test/blog/c</loc></url></urlset>',
  })
  const scope = { only: ['/blog/'], exclude: ['/blog/prive'] }
  const crawl = await visit({ scope, sitemap: start + 'sitemap.xml', limit: 6 })
  assert.deepEqual(calls, [
    '/robots.txt',
    '/',
    '/fr/',
    '/blog/a',
    '/blog/b',
    '/blog/sortie',
    '/sitemap.xml',
    '/blog/c',
  ])
  // Une adresse écartée ne prend pas de place dans la limite.
  assert.deepEqual(crawl.reasons, [])
  assert.deepEqual(crawl.scope, scope)
  assert.equal(outside(crawl)(start + 'contact'), true)
  assert.equal(outside(crawl)(start + 'blog/z'), false)
  // Un départ écarté reste lu. Ses redirections ne mènent pas dans un dossier exclu.
  const closed = await visit({ scope: { exclude: ['/fr/', '/$'] } })
  assert.deepEqual(paths(closed), ['/'])
})

test('explores one address for the parameters that are ignored', async () => {
  const { visit } = site({
    '/': '<a href="/a?utm_source=x">A</a><a href="/a">A</a><a href="/a?p=2&utm_medium=y">A2</a><a href="/go">Go</a>',
    '/a': '<a href="https://autre.example/?utm_source=x">Autre</a>',
    '/a?p=2': '',
    '/go': { status: 301, headers: { location: '/a?utm_source=go' } },
    '/a?utm_source=go': '',
    '/sitemap.xml': '<urlset><url><loc>https://exemple.test/a?utm_campaign=z</loc></url></urlset>',
  })
  const crawl = await visit({ scope: { ignore: ['utm_*'] }, sitemap: start + 'sitemap.xml' })
  // Le site choisit lui-même la destination de ses redirections.
  assert.deepEqual(paths(crawl), ['/', '/a', '/a?p=2', '/go', '/a?utm_source=go'])
  assert.deepEqual(crawl.sitemap?.urls, [start + 'a'])
  assert.equal(narrowed(crawl), false)
  const again = await crawlWithTransport(start + '?utm_source=mail', async () => ({ status: 200 }), {
    scope: { ignore: ['utm_*'] },
  })
  assert.equal(again.seed, start)
})

test('resumes a list and refuses another one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-liste-'))
  try {
    const checkpoint = join(dir, 'reprise.sqlite')
    const { calls, visit } = site({ '/': '', '/a': '', '/b': '' })
    const scope = { list: ['/a', '/b'], ignore: ['x'] }
    const stop = new AbortController()
    const options = { checkpoint, limit: 10, scope }
    await assert.rejects(
      visit({ ...options, signal: stop.signal, onPage: (page) => page.depth || stop.abort() }),
    )
    assert.deepEqual(pending(checkpoint)?.scope, scope)
    await assert.rejects(visit({ ...options, scope: { list: ['/a'] } }), /doivent correspondre/)
    const crawl = await visit(options)
    // Le refus précède toute requête. La reprise relit robots.txt, pas la page de départ.
    assert.deepEqual(calls, ['/robots.txt', '/', '/robots.txt', '/a', '/b'])
    assert.deepEqual(crawl.scope, { list: 2, ignore: ['x'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gives back the settings of a visit to repeat it', async () => {
  assert.deepEqual(entries(' /a \r\n\n/b'), ['/a', '/b'])
  // Une page et sa redirection par adresse, sans dépasser la limite d’un crawl.
  assert.deepEqual([listLimit(0), listLimit(3), listLimit(9999)], [2, 8, 10_000])
  const moved = { status: 301, headers: { location: '/c' } }
  const { visit } = site({ '/': '', '/a': moved, '/b': '', '/c': '' })
  const again = async (scope?: CrawlOptions['scope']) => {
    const crawl = await visit({ scope, limit: 8 })
    return readScope(repeated(crawl), crawl.seed)
  }
  // /c n’a été lue que parce que /a y mène.
  for (const scope of [{ list: ['/a', '/b'], ignore: ['x'] }, { list: ['/'] }, { only: ['/b'] }])
    assert.deepEqual(await again(scope), scope)
  assert.equal(await again(), undefined)
})

test('says what the settings leave out', () => {
  const only = ['/a', '/b', '/c', '/d', '/e']
  assert.deepEqual(scopeNotes({ scope: { list: 1, only, exclude: ['/x', '/y'] }, mobile: true }), [
    'Liste de 1 adresse, sans suivre ses liens.',
    'Seulement /a, /b, /c et 2 de plus.',
    'Sans /x et /y.',
    'Version mobile.',
  ])
  assert.deepEqual(scopeNotes({ scope: { ignore: ['utm_*'] } }), ['Paramètres ignorés · utm_*.'])
  assert.deepEqual(scopeNotes({}), [])
  const pages = [start, start + 'a', start + 'b'].map((url) => ({ url }) as never)
  const list = { pages, scope: { list: 2 } }
  assert.equal(sameScope(list, { ...list, pages: [pages[0], pages[2], pages[1]] }), true)
  assert.equal(sameScope(list, { ...list, pages: [pages[0], pages[1], pages[0]] }), false)
  assert.equal(sameScope(list, { pages }), false)
  assert.equal(
    sameParameters({ scope: { ignore: ['a', 'b'] } }, { scope: { ignore: ['b', 'a'] } }),
    true,
  )
  assert.equal(sameParameters({ scope: { ignore: ['a'] } }, {}), false)
})
