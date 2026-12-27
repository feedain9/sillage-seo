import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { answer, audit, keys, labels, promptFor } from '../src/audit.ts'
import { demo, demoSeed } from '../src/demo.ts'
import { History } from '../src/history.ts'
import type { Crawl, Page } from '../src/types.ts'

function paths(pages: Page[]) {
  return pages.map((p) => new URL(p.url).pathname).sort()
}

function page(slug: string, fields: Partial<Page> = {}): Page {
  return {
    url: demoSeed + slug,
    status: 200,
    depth: 0,
    contentType: 'text/html',
    title: '',
    description: '',
    h1: [],
    canonical: '',
    noindex: false,
    links: [],
    redirect: '',
    error: '',
    ...fields,
  }
}

test('demo audit connects two broken targets to four distinct source pages', async () => {
  const snapshot = await demo()
  assert.equal(snapshot.seed, demoSeed)
  assert.equal(snapshot.truncated, false)
  const { groups, sources, brokenSet } = audit(snapshot)
  assert.equal(groups.all.length, 24)
  assert.deepEqual(paths(groups.broken), ['/catalogue.pdf', '/lampe-iris'])
  assert.deepEqual(paths(groups.incoming), ['/atelier', '/collection', '/contact', '/luminaires'])
  assert.deepEqual(sources.get(demoSeed + 'catalogue.pdf'), [
    demoSeed + 'atelier',
    demoSeed + 'contact',
  ])
  assert.deepEqual(sources.get(demoSeed + 'lampe-iris'), [
    demoSeed + 'collection',
    demoSeed + 'luminaires',
  ])
  assert.deepEqual(brokenSet, new Set(groups.broken.map((p) => p.url)))
  assert.deepEqual(paths(groups.robots), ['/prive'])
  assert.deepEqual(paths(groups.failed), [])
  assert.deepEqual(paths(groups.redirects), [
    '/ancienne-collection',
    '/boutique',
    '/promotions',
    '/soldes',
  ])
  assert.equal(groups.redirects[0].redirect, demoSeed + 'collection')
  assert.deepEqual(paths(groups.noindex), ['/mentions', '/recherche'])
  assert.deepEqual(paths(groups.h1), ['/atelier'])
  assert.deepEqual(paths(groups.title), ['/nuancier'])
  assert.deepEqual(paths(groups.description), ['/assises', '/banc-aube', '/contact'])
})

test('metadata checks exclude non-200, failed and non-HTML requests, without grouping empty titles', () => {
  const pages = [
    page('a'),
    page('b'),
    page('c', { title: 'Identique' }),
    page('d', { title: 'Identique', contentType: 'application/xhtml+xml' }),
    page('pdf', { contentType: 'application/pdf', title: 'Identique' }),
    page('vide', { status: 204 }),
    page('redir', { status: 301 }),
    page('absent', { status: 404 }),
    page('erreur', { status: 500 }),
    page('reseau', { status: null, error: 'fetch' }),
    page('indisponible', { status: null, error: 'robots-unavailable' }),
    page('interdit', { status: null, error: 'robots' }),
  ]
  const { groups } = audit({ seed: demoSeed, pages, truncated: false })
  assert.deepEqual(paths(groups.title), ['/a', '/b'])
  assert.deepEqual(paths(groups.duplicate), ['/c', '/d'])
  for (const group of [groups.description, groups.canonical, groups.h1]) {
    assert.deepEqual(paths(group), ['/a', '/b', '/c', '/d'])
  }
  assert.deepEqual(paths(groups.broken), ['/absent', '/erreur'])
  assert.deepEqual(paths(groups.failed), ['/indisponible', '/reseau'])
  assert.deepEqual(paths(groups.robots), ['/interdit'])
})

test('answers refer to the exact group displayed in the audit and flag partial coverage', async () => {
  const snapshot = await demo()
  const { groups } = audit(snapshot)
  const cases = [
    ['Quelles pages pointent vers des liens cassés ?', 'incoming', 4],
    ['Combien d’erreurs HTTP ?', 'broken', 2],
    ['Quels titres dupliqués ?', 'duplicate', 0],
    ['Combien de pages sans titre ?', 'title', 1],
    ['Montre les URL en noindex', 'noindex', 2],
    ['Quelles pages sont bloquées par robots.txt ?', 'robots', 1],
    ['Quelles redirections ?', 'redirects', 4],
  ] as const
  for (const [question, filter, count] of cases) {
    const reply = answer(snapshot, question)
    assert.equal(reply.filter, filter, question)
    assert.equal(reply.count, count, question)
    assert.equal(reply.count, groups[reply.filter].length)
  }
  const reply = answer({ ...snapshot, truncated: true }, cases[0][0])
  assert.match(reply.text, /4 pages sources/i)
  assert.match(reply.text, /partiel/i)
})

test('an anchor repeated on one page does not inflate incoming counts, even with multiple broken links', () => {
  const missing = page('absent', { status: 404 })
  const failed = page('erreur', { status: 500 })
  const source = page('source', { links: [missing.url, missing.url, failed.url] })
  const other = page('autre', { links: [failed.url] })
  const snapshot = { seed: demoSeed, pages: [source, other, missing, failed], truncated: false }
  const { groups, sources } = audit(snapshot)
  assert.deepEqual(sources.get(missing.url), [source.url])
  assert.deepEqual(sources.get(failed.url), [source.url, other.url])
  assert.equal(answer(snapshot, 'Quelles pages pointent vers des liens cassés ?').count, 2)
  assert.equal(answer(snapshot, 'Erreurs HTTP').count, 2)
  assert.deepEqual(groups.notFound, [missing])
  assert.deepEqual(groups.incoming404, [source])
  const targets = answer(snapshot, 'Quelles URL renvoient un code HTTP 404 ?')
  assert.equal(targets.filter, 'notFound')
  assert.equal(targets.count, 1)
  const referring = answer(snapshot, 'Quelles pages pointent vers des 404 ?')
  assert.equal(referring.filter, 'incoming404')
  assert.equal(referring.count, 1)
})

test('the AI prompt contains the question and verified counts without any page or URL payload', () => {
  const seed = 'https://secret-host.test/secret-path?secret-param=123'
  const snapshot: Crawl = {
    seed,
    truncated: true,
    pages: [
      page('secret', {
        url: seed,
        title: 'secret-title',
        description: 'secret-description',
        h1: ['secret-heading'],
        canonical: seed + '#secret-canonical',
        links: [seed + '/secret-link'],
        contentType: 'text/html',
      }),
      page('another-secret', { status: 301, redirect: 'https://secret-target.test/' }),
    ],
  }
  const question = 'Que vérifier en priorité ?'
  const prompt = promptFor(snapshot, question)
  assert.ok(prompt.includes(question))
  assert.doesNotMatch(prompt, /secret|maison-orme|https?:\/\//i)
  const json = prompt.split('\n').find((line) => line.startsWith('{'))
  assert.ok(json)
  const { groups } = audit(snapshot)
  assert.deepEqual(JSON.parse(json), {
    stats: Object.fromEntries(keys.map((key) => [labels[key], groups[key].length])),
    tronqué: true,
  })
  // Un serveur est signalé à l’IA sans son adresse.
  const origin = 'http://secret-host.local:4999'
  for (const [network, place] of [
    ['local', 'un serveur local'],
    ['private', 'une préproduction'],
  ] as const) {
    const served = promptFor({ ...snapshot, server: { origin, network } }, question)
    assert.ok(served.includes(`Pages lues sur ${place}, pas sur le site en ligne.`))
    assert.doesNotMatch(served, /secret|4999|https?:\/\//i)
  }
})

test('SQLite history persists independent snapshots, newest first, and deletes only the selected entry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-audit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'history.sqlite')
  const original = await demo()
  const changed: Crawl = { ...original, pages: original.pages.slice(0, 3), truncated: true }
  const writer = new History(file)
  let first: number
  let second: number
  try {
    assert.deepEqual(writer.list(), [])
    first = writer.save(original)
    second = writer.save(changed)
  } finally {
    writer.close()
  }
  const reader = new History(file)
  try {
    assert.deepEqual(
      reader.list().map((row) => [row.id, row.seed, row.total]),
      [
        [second, demoSeed, 3],
        [first, demoSeed, 24],
      ],
    )
    assert.deepEqual(reader.get(first), original)
    assert.deepEqual(reader.get(second), changed)
    reader.remove(first)
    assert.throws(() => reader.get(first), /introuvable/i)
    assert.deepEqual(
      reader.list().map((row) => row.id),
      [second],
    )
    assert.deepEqual(reader.get(second), changed)
  } finally {
    reader.close()
  }
})

test('an unsupported HTTP status is not interpreted as all HTTP errors', async () => {
  const unsupported = answer(await demo(), 'Combien d’erreurs 500 ?')
  assert.equal(unsupported.filter, 'all')
  assert.match(unsupported.text, /autres codes/)
})
