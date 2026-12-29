import assert from 'node:assert/strict'
import test from 'node:test'
import { demo, demoSeed } from '../src/demo.ts'
import { graphIndex, insights } from '../src/insights.ts'
import type { Crawl, Page } from '../src/types.ts'

const seed = 'https://exemple.test/'
function page(path: string, changes: Partial<Page> = {}): Page {
  return {
    url: seed + path,
    status: 200,
    depth: 0,
    title: 'Exemple',
    description: '',
    canonical: '',
    h1: [],
    noindex: false,
    contentType: 'text/html',
    error: '',
    redirect: '',
    links: [],
    ...changes,
  }
}
function crawl(...pages: Page[]): Crawl {
  return { seed, pages, truncated: false }
}
function redirect(path: string, target: string) {
  return page(path, { status: 301, redirect: seed + target })
}

test('la démo relie les pages de livraison et sépare chaîne, boucle et candidate orpheline', async () => {
  const data = await demo()
  const before = structuredClone(data)
  const report = insights(data)
  assert.equal(report.chains.length, 1)
  assert.deepEqual(
    report.chains[0].urls,
    ['ancienne-collection', 'boutique', 'collection'].map((s) => demoSeed + s),
  )
  assert.equal(report.loops.length, 1)
  assert.deepEqual(
    report.duplicates.map((d) => d.urls),
    [[demoSeed + 'livraison', demoSeed + 'livraison-impression']],
  )
  assert.deepEqual(report.sitemap?.orphans, [demoSeed + 'livraison-impression'])
  assert.deepEqual(report.sitemap?.issues, [demoSeed + 'lampe-iris'])
  assert.deepEqual(data, before)
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report)
})

test('les liens sont internes et uniques par paire, sans les redirections', () => {
  const a = page('a', {
    links: [
      seed + 'b#titre',
      seed + 'b',
      seed + 'b',
      seed + 'a',
      'https://exemple.test.autre/b',
      'http://exemple.test/b',
    ],
  })
  const b = page('b', { links: [seed + 'missing'] })
  const graph = graphIndex(crawl(a, b, redirect('ancienne', 'b')))
  assert.equal(graph.links, 3)
  assert.deepEqual(graph.incoming.get(b.url), [a.url])
  assert.deepEqual(graph.outgoing.get(a.url), [b.url, a.url])
  assert.deepEqual(graph.incoming.get(seed + 'missing'), [b.url])
  assert.deepEqual(graph.outgoing.get(seed + 'ancienne'), [])
})

test('détecte chaque cycle une seule fois sans mélanger les chemins qui le rejoignent', () => {
  const { chains, loops } = insights(
    crawl(
      redirect('x', 'a'),
      redirect('a', 'b'),
      redirect('b', 'c'),
      redirect('c', 'a#top'),
      redirect('y', 'b'),
      redirect('self', 'self'),
    ),
  )
  assert.deepEqual(chains, [])
  assert.deepEqual(loops, [['a', 'b', 'c', 'a'].map((s) => seed + s), [seed + 'self', seed + 'self']])
})

test('les chemins convergents partagent leur fin sans compter les suffixes ni les sauts simples', () => {
  const { chains } = insights(
    crawl(
      redirect('b', 'c'),
      redirect('a', 'b'),
      redirect('z', 'b'),
      redirect('c', 'd'),
      page('d'),
      redirect('e', 'd'),
      redirect('f', 'g'),
      redirect('g', 'h'),
      page('h', { status: 404 }),
      redirect('i', 'j'),
      page('j', { status: 302, redirect: 'https://ailleurs.test/k' }),
      redirect('m', 'n'),
      redirect('n', 'non-lue'),
    ),
  )
  assert.deepEqual(
    chains.map((c) => [c.urls[0], c.hops, c.end, c.status]),
    [
      [seed + 'a', 3, 'ok', 200],
      [seed + 'z', 3, 'ok', 200],
      [seed + 'f', 2, 'error', 404],
      [seed + 'i', 2, 'external', null],
      [seed + 'm', 2, 'unknown', null],
    ],
  )
})

test('un chemin de 10 000 URL garde sa destination et son nombre de sauts sans récursion', () => {
  const pages = Array.from({ length: 9999 }, (_, i) => redirect(String(i), String(i + 1)))
  const { chains } = insights(crawl(...pages, page('9999')))
  assert.equal(chains.length, 1)
  assert.equal(chains[0].hops, 9999)
  assert.equal(chains[0].urls.length, 33)
  assert.equal(chains[0].urls.at(-1), seed + '9999')
  assert.ok(chains[0].truncated)
})

test('seuls les documents 200 HTML avec une empreinte de texte exploitable comptent', () => {
  const shared = { contentHash: 'même texte', wordCount: 32 }
  const report = insights(
    crawl(
      page('a', shared),
      page('b', { ...shared, contentType: 'application/xhtml+xml', title: 'Autre' }),
      page('c', { ...shared, status: 404 }),
      page('d', { ...shared, wordCount: 0 }),
      page('e', { ...shared, contentType: 'application/pdf' }),
      page('f', { ...shared, error: 'fetch' }),
      page('ancien'),
      page('g', { contentHash: 'autre' }),
    ),
  )
  assert.equal(report.hashed, 3)
  assert.deepEqual(report.duplicates, [{ urls: [seed + 'a', seed + 'b'], wordCount: 32 }])
  assert.equal(report.sitemap, null)
})

test('le sitemap distingue les réponses, les exclusions, les liens vers soi et les pages hors liste', () => {
  const paths = ['', 'lien', 'seule', 'seule', 'erreur', 'bloquee', 'absente', 'index', 'ancienne']
  const data = crawl(
    page('', { links: [seed + 'lien', seed + 'index'] }),
    page('lien'),
    page('seule', { links: [seed + 'seule'] }),
    page('erreur', { status: 500 }),
    page('bloquee', { status: null, error: 'robots' }),
    page('index', { noindex: true }),
    redirect('ancienne', 'seule'),
    page('hors'),
    page('fichier', { contentType: 'application/pdf' }),
  )
  data.sitemap = {
    url: seed + 'sitemap.xml',
    urls: paths.map((s) => seed + s),
    files: 2,
    errors: ['Fichier illisible'],
    skipped: 1,
  }
  const { sitemap } = insights(data)
  assert.deepEqual(sitemap, {
    total: 8,
    covered: 6,
    orphans: [seed + 'seule'],
    unverified: [seed + 'bloquee', seed + 'absente'],
    outside: [seed + 'hors'],
    issues: [seed + 'erreur', seed + 'index', seed + 'ancienne'],
    files: 2,
    skipped: 1,
    errors: ['Fichier illisible'],
  })
  // Une page jamais lue peut contenir le lien qui manque.
  for (const scope of [{ list: 2 }, { only: ['/seule'] }, { exclude: ['/hors'] }])
    assert.equal(insights({ ...data, scope }).sitemap!.orphans, null)
  const { orphans } = insights({ ...data, scope: { ignore: ['utm_*'] } }).sitemap!
  assert.deepEqual(orphans, [seed + 'seule'])
})
