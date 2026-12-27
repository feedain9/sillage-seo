import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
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

test('crawl --server lit le serveur local et nomme les pages d’après le site', async (t) => {
  const server = createServer((req, res) => {
    if (req.url !== '/') return res.writeHead(404).end()
    res.setHeader('Content-Type', 'text/html')
    res.end('<!doctype html><title>Accueil</title><a href="/absente">Suite</a>')
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  t.after(() => server.close())
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`
  const crawl = async (...args: string[]) => {
    const child = spawn(process.execPath, [
      join(import.meta.dirname, '../src/cli.ts'),
      ...['crawl', ...args],
    ])
    const output = { stdout: '', stderr: '' }
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output.stdout += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk) => (output.stderr += chunk))
    const [code] = await once(child, 'close')
    return { code, ...output }
  }
  const [served, alone, refused] = await Promise.all([
    crawl('https://exemple.test', '5', '--server', origin.slice('http://'.length)),
    crawl(origin.slice('http://'.length), '5', 'Pages 404'),
    crawl('https://exemple.test', '5', '--server', origin + '/fr'),
  ])
  const data = JSON.parse(served.stdout) as Crawl
  assert.deepEqual(data.server, { origin, network: 'local' })
  assert.deepEqual(
    data.pages.map((page) => [page.url, page.status]),
    [
      ['https://exemple.test/', 200],
      ['https://exemple.test/absente', 404],
    ],
  )
  // La capture va dans stdout. Ses limites restent lisibles à côté.
  assert.match(served.stderr, /Pages lues sur le serveur local localhost:\d+\./)
  assert.match(alone.stdout, new RegExp(origin + '/absente'))
  assert.deepEqual([refused.code, refused.stdout], [1, ''])
  assert.match(refused.stderr, /sans chemin/)
})

test('une visite suspendue reprend au même endroit, même si la page de départ a changé', async (t) => {
  let canonical = '<link rel="canonical" href="https://exemple.test/">'
  let child: ReturnType<typeof spawn> | undefined
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url!)
    if (req.url === '/robots.txt') return res.writeHead(404).end()
    // La première visite s’arrête sur cette page.
    if (req.url === '/b' && canonical) return child!.kill('SIGINT')
    res.setHeader('Content-Type', 'text/html')
    res.end(`<title>Page</title>${canonical}<a href="/a">A</a><a href="/b">B</a>`)
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`
  const checkpoint = files(t)('') + '.sqlite'
  const crawl = async (...args: string[]) => {
    const cli = join(import.meta.dirname, '../src/cli.ts')
    child = spawn(process.execPath, [cli, 'crawl', ...args, '--checkpoint', checkpoint])
    let stdout = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
    child.stderr!.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))
    const [code] = await once(child, 'close')
    return { code, stdout, stderr }
  }
  assert.match((await crawl(origin, '5')).stderr, /Crawl suspendu/)
  canonical = ''
  // Le site lui-même est une autre demande que le serveur qui répond à sa place.
  assert.match((await crawl('https://exemple.test', '5')).stderr, /doivent correspondre/)
  requests.length = 0
  const { code, stdout } = await crawl(origin, '5')
  assert.equal(code, 0)
  const data = JSON.parse(stdout) as Crawl
  assert.deepEqual(
    data.pages.map((page) => page.url),
    ['/', '/a', '/b'].map((path) => 'https://exemple.test' + path),
  )
  assert.deepEqual(requests, ['/robots.txt', '/b'])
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
