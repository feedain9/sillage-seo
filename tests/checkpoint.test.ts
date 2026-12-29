import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { pending } from '../src/checkpoint.ts'
import { crawlWithTransport, type Transport } from '../src/crawler.ts'
import { isCrawl } from '../src/snapshot.ts'
import type { Server } from '../src/types.ts'

const seed = 'https://reprise.test/'
const robots = seed + 'robots.txt'
const sitemap = seed + 'plan.xml'
function pathFor(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-resume-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'crawl.sqlite')
}

const site: Transport = async (url) => {
  if (url === robots) return { status: 404 }
  if (url === seed) return { status: 200, body: '<a href="/page"></a><a href="/article"></a>' }
  if (url === seed + 'page') return { status: 301, headers: { location: '/final' } }
  if (url === sitemap)
    return {
      status: 200,
      body:
        '<urlset><url><loc>' +
        seed +
        'orpheline</loc></url><url><loc>' +
        seed +
        'suite</loc></url></urlset>',
    }
  return { status: 200, body: '<p>Corps</p>' }
}

async function suspend(checkpoint: string) {
  const controller = new AbortController()
  await assert.rejects(
    crawlWithTransport(seed, site, {
      checkpoint,
      signal: controller.signal,
      onPage: () => controller.abort(),
    }),
    { name: 'AbortError' },
  )
}

test('reads only existing checkpoints and resumes from committed pages with a fresh robots policy', async (t) => {
  const checkpoint = pathFor(t)
  assert.equal(pending(checkpoint), null)
  assert.equal(existsSync(checkpoint), false)
  await suspend(checkpoint)
  assert.deepEqual(pending(checkpoint), { seed, limit: 20, javascript: false, total: 1 })
  const calls: string[] = []
  const seen: string[] = []
  const result = await crawlWithTransport(
    seed,
    (url, signal) => {
      calls.push(url)
      return url === robots
        ? Promise.resolve({ status: 200, body: 'User-agent: *\nDisallow: /article' })
        : site(url, signal)
    },
    { checkpoint, onPage: (p) => seen.push(p.url) },
  )
  assert.deepEqual(calls, [robots, seed + 'page', seed + 'final'])
  assert.deepEqual(
    seen,
    ['page', 'article', 'final'].map((p) => seed + p),
  )
  assert.deepEqual(
    result.pages.map((p) => [p.depth, p.status, p.error]),
    [
      [0, 200, ''],
      [1, 301, ''],
      [1, null, 'robots'],
      [2, 200, ''],
    ],
  )
  assert.equal(pending(checkpoint)?.total, 4)
  assert.deepEqual(
    await crawlWithTransport(
      seed,
      async (url) => {
        calls.push(url)
        throw new Error('Already complete')
      },
      { checkpoint },
    ),
    result,
  )
  assert.equal(calls.length, 3)
})

test('la visite d’un serveur reprend sur ce serveur, sans relire ses premières pages', async (t) => {
  const checkpoint = pathFor(t)
  const server: Server = { origin: 'http://localhost:3000', network: 'local', declared: true }
  const calls: string[] = []
  const local: Transport = (url, signal) => {
    calls.push(url)
    return site(url.replace(server.origin + '/', seed), signal)
  }
  const controller = new AbortController()
  await assert.rejects(
    crawlWithTransport(seed, local, {
      server,
      checkpoint,
      signal: controller.signal,
      onPage: () => controller.abort(),
    }),
    { name: 'AbortError' },
  )
  const saved = pending(checkpoint)
  assert.deepEqual(saved, { seed, limit: 20, javascript: false, server, total: 1 })
  // Le site en ligne ou un autre port ne terminent pas cette visite.
  for (const other of [undefined, { ...server, origin: 'http://localhost:4000' }])
    await assert.rejects(
      crawlWithTransport(seed, local, { server: other, checkpoint }),
      /doivent correspondre/,
    )
  calls.length = 0
  const data = await crawlWithTransport(seed, local, { server: saved?.server, checkpoint })
  assert.deepEqual(data.server, server)
  assert.deepEqual(
    data.pages.map((page) => page.url),
    ['', 'page', 'article', 'final'].map((path) => seed + path),
  )
  assert.deepEqual(
    calls,
    ['robots.txt', 'page', 'article', 'final'].map((path) => server.origin + '/' + path),
  )
})

test('parameter changes and an altered frontier cannot trigger requests on resume', async (t) => {
  const checkpoint = pathFor(t)
  await suspend(checkpoint)
  const calls: string[] = []
  const transport: Transport = async (url) => {
    calls.push(url)
    return { status: 404 }
  }
  for (const options of [{ limit: 30 }, { sitemap }, { render: async () => '' }]) {
    await assert.rejects(crawlWithTransport(seed, transport, { checkpoint, ...options }), /paramètres/)
  }
  await assert.rejects(crawlWithTransport(seed + 'other', transport, { checkpoint }), /paramètres/)
  const db = new DatabaseSync(checkpoint)
  try {
    db.prepare('UPDATE queue SET url=? WHERE id=2').run('https://outside.test/foreign')
  } finally {
    db.close()
  }
  await assert.rejects(crawlWithTransport(seed, transport, { checkpoint }), /invalide/)
  assert.deepEqual(calls, [])
})

test('une reprise garde le début de la visite, sans l’inventer pour un ancien crawl', async (t) => {
  for (const known of [true, false]) {
    const checkpoint = pathFor(t)
    await suspend(checkpoint)
    const db = new DatabaseSync(checkpoint)
    const { started } = db.prepare('SELECT started FROM session').get()!
    assert.equal(typeof started, 'string')
    if (!known) db.exec('ALTER TABLE session DROP COLUMN started')
    db.close()
    await new Promise((next) => setTimeout(next, 5))
    const data = await crawlWithTransport(seed, site, { checkpoint })
    assert.equal(data.started, known ? started : undefined)
    assert.equal('started' in data, known)
    assert.ok(data.created! > String(started))
    // Relire une visite finie rend les mêmes dates.
    const again = await crawlWithTransport(seed, site, { checkpoint })
    assert.deepEqual([again.started, again.created], [data.started, data.created])
    assert.ok(isCrawl(data))
    assert.ok(!isCrawl({ ...data, started: 'hier' }))
  }
})

test('un crawl commencé par une autre version reste visible, sans pouvoir reprendre', async (t) => {
  const checkpoint = pathFor(t)
  await suspend(checkpoint)
  const db = new DatabaseSync(checkpoint)
  try {
    db.exec("UPDATE session SET version='0.4'")
  } finally {
    db.close()
  }
  // La fenêtre a besoin de ces données pour proposer sa suppression.
  assert.deepEqual(pending(checkpoint), {
    seed,
    limit: 20,
    javascript: false,
    total: 1,
    outdated: true,
  })
  const transport: Transport = async () => assert.fail('requête envoyée')
  await assert.rejects(crawlWithTransport(seed, transport, { checkpoint }), /Supprime-le/)
})

test('an aborted renderer or failed initial request leaves the current page retryable', async (t) => {
  const checkpoint = pathFor(t)
  const controller = new AbortController()
  const render = async (_url: string, html: string) => html
  const failed = await crawlWithTransport(
    seed,
    async (url) => {
      if (url === robots) return { status: 404 }
      throw new Error('DNS')
    },
    { checkpoint, render },
  )
  assert.equal(failed.pages[0].error, 'fetch')
  assert.equal(pending(checkpoint)?.total, 0)
  await assert.rejects(
    crawlWithTransport(seed, site, {
      checkpoint,
      signal: controller.signal,
      render: async () => {
        controller.abort()
        return ''
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(pending(checkpoint)?.total, 0)
  const data = await crawlWithTransport(seed, site, { checkpoint, render })
  assert.equal(data.pages.length, 4)
  assert.equal(data.javascript, true)
  assert.deepEqual(data.reasons, [])
})

test('preserves sitemap and pending jobs after the natural crawl without reloading the XML', async (t) => {
  const checkpoint = pathFor(t)
  const controller = new AbortController()
  const options = { checkpoint, sitemap, limit: 10_000 }
  await assert.rejects(
    crawlWithTransport(seed, site, {
      ...options,
      signal: controller.signal,
      onPage: (page) => {
        if (page.url === seed + 'orpheline') controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(pending(checkpoint), { seed, sitemap, limit: 10_000, javascript: false, total: 5 })
  const calls: string[] = []
  const resumed = await crawlWithTransport(
    seed,
    (url, signal) => {
      calls.push(url)
      return site(url, signal)
    },
    options,
  )
  assert.deepEqual(calls, [robots, seed + 'suite'])
  assert.equal(resumed.pages.length, 6)
  assert.deepEqual(resumed.sitemap?.urls, [seed + 'orpheline', seed + 'suite'])
  assert.equal(resumed.truncated, false)
})

test('a process crash immediately after onPage preserves exactly that committed frontier', (t) => {
  const checkpoint = pathFor(t)
  const module = new URL('../src/crawler.ts', import.meta.url)
  // Exit without unwinding the crawler or running its finally/close.
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import {crawlWithTransport} from ${JSON.stringify(module.href)}
    await crawlWithTransport(${JSON.stringify(seed)}, async url => url.endsWith('/robots.txt')
      ? {status:404} : {status:200,body:'<a href="/crash"></a>'},
      {checkpoint: process.argv[1], onPage:()=>process.exit(77)})
  `,
      checkpoint,
    ],
    { encoding: 'utf8', timeout: 10_000 },
  )
  assert.equal(child.status, 77, child.stderr)
  assert.equal(pending(checkpoint)?.total, 1)
  const calls: string[] = []
  return crawlWithTransport(
    seed,
    (url, signal) => {
      calls.push(url)
      return site(url, signal)
    },
    { checkpoint },
  ).then((data) => {
    assert.deepEqual(calls, [robots, seed + 'crash'])
    assert.equal(data.pages.length, 2)
    assert.equal(data.pages[1].depth, 1)
  })
})
