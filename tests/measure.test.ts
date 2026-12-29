import assert from 'node:assert/strict'
import test from 'node:test'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import type { Entry } from '../src/history.ts'
import { alike, health, measure, series, valueOf, withModes } from '../src/measure.ts'
import { createQuery } from '../src/query-engine.ts'
import { auditView } from '../src/mcp-audit.ts'
import type { Crawl } from '../src/types.ts'

const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString()

test('health is the share of read pages without an error, as an agent reads it', async () => {
  const pages = (count: number, status: number | null = 200) =>
    Array.from({ length: count }, (_, i) => ({ url: 'https://exemple.test/' + i, status }))
  const failing = (count: number) => new Set(pages(count).map(({ url }) => url))
  assert.equal(health(pages(8), failing(2)), 75)
  assert.equal(health(pages(8), new Set()), 100)
  // Une erreur sur mille pages reste une erreur.
  assert.equal(health(pages(1000), failing(1)), 99)
  assert.equal(health(pages(3), failing(3)), 0)
  // Une page sans réponse ne se dit ni saine ni en erreur.
  assert.equal(health(pages(3, null), failing(1)), null)
  assert.equal(health([], new Set()), null)
  for (const data of [await demo(), await demoBefore()]) {
    const view = auditView(data, undefined, createQuery(data), 'demo')
    const found = measure(data)
    assert.equal(found.health, view.overview({}).health)
    assert.equal(found.error, view.overview({ severity: 'error' }).affectedUrls)
    assert.equal(found.read, data.pages.filter((page) => page.status !== null).length)
  }
})

test('a control without data has no value, instead of zero', async () => {
  const data = await demo()
  const full = measure(data)
  assert.equal(valueOf(full, 'health'), full.health)
  assert.equal(valueOf(full, 'image_broken'), 1)
  assert.equal(valueOf(full, 'title_multiple'), 0)
  assert.equal(valueOf(full, 'sitemap_http_error'), 1)
  // Le même site, sans contrôle des fichiers ni sitemap.
  const { sitemap: _, ...rest } = data
  const light = measure({ ...rest, pages: data.pages.map(({ resources: _, ...page }) => page) })
  assert.equal(valueOf(light, 'image_broken'), null)
  assert.equal(valueOf(light, 'sitemap_http_error'), null)
  assert.equal(valueOf(light, 'title_multiple'), 0)
  // Le banc sans photo ne compte plus en erreur. La santé des deux audits ne se compare pas.
  assert.ok(light.health! > full.health!)
  assert.equal(alike(full, light, 'health'), false)
  assert.equal(alike(full, light, 'error'), false)
  assert.equal(alike(full, light, 'read'), true)
  assert.equal(alike(full, light, 'title_missing'), true)
})

test('a sitemap read on one side only changes the warnings, not the health', async () => {
  const { sitemap, ...rest } = await demo()
  const [full, none] = [measure({ ...rest, sitemap }), measure(rest)]
  assert.equal(alike(full, none, 'health'), true)
  assert.equal(full.health, none.health)
  assert.equal(alike(full, none, 'error'), true)
  assert.equal(full.error, none.error)
  assert.equal(alike(full, none, 'warning'), false)
  assert.equal(valueOf(none, 'sitemap_missing'), null)
  assert.equal(alike(none, measure(rest), 'warning'), true)
})

test('a point joins a curve only if its visit had the same pages to read', async () => {
  const data = await demo()
  const [seed, a, b] = data.pages
  const settings = (scope: Crawl['scope'], pages = data.pages) =>
    measure({ ...data, scope, pages }).setting
  assert.equal(settings(undefined), '')
  assert.equal(settings({ only: ['/blog/', '/guide'] }), settings({ only: ['/guide', '/blog/'] }))
  const different = [
    settings({ only: ['/blog/'] }),
    settings({ exclude: ['/blog/'] }),
    settings({ ignore: ['ref'] }),
    settings({ list: 0 }),
    settings({ list: 1 }, [seed, a]),
    settings({ list: 1 }, [seed, b]),
    settings({ list: 2 }, [seed, a, b]),
  ]
  assert.equal(new Set(different).size, different.length)
  // La personne a donné la même liste dans un autre ordre.
  assert.equal(settings({ list: 2 }, [seed, a, b]), settings({ list: 2 }, [seed, b, a]))
  const found = measure(data)
  assert.equal(alike(found, { ...found, setting: 'x' }, 'title_missing'), false)
})

test('a curve follows one address, one server and one way of reading', () => {
  const entry = (id: number, values: Partial<Entry> = {}): Entry => ({
    id,
    seed: demoSeed,
    created: at(id),
    total: 100,
    ...values,
  })
  const entries = [
    entry(12, { agent: 'Claude Code' }),
    entry(11, { server: 'http://localhost:3000' }),
    entry(10, { seed: demoSeed + 'fr/' }),
    entry(9, { total: 9, partial: true, list: true }),
    entry(8),
    entry(7, { total: 40, partial: true }),
    entry(6, { total: 60, partial: true }),
    entry(5, { total: 20 }),
    entry(4),
    entry(3, { total: 8, partial: true, list: true }),
    entry(2, { total: 90 }),
  ]
  const known = withModes(entries, [
    { id: 8, javascript: true },
    { id: 4, mobile: true },
  ])
  const ids = (id: number) => series(known, id).map((found) => found.id)
  // #7 s’est arrêté trop tôt. #5 a lu tout un site alors plus petit.
  assert.deepEqual(ids(12), [2, 5, 6, 12])
  assert.deepEqual(ids(11), [11])
  assert.deepEqual(ids(10), [10])
  assert.deepEqual(ids(9), [3, 9])
  assert.deepEqual(ids(8), [8])
  assert.deepEqual(ids(4), [4])
  // Vu depuis un petit audit arrêté, les autres en disent assez.
  assert.deepEqual(ids(7), [2, 5, 6, 7, 12])
  assert.deepEqual(ids(99), [])
})
