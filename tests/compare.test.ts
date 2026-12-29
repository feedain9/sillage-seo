import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, evaluate } from '../src/compare.ts'
import { defaultRule, type Check } from '../src/contracts.ts'
import { demo, demoBefore, demoSeed as seed } from '../src/demo.ts'
import type { Crawl, Page } from '../src/types.ts'

function page(path: string, fields: Partial<Page> = {}): Page {
  return {
    url: seed + path,
    status: 200,
    depth: 0,
    title: 'Titre',
    description: 'Description',
    h1: ['Titre'],
    canonical: seed + path,
    noindex: false,
    contentType: 'text/html',
    redirect: '',
    error: '',
    links: [],
    ...fields,
  }
}

function snapshot(...pages: Page[]): Crawl {
  return { seed, pages, truncated: false }
}

const target = page('cible', { status: 404 })
const source = page('', { links: [target.url] })
const broken = snapshot(source, target)

test('la démo compte les couples internes distincts et les cibles uniques', async () => {
  const a = await demoBefore()
  const b = await demo()
  const saved = structuredClone([a, b])
  const diff = compare(a, b, 'links404')
  assert.equal(diff.partial, false)
  assert.deepEqual(diff.notes, [])
  assert.equal(diff.seed, seed)
  assert.equal(diff.before, a.created)
  assert.equal(diff.after, b.created)
  assert.equal(diff.rows.length, 6)
  for (const [change, path] of [
    ['new', 'lampe-iris'],
    ['persistent', 'catalogue.pdf'],
    ['resolved', 'entretien'],
  ]) {
    const rows = diff.rows.filter((row) => row.change === change)
    assert.deepEqual(
      rows.map((row) => row.target),
      [seed + path, seed + path],
    )
    assert.notEqual(rows[0].source, rows[1].source)
    assert.ok(rows.every((row) => row.reason))
  }
  assert.deepEqual(evaluate(diff, defaultRule), { status: 'fail', count: 2, threshold: 0 })
  assert.deepEqual(evaluate(diff, { ...defaultRule, threshold: 2 }), {
    status: 'pass',
    count: 2,
    threshold: 2,
  })
  assert.deepEqual([a, b], saved)
})

test('le retrait d’un lien est distinct de la réparation de sa cible', () => {
  const removed = compare(broken, snapshot(page(''), target), 'links404').rows[0]
  assert.equal(removed.change, 'resolved')
  assert.match(removed.reason, /retiré/)
  assert.equal(removed.after, 404)
  const unvisited = compare(broken, snapshot(page('')), 'links404').rows[0]
  assert.equal(unvisited.change, 'resolved')
  assert.equal(unvisited.after, null)
  assert.match(unvisited.reason, /retiré/)
  const fixed = compare(broken, snapshot(source, page('cible')), 'links404').rows[0]
  assert.equal(fixed.change, 'resolved')
  assert.equal(fixed.after, 200)
  assert.match(fixed.reason, /200/)
})

test('le premier lien vers une cible 404 est nouveau si la source initiale a été vérifiée', () => {
  const many = page('', { links: [target.url, target.url, 'https://externe.test/page'] })
  const diff = compare(snapshot(page('')), snapshot(many, target), 'links404')
  assert.equal(diff.rows.length, 1)
  assert.equal(diff.rows[0].change, 'new')
  assert.equal(diff.rows[0].before, null)
  assert.equal(diff.rows[0].after, 404)
  assert.match(diff.rows[0].reason, /ajouté/)
  assert.equal(compare(snapshot(page(''), target), broken, 'links404').rows[0].change, 'new')
  assert.equal(compare(snapshot(target), broken, 'links404').rows[0].change, 'unknown')
  assert.equal(compare(snapshot(source), broken, 'links404').rows[0].change, 'unknown')
  const redirected = snapshot(page('', { status: 301, redirect: target.url }), target)
  assert.deepEqual(compare(redirected, redirected, 'links404').rows, [])
})

test('une source ou une cible non relue ne suffit pas à prouver une correction', () => {
  for (const b of [
    snapshot(target),
    snapshot(source),
    snapshot(source, page('cible', { status: null, error: 'robots' })),
    snapshot(source, page('cible', { status: null, error: 'fetch' })),
    snapshot(page('', { status: 301 }), target),
    snapshot({ ...source, status: null, error: 'fetch' }, page('cible')),
    snapshot(page('', { linksTruncated: true }), target),
    { ...snapshot(page('')), rulesVersion: '0.1', truncated: true },
  ]) {
    const diff = compare(broken, b, 'links404')
    assert.equal(diff.partial, true)
    assert.equal(diff.rows[0].change, 'unknown')
    assert.equal(evaluate(diff, defaultRule).status, 'unknown')
  }
  const legacy = { ...snapshot(page('')), truncated: true }
  assert.equal(compare(legacy, broken, 'links404').rows[0].change, 'unknown')
  assert.equal(compare({ ...legacy, rulesVersion: '0.2' }, broken, 'links404').rows[0].change, 'new')
})

test('une autre erreur ou une redirection ne prouve pas le rétablissement de la cible', () => {
  for (const status of [301, 410, 500, 503]) {
    const b = snapshot(source, page('cible', { status }))
    const [row] = compare(broken, b, 'links404').rows
    assert.equal(row.change, 'unknown')
    assert.equal(row.after, status)
    assert.match(row.reason, new RegExp(String(status)))
    assert.equal(compare(broken, b, 'broken').rows[0].change, status >= 400 ? 'persistent' : 'unknown')
  }
  const redirect = snapshot(page('cible', { status: 301 }))
  assert.equal(compare(snapshot(page('cible')), redirect, 'redirects').rows[0].change, 'new')
  assert.equal(compare(redirect, broken, 'redirects').rows[0].change, 'unknown')
  assert.equal(compare(redirect, snapshot(page('cible')), 'redirects').rows[0].change, 'resolved')
})

test('les preuves de régression priment sur la couverture incomplète', () => {
  const a = snapshot(source, page('cible'))
  const b = { ...broken, truncated: true, reasons: ['limit'] }
  const diff = compare(a, b, 'links404')
  assert.ok(diff.partial)
  assert.ok(diff.notes.length)
  assert.equal(evaluate(diff, defaultRule).status, 'fail')
  assert.equal(evaluate(diff, { ...defaultRule, threshold: 1 }).status, 'unknown')
  assert.equal(evaluate(compare(broken, broken, 'links404'), defaultRule).status, 'pass')
  for (const insufficient of [
    snapshot(),
    snapshot(page('', { status: null, error: 'fetch' })),
    { ...a, truncated: true },
  ]) {
    const empty = compare(insufficient, insufficient, 'links404')
    assert.equal(evaluate(empty, defaultRule).status, 'unknown')
  }
})

test('sans réponse HTML 200, les contrôles HTML et de liens ne réussissent pas par défaut', () => {
  const normal = snapshot(source, page('cible'))
  const down = snapshot(page('', { status: 500 }))
  const pdf = snapshot(page('', { contentType: 'application/pdf' }))
  const checks: Check[] = ['links404', 'title', 'description', 'h1', 'canonical']
  for (const check of checks) {
    const diff = compare(normal, down, check)
    assert.equal(diff.partial, true)
    assert.match(diff.notes.join(' '), /HTML.*200.*second audit/)
    assert.equal(evaluate(diff, { ...defaultRule, check }).status, 'unknown')
    assert.match(compare(pdf, normal, check).notes.join(' '), /HTML.*200.*premier audit/)
  }
  // Les codes HTTP et les en-têtes restent observables sans document HTML.
  const http = compare(normal, down, 'broken')
  assert.equal(evaluate(http, { ...defaultRule, check: 'broken' }).status, 'fail')
  assert.equal(compare(pdf, pdf, 'noindex').partial, false)
  assert.equal(compare(pdf, pdf, 'redirects').partial, false)
})

test('seules les exclusions robots.txt qui changent perturbent la comparaison', () => {
  const visible = snapshot(source, page('cible'))
  const blocked = snapshot(source, page('cible', { status: null, error: 'robots' }))
  const checks: Check[] = ['title', 'broken', 'links404']
  for (const check of checks) {
    const stable = compare(blocked, blocked, check)
    assert.equal(stable.partial, false)
    assert.deepEqual(stable.rows, [])
    for (const diff of [compare(visible, blocked, check), compare(blocked, visible, check)]) {
      assert.equal(diff.partial, true)
      assert.match(diff.notes.join(' '), /robots\.txt/)
      assert.equal(evaluate(diff, { ...defaultRule, check }).status, 'unknown')
      if (check !== 'links404') {
        assert.equal(diff.rows[0].change, 'unknown')
        assert.equal(diff.rows[0].target, target.url)
        assert.match(diff.rows[0].reason, /robots\.txt/)
      }
    }
  }
})

test('refuse les dates inversées tout en acceptant les captures anciennes et les dates égales', () => {
  const a = { ...snapshot(source, page('cible')), created: '2026-01-01T10:00:00+02:00' }
  const b = { ...broken, created: '2026-01-01T09:00:00Z' }
  assert.equal(evaluate(compare(a, b, 'links404'), defaultRule).status, 'fail')
  assert.throws(() => compare(b, a, 'links404'), /plus récent/)
  assert.doesNotThrow(() => compare(a, { ...b, created: '2026-01-01T08:00:00Z' }, 'links404'))
  const legacy = compare(broken, b, 'links404')
  assert.match(legacy.notes.join(' '), /Date manquante/)
  assert.equal(legacy.partial, false)
  assert.equal(evaluate(legacy, defaultRule).status, 'pass')
})

test('les contrôles par page gardent les URL sans inventer de source', () => {
  const clean = snapshot(page(''))
  const flagged = snapshot(
    page('', { title: '', description: '', h1: [], canonical: '', noindex: true }),
  )
  const checks: Check[] = ['title', 'description', 'h1', 'canonical', 'noindex']
  for (const check of checks) {
    const diff = compare(clean, flagged, check)
    assert.equal(diff.before, null)
    assert.equal(diff.after, null)
    assert.equal(diff.rows[0].source, '')
    assert.equal(diff.rows[0].target, seed)
    assert.equal(diff.rows[0].change, 'new')
    assert.equal(compare(flagged, flagged, check).rows[0].change, 'persistent')
    assert.equal(compare(flagged, clean, check).rows[0].change, 'resolved')
    assert.equal(compare(flagged, snapshot(page('', { status: 500 })), check).rows[0].change, 'unknown')
    assert.equal(compare(flagged, snapshot(page('autre')), check).rows[0].change, 'unknown')
    assert.equal(evaluate(diff, { ...defaultRule, check }).count, 1)
  }
  const pdf = snapshot(page('', { contentType: 'application/pdf', title: '', noindex: true }))
  assert.equal(compare(flagged, pdf, 'title').rows[0].change, 'unknown')
  assert.equal(compare(clean, pdf, 'noindex').rows[0].change, 'new')
})

test('refuse les périmètres et règles incompatibles', () => {
  for (const other of [seed + 'autre', 'https://autre.test/', seed.replace('https:', 'http:')]) {
    assert.throws(() => compare(broken, { ...broken, seed: other }, 'links404'), /départ/)
  }
  assert.throws(
    () => compare(broken, snapshot(page('', { url: 'https://autre.test/' })), 'broken'),
    /périmètre/,
  )
  assert.throws(() => compare(broken, broken, 'toString' as Check), /inconnu/)
  const diff = compare(broken, broken, 'links404')
  assert.throws(() => evaluate(diff, { ...defaultRule, check: 'title' }), /contrôle/)
  for (const threshold of [-1, 0.5, Infinity, NaN]) {
    assert.throws(() => evaluate(diff, { ...defaultRule, threshold }), /seuil/)
  }
})

test('une page en erreur et les liens qui y mènent ont des seuils distincts', async () => {
  const a = await demoBefore()
  const b = await demo()
  for (const [check, count] of [
    ['links404', 2],
    ['linksBroken', 2],
    ['notFound', 1],
    ['broken', 1],
  ] as const) {
    const diff = compare(a, b, check)
    const result = evaluate(diff, { ...defaultRule, check, threshold: 1 })
    assert.equal(result.count, count)
    assert.equal(result.status, count > 1 ? 'fail' : 'pass')
  }
  const unavailable = snapshot(source, { ...target, status: 500 })
  const ok = snapshot(source, { ...target, status: 200 })
  assert.equal(compare(broken, unavailable, 'linksBroken').rows[0].change, 'persistent')
  assert.equal(compare(broken, unavailable, 'notFound').rows[0].change, 'unknown')
  assert.equal(compare(ok, unavailable, 'linksBroken').rows[0].change, 'new')
  assert.equal(compare(ok, unavailable, 'links404').rows.length, 0)
})

test('la preuve décrit le changement de métadonnée et les limites de collecte sans exposer de texte', () => {
  const initial = snapshot(page('', { title: 'ne-pas-exporter' }))
  const partial = {
    ...snapshot(page('', { title: '' })),
    truncated: true,
    reasons: ['limit', 'tls', 'inconnu?sensible'],
  }
  const diff = compare(initial, partial, 'title')
  assert.equal(diff.rows[0].reason, 'Titre présent → Titre absent')
  assert.match(diff.notes.join(' '), /limite d’URL atteinte.*certificat HTTPS/)
  assert.doesNotMatch(JSON.stringify(diff), /ne-pas-exporter|sensible/)
})

test('ne valide pas une comparaison entre modes de rendu ou sources sitemap différents', () => {
  const data = snapshot(page(''))
  assert.throws(() => compare(data, { ...data, javascript: true }, 'links404'), /mode de rendu/)
  const diff = compare(
    data,
    { ...data, sitemap: { url: seed + 'sitemap.xml', urls: [], files: 1, skipped: 0, errors: [] } },
    'title',
  )
  assert.equal(diff.partial, true)
  assert.equal(evaluate(diff, { ...defaultRule, check: 'title' }).status, 'unknown')
})

test('une page laissée de côté par les deux visites ne rend pas la comparaison partielle', () => {
  const away = seed + 'contact'
  const links = [away, target.url]
  const pages = [page('', { links }), page('blog/a', { links }), page('cible')]
  const scope = { only: ['/blog/', '/cible'] }
  const a = { ...snapshot(...pages), scope }
  const same = compare(a, { ...a }, 'linksBroken')
  assert.deepEqual([same.rows, same.partial], [[], false])
  assert.equal(evaluate(same, { ...defaultRule, check: 'linksBroken' }).status, 'pass')

  // Le même lien n’a pas été vérifié alors qu’il aurait dû l’être.
  const open = compare(snapshot(...pages), snapshot(...pages), 'linksBroken')
  assert.equal(open.partial, true)
  assert.deepEqual(new Set(open.rows.map((row) => row.target)), new Set([away]))

  const other = compare(a, { ...a, scope: { only: ['/blog/'] } }, 'linksBroken')
  assert.match(other.notes[0], /ne devaient pas lire les mêmes pages/)
  assert.equal(evaluate(other, { ...defaultRule, check: 'linksBroken' }).status, 'unknown')
  // Une régression prouvée compte quand même.
  const broken = snapshot(...pages.slice(0, 2), { ...target })
  const fresh = compare(a, { ...broken, scope: { list: 2 } }, 'links404')
  assert.deepEqual(evaluate(fresh, defaultRule), { status: 'fail', count: 2, threshold: 0 })
})

test('deux listes se comparent si elles contiennent les mêmes adresses, dans n’importe quel ordre', () => {
  const [home, a, b] = [page('', { links: [seed + 'z'] }), page('a'), page('b')]
  const first = { ...snapshot(home, a, b), scope: { list: 2 } }
  assert.equal(compare(first, { ...first, pages: [home, b, a] }, 'title').partial, false)
  assert.equal(compare(first, { ...first, pages: [home, a, page('c')] }, 'title').partial, true)
})

test('un lien dont seuls les paramètres changent n’est ni corrigé ni nouveau', () => {
  const tracked = { ...target, url: target.url + '?utm_source=menu' }
  const before = snapshot(page('', { links: [tracked.url] }), tracked)
  const after = { ...snapshot(source, target), scope: { ignore: ['utm_*'] } }
  for (const [a, b] of [
    [before, after],
    [after, before],
  ]) {
    const diff = compare(a, b, 'links404')
    assert.deepEqual(
      diff.rows.map((row) => row.change),
      ['unknown', 'unknown'],
    )
    assert.ok(diff.notes.some((note) => /mêmes paramètres/.test(note)))
  }
  // Un lien sans rapport avec ces paramètres garde son verdict.
  const removed = compare(
    broken,
    { ...snapshot(page(''), target), scope: { ignore: ['utm_*'] } },
    'links404',
  )
  assert.equal(removed.rows[0].change, 'resolved')
})

test('signale une comparaison entre la version mobile et celle pour ordinateur', () => {
  const a = snapshot(page(''))
  const { notes, partial } = compare({ ...a, mobile: true }, a, 'title')
  assert.deepEqual([notes[0], partial], ['Seul le premier crawl a lu la version mobile.', true])
  assert.equal(compare({ ...a, mobile: true }, { ...a, mobile: true }, 'title').partial, false)
})
