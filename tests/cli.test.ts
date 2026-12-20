import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { defaultRule } from '../src/contracts.ts'
import type { Crawl, Page } from '../src/types.ts'

const seed = 'https://example.test/?q=secret'
const product = 'https://example.test/item?id=secret'

function snapshot(status: number): Crawl {
  const home: Page = {
    url: seed,
    status: 200,
    depth: 0,
    title: 'Accueil',
    description: 'Exemple',
    h1: ['Accueil'],
    canonical: seed,
    redirect: '',
    error: '',
    noindex: false,
    contentType: 'text/html',
    links: [product],
  }
  return {
    seed,
    pages: [home, { ...home, url: product, status, depth: 1, links: [] }],
    truncated: false,
  }
}

function files(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'sillage-cli-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  let count = 0
  return (data: unknown) => {
    const path = join(folder, `audit ${count++}.json`)
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
    return path
  }
}

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.ifError(result.error)
  return result
}
test('une sortie de rapport fermée ne ressemble pas à une régression', async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'check', '--demo'])
  const done = once(child, 'close')
  child.stdout.destroy()
  const [code] = await done
  assert.equal(code, 3)
})

test('compare produit un rapport hors ligne et check distingue régression et seuil accepté', (t) => {
  const save = files(t)
  const before = save(snapshot(200))
  const after = save(snapshot(404))
  const compare = run('compare', before, after)
  assert.equal(compare.status, 0, compare.stderr)
  assert.doesNotMatch(compare.stdout, /secret/)
  const result = JSON.parse(compare.stdout)
  assert.equal(result.rows[0].change, 'new')
  assert.equal(result.verdict.status, 'fail')
  const regression = run('check', before, after)
  assert.equal(regression.status, 1, regression.stderr)
  assert.deepEqual(JSON.parse(regression.stdout), result)
  const accepted = run(
    'check',
    before,
    after,
    save({ ...defaultRule, threshold: 1 }),
    '--csv',
    '--include-query',
  )
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.ok(accepted.stdout.includes(product))
  assert.match(accepted.stdout, /"pass"/)
})

test('check retourne 2 lorsque la cible en erreur n’a pas été relue', (t) => {
  const save = files(t)
  const partial = snapshot(200)
  partial.pages.pop()
  partial.truncated = true
  const result = run('check', save(snapshot(404)), save(partial))
  assert.equal(result.status, 2, result.stderr)
  assert.equal(JSON.parse(result.stdout).verdict.status, 'unknown')
})

test('une capture, une règle ou une option invalide retourne 3 sans divulguer les données', (t) => {
  const save = files(t)
  const valid = save(snapshot(200))
  const bad = snapshot(200)
  bad.pages[1].links = ['https://other.test/?token=secret']
  for (const args of [
    [save('{"secret":'), valid],
    [valid, save(bad)],
    [valid, save({})],
    [valid, valid, save({ ...defaultRule, threshold: -1 })],
    [valid],
    ['--unknown'],
  ]) {
    const result = run('check', ...args)
    assert.equal(result.status, 3, result.stderr)
    assert.equal(result.stdout, '')
    assert.doesNotMatch(result.stderr, /secret/)
  }
})

test('les commandes de démonstration et la comparaison fonctionnent sans réseau', () => {
  const single = run('demo', 'Pages 404')
  assert.equal(single.status, 0, single.stderr)
  assert.equal(JSON.parse(single.stdout).count, 2)
  const sample = run('compare', '--demo')
  assert.equal(sample.status, 0, sample.stderr)
  const report = JSON.parse(sample.stdout)
  assert.ok(report.rows.length)
  assert.equal(report.rule.check, 'links404')
  assert.ok(report.before && report.after)
})

test('insights analyse les données de la démo et les captures 0.3 volumineuses', (t) => {
  const result = run('insights', '--demo')
  assert.equal(result.status, 0, result.stderr)
  const demo = JSON.parse(result.stdout)
  assert.equal(demo.chains.length, 1)
  assert.equal(demo.loops.length, 1)
  assert.equal(demo.duplicates.length, 1)
  assert.equal(demo.sitemap.orphans.length, 1)
  const data = snapshot(200)
  data.limit = 10000
  for (let i = 2; i < 10000; i++) {
    data.pages.push({ ...data.pages[1], url: 'https://example.test/' + i, depth: i })
  }
  const save = files(t)
  const large = save(data)
  assert.equal(run('insights', large).status, 0)
  assert.equal(run('check', large, large).status, 0)
  assert.equal(run('insights', save({ ...data, sitemap: { urls: 'no' } })).status, 3)
})
