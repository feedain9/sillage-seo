import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crawlWithTransport } from '../src/crawler.ts'
import { pending } from '../src/checkpoint.ts'
import { History } from '../src/history.ts'
import { insights } from '../src/insights.ts'

// Offline binary tree. Every page links to the homepage and up to two children.
// Each run commits each page to SQLite, stops halfway, then reopens the checkpoint.
const seed = 'https://benchmark.test/'
const seconds = (ms) => Number((ms / 1000).toFixed(3))
async function measure(limit) {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-bench-'))
  const checkpoint = join(dir, 'pending.sqlite')
  const seen = new Set()
  let robotRequests = 0
  async function transport(url) {
    if (url === seed + 'robots.txt') {
      robotRequests++
      return { status: 404 }
    }
    const n = Number(url.slice(seed.length) || 1)
    if (seen.has(n)) throw new Error('URL en double')
    seen.add(n)
    const children = [2 * n, 2 * n + 1].filter((child) => child <= limit)
    const anchors = children.map((child) => '<a href="/' + child + '">Suite</a>').join('')
    const body =
      '<title>Page ' +
      n +
      '</title><h1>Article ' +
      n +
      '</h1><p>Texte à explorer.</p><a href="/">Accueil</a>' +
      anchors
    return { status: 200, body }
  }
  try {
    const controller = new AbortController()
    const begin = performance.now()
    await assert.rejects(
      crawlWithTransport(seed, transport, {
        limit,
        checkpoint,
        signal: controller.signal,
        onPage: () => {
          if (seen.size === limit / 2) controller.abort()
        },
      }),
      { name: 'AbortError' },
    )
    const split = performance.now()
    const saved = pending(checkpoint)
    assert.equal(saved.total, limit / 2)
    const data = await crawlWithTransport(seed, transport, { limit, checkpoint })
    const end = performance.now()
    assert.equal(data.pages.length, limit)
    assert.equal(data.truncated, false)
    assert.equal(seen.size, limit)
    assert.equal(robotRequests, 2)
    assert.equal(pending(checkpoint).total, limit)
    assert.ok(data.pages.every((page, i) => page.url === seed + (i ? i + 1 : '') && page.contentHash))

    // Measure final indexing separately and reopen the database to read the saved audit.
    const database = join(dir, 'history.sqlite')
    const writer = new History(database)
    let id, saveMs
    try {
      const start = performance.now()
      id = writer.save(data)
      saveMs = performance.now() - start
    } finally {
      writer.close()
    }
    const reader = new History(database)
    let restored, readMs
    try {
      const start = performance.now()
      restored = reader.read(id)
      readMs = performance.now() - start
    } finally {
      reader.close()
    }
    const analysis = performance.now()
    const report = insights(restored)
    const finish = performance.now()
    const peakProcessRssKiB = process.resourceUsage().maxRSS
    assert.deepEqual(restored, data)
    assert.equal(report.links, 2 * limit - 1)
    assert.equal(report.hashed, limit)
    assert.equal(report.duplicates.length, 0)
    return {
      pages: limit,
      links: report.links,
      resumedAt: saved.total,
      firstHalfSeconds: seconds(split - begin),
      resumeAndFinishSeconds: seconds(end - split),
      crawlSeconds: seconds(end - begin),
      saveSeconds: seconds(saveMs),
      readSeconds: seconds(readMs),
      insightsSeconds: seconds(finish - analysis),
      totalSeconds: seconds(finish - begin),
      checkpointBytes: statSync(checkpoint).size,
      historyBytes: statSync(database).size,
      peakProcessRssKiB,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const results = []
for (const limit of [1000, 10_000]) results.push(await measure(limit))
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      transport: 'offline',
      results,
    },
    null,
    2,
  ),
)
