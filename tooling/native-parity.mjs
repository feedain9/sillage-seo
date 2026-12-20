// Exécuter après cargo build --manifest-path native/Cargo.toml --release --features simulation --bin parity.
// Les durées Rust incluent le coût de la sérialisation JSON et du transport par tubes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { pending } from '../src/checkpoint.ts'
import { crawlWithTransport } from '../src/crawler.ts'
import { demo, demoBefore, fixture, previousFixture } from '../src/demo.ts'
import { nativeFrontier } from '../src/frontier.ts'
import { History } from '../src/history.ts'
import { insights } from '../src/insights.ts'

const binary = resolve(import.meta.dirname, '../native/target/release/parity')
const seed = 'https://parite.test/'
const limit = 10_000
const timings = {}
const insideRust = {}
let rustNanos = 0
async function measure(name, task) {
  const before = rustNanos
  const start = performance.now()
  const result = await task()
  timings[name] = Number((performance.now() - start).toFixed(2))
  // La file hybride fait un appel par page. Le moteur Rust actuel exécute tout le crawl en un appel.
  if (rustNanos !== before) insideRust[name] = Number(((rustNanos - before) / 1e6).toFixed(2))
  return result
}

// Une file de crawl par processus. Les appels sont séquentiels, sans multiplexage.
async function withRust(path, task) {
  const child = spawn(binary, [path], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 180_000 })
  await once(child, 'spawn')
  const done = once(child, 'close')
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = stream[Symbol.asyncIterator]()
  async function send(op, args = {}) {
    const line = JSON.stringify({ op, ...args }) + '\n'
    if (!child.stdin.write(line)) await once(child.stdin, 'drain')
    const reply = await replies.next()
    assert.ok(!reply.done, 'Le moteur Rust a fermé sa sortie pendant ' + op)
    const result = JSON.parse(reply.value)
    if (result.error) throw new Error(op + ' · ' + result.error)
    assert.ok(Object.hasOwn(result, 'ok'))
    assert.ok(Number.isSafeInteger(result.nanos) && result.nanos >= 0)
    rustNanos += result.nanos
    return result.ok
  }
  try {
    return await task(send)
  } finally {
    child.stdin.end()
    const [code] = await done
    stream.close()
    assert.equal(code, 0)
  }
}

function withHistory(file, task) {
  const history = new History(file)
  try {
    return task(history)
  } finally {
    history.close()
  }
}

function linkCounts(file, id) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return Object.fromEntries(
      db
        .prepare('SELECT kind, COUNT(*) AS n FROM audit_links WHERE audit_id=? GROUP BY kind')
        .all(id)
        .map(({ kind, n }) => [kind, n]),
    )
  } finally {
    db.close()
  }
}

async function sample(file, send) {
  const data = await demo()
  const previous = await demoBefore()
  const { seed, pages } = data
  assert.equal(pages.length, 24)
  // Compare the entire document, including robots, GEO and XML, on the same input bytes.
  for (const [expected, get] of [
    [data, fixture],
    [previous, previousFixture],
  ]) {
    const site = {}
    const args = [seed, expected.limit, { javascript: false, sitemap: expected.sitemap.url }]
    await crawlWithTransport(seed, async (url, signal) => (site[url] = await get(url, signal)), {
      limit: args[1],
      sitemap: args[2].sitemap,
    })
    const actual = await send('scan', { args, site })
    assert.deepEqual({ ...actual, created: expected.created }, expected)
  }
  const queue = await nativeFrontier(
    (data) => send('frontier', { data }),
    { seed, limit: data.limit, queue: [{ url: seed, depth: 0 }], done: 0, spent: 0, sitemap: true },
    new Set([seed]),
    (url) => new URL(url).origin === new URL(seed).origin,
  )
  // Rejouer les liens et redirections de la démo avant les URL du sitemap.
  for (const page of pages) {
    if (!queue.next) await queue.sitemap(data.sitemap.urls)
    assert.deepEqual(queue.next, { url: page.url, depth: page.depth })
    const { keep, limited } = await queue.page(page, Infinity)
    assert.equal(keep, page.links.length)
    assert.equal(limited, false)
  }
  assert.equal(queue.next, null)
  for (const crawl of [previous, data]) {
    assert.deepEqual(await send('insights', { data: crawl }), insights(crawl))
  }

  // Lecture seule d'une base créée par Node. Aucun octet de la base ne change.
  const first = withHistory(file, (h) => h.archive(previous))
  const bytes = await readFile(file)
  const entries = withHistory(file, (h) => h.list().map((row) => ({ ...row })))
  assert.deepEqual(await send('importList'), entries)
  assert.deepEqual(await send('importRead', { id: first }), previous)
  assert.ok(bytes.equals(await readFile(file)))
  assert.equal(await send('archive', { data: previous }), first)
  const id = await send('archive', { data })
  assert.notEqual(id, first)
  assert.deepEqual(
    withHistory(file, (h) => h.read(id)),
    data,
  )
  assert.equal(
    withHistory(file, (h) => h.archive(data)),
    id,
  )
  assert.deepEqual(linkCounts(file, id), {
    navigation: pages.reduce((n, page) => n + page.links.length, 0),
    redirect: pages.filter((page) => page.redirect).length,
  })
  assert.equal(await send('baseline', { seed, before: id }), first)
  assert.equal(await send('baseline', { seed, before: id, javascript: true }), null)
  await send('remove', { id: first })
  assert.deepEqual(
    await send('list'),
    withHistory(file, (h) => h.list().map((row) => ({ ...row }))),
  )
  assert.deepEqual(linkCounts(file, first), {})
  assert.equal(await send('baseline', { seed, before: id }), null)
}

// Arbre binaire de 10 000 pages HTML, sans HTTP, DNS ni accès aux profils.
async function transport(url) {
  if (url === seed + 'robots.txt') return { status: 404 }
  const i = Number(url.slice(seed.length) || 1)
  const links = [2 * i, 2 * i + 1]
    .filter((n) => n <= limit)
    .map((n) => '<a href="/' + n + '">Suite</a>')
    .join('')
  return {
    status: 200,
    body: '<title>Page ' + i + '</title><h1>Article ' + i + '</h1><a href="/">Accueil</a>' + links,
  }
}

async function resume(file, checkpoint, send) {
  const controller = new AbortController()
  let count = 0
  await assert.rejects(
    crawlWithTransport(seed, transport, {
      limit: 20,
      checkpoint,
      signal: controller.signal,
      onPage: () => {
        if (++count === 7) controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(pending(checkpoint).total, 7)
  const result = await send('scan', { checkpoint: true })
  const reference = await crawlWithTransport(seed, transport, { limit: 20 })
  assert.deepEqual({ ...result, created: reference.created }, reference)
  assert.deepEqual(result.reasons, ['limit'])
  // The same checkpoint can also be started in Rust and resumed in Node.
  await rm(checkpoint)
  const partial = await send('scan', {
    args: [seed, 20, { javascript: false }],
    checkpoint: true,
    pause: 7,
  })
  assert.equal(partial.total, 7)
  assert.deepEqual(pending(checkpoint), partial)
  const finished = await crawlWithTransport(seed, transport, { limit: 20, checkpoint })
  assert.deepEqual({ ...finished, created: reference.created }, reference)
  // Ici Rust crée le schéma SQLite de zéro, puis Node rouvre l’audit partiel.
  const id = await send('archive', { data: result })
  assert.deepEqual(
    withHistory(file, (h) => h.read(id)),
    result,
  )
}

async function volume(file, send) {
  const node = await measure('crawlNode', () => crawlWithTransport(seed, transport, { limit }))
  const rust = await measure('crawlRustFrontier', () =>
    crawlWithTransport(seed, transport, {
      limit,
      frontier: (data) => send('frontier', { data }),
    }),
  )
  assert.equal(node.pages.length, limit)
  assert.equal(node.truncated, false)
  assert.deepEqual({ ...rust, created: node.created }, node)
  const current = await measure('crawlRust', () =>
    send('scan', { args: [seed, limit, { javascript: false }] }),
  )
  assert.equal(current.pages.length, limit)
  for (const [index, page] of current.pages.entries()) assert.deepEqual(page, node.pages[index])
  assert.deepEqual({ ...current, pages: [], created: node.created }, { ...node, pages: [] })
  const report = await measure('insightsNode', () => insights(node))
  assert.equal(report.links, 2 * limit - 1)
  assert.equal(report.hashed, limit)
  const native = await measure('insightsRust', () => send('insights', { data: node }))
  assert.deepEqual(native, report)

  // Alterner les lecteurs et les rédacteurs sur une même base.
  const first = await measure('archiveNode', () => withHistory(file, (h) => h.archive(node)))
  const read = await measure('readRust', () => send('read', { id: first }))
  assert.deepEqual(read, node)
  const data = { ...rust, created: new Date(Date.parse(node.created) + 1000).toISOString() }
  const second = await measure('archiveRust', () => send('archive', { data }))
  assert.notEqual(second, first)
  const restored = await measure('readNode', () => withHistory(file, (h) => h.read(second)))
  assert.deepEqual(restored, data)
  assert.deepEqual(linkCounts(file, first), linkCounts(file, second))
  assert.deepEqual(linkCounts(file, second), { navigation: report.links })
  assert.deepEqual(await send('read', { id: second }), restored)
  return { pages: node.pages.length, links: report.links }
}

const dir = await mkdtemp(join(tmpdir(), 'sillage-parity-'))
try {
  const sampleFile = join(dir, 'demo.sqlite')
  const resumeFile = join(dir, 'resume.sqlite')
  const volumeFile = join(dir, 'volume.sqlite')
  await withRust(sampleFile, (send) => sample(sampleFile, send))
  await withRust(resumeFile, (send) => resume(resumeFile, join(dir, 'resume.pending.sqlite'), send))
  const totals = await withRust(volumeFile, (send) => volume(volumeFile, send))
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        transport: 'offline',
        demoPages: 24,
        resumedAt: 7,
        ...totals,
        millisecondsIncludingIPC: timings,
        millisecondsInsideRust: insideRust,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
