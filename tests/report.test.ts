import assert from 'node:assert/strict'
import test from 'node:test'
import { parse } from 'parse5'
import { demo } from '../src/demo.ts'
import {
  defaultReportOptions as defaults,
  reportHtml,
  reportModel,
  validateReportOptions,
} from '../src/report.ts'

test('report options require the exact schema and bounded plain values', () => {
  validateReportOptions(defaults)
  assert.throws(() => validateReportOptions({}))
  assert.throws(() => validateReportOptions(null))
  assert.throws(() => validateReportOptions([]))
  for (const bad of [
    { sections: [] },
    { sections: ['geo', 'geo'] },
    { sections: ['new'] },
    { sections: ['__proto__'] },
    { sections: [,] },
    { priority: 'constructor' },
    { priority: 'urgent' },
    { agency: 7 },
    { agency: 'A'.repeat(101) },
    { agency: 'ab\nc' },
    { client: '\u202edirection' },
    { filter: 'f'.repeat(257) },
    { limit: 0 },
    { limit: 501 },
    { limit: 3.1 },
    { limit: NaN },
    { redact: 'false' },
    { custom: true },
  ])
    assert.throws(() => validateReportOptions({ ...defaults, ...bad }))
})

test('standalone document escapes labels and capture metadata, never emits executable content or raw SEO fields', async () => {
  const data = await demo()
  const payload = '</title><script>alert(1)</script><img src="https://attacker.test">'
  data.rulesVersion = payload
  data.seed += '?token=secret#frag'
  data.pages[0].title = 'Secret title'
  data.pages[0].description = 'Secret description'
  data.pages[0].url = data.seed
  const html = reportHtml(data, { ...defaults, agency: 'Atelier & Co', client: payload })
  assert.match(html, /Atelier &amp; Co/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /default-src 'none'/)
  assert.doesNotMatch(
    html,
    /token|secret|#frag|Secret (title|description)|<script|<img|<base|@import|url\(/i,
  )
  const document = parse(html)
  const htmlElement = document.childNodes.find((n) => 'tagName' in n && n.tagName === 'html')
  assert.ok(htmlElement)
  const raw = reportHtml(data, { ...defaults, redact: false })
  assert.match(raw, /token=secret/)
  assert.doesNotMatch(raw, /#frag/)
})

test('filters preserve the full link graph, original selection for the inspector and exact priority', async () => {
  const data = await demo()
  const model = reportModel(data, { ...defaults, filter: '/COLLECTION', priority: 'high' })
  assert.equal(model.total, 1)
  assert.equal(model.rows[0].url, data.seed + 'collection')
  assert.equal(data.pages[model.rows[0].position].url, model.rows[0].url)
  assert.deepEqual(model.rows[0].labels, ['Lien vers une erreur HTTP'])
  assert.equal(model.actions.length, 1)
  assert.equal(model.geo?.summary.total, 1)
  assert.equal(model.summary?.[0][1], 1)
  assert.equal(reportModel(data, { ...defaults, filter: '/not-there' }).total, 0)
})

test('only enabled sections appear and the plan matches the bounded URL selection', async () => {
  const data = await demo()
  const seo = reportHtml(data, { ...defaults, sections: ['seo'] })
  assert.match(seo, /Constats SEO par URL/)
  assert.doesNotMatch(seo, /Plan d’action|Synthèse|JSON-LD|GPTBot|Audit GEO/)
  const geo = reportHtml(data, { ...defaults, sections: ['geo'] })
  assert.match(geo, /OAI-SearchBot/)
  assert.match(geo, /Syntaxe JSON-LD incorrecte/)
  assert.doesNotMatch(geo, /Lien vers une erreur HTTP|Description absente|Plan d’action/)
  const summary = reportHtml(data, { ...defaults, sections: ['summary'] })
  assert.match(summary, /Synthèse/)
  assert.doesNotMatch(summary, /Plan d’action|Audit GEO|Constats SEO|\/atelier/)
  const only = reportHtml(data, { ...defaults, sections: ['actions'], filter: '/le-bois' })
  assert.match(only, /Corriger les erreurs JSON/)
  assert.doesNotMatch(only, /Audit GEO|Synthèse|Constats SEO/)
  const limited = reportModel(data, { ...defaults, limit: 1 })
  assert.equal(limited.rows.length, 1)
  assert.equal(limited.rows[0].priority, 'high')
  assert.deepEqual(
    limited.actions.map(([action]) => action),
    limited.rows[0].actions,
  )
  assert.equal(limited.total, 24)
})

test('partial capture, absent GEO and collisions after query removal stay explicit', async () => {
  const data = await demo()
  data.truncated = true
  data.reasons = ['limit']
  data.rulesVersion = '0.3'
  data.pages = data.pages
    .slice(0, 2)
    .map((page, n) => ({ ...page, geo: undefined, url: data.seed + 'item?private=' + n }))
  const options = { ...defaults, filter: 'item?private=' }
  const html = reportHtml(data, options)
  assert.match(html, /Crawl partiel · limite d’URL atteinte/)
  assert.match(html, /Signaux GEO inconnus/)
  assert.doesNotMatch(html, /private|OAI-SearchBot/)
  assert.doesNotMatch(JSON.stringify(reportModel(data, options)), /private/)
  const rows = reportModel(data, options).rows
  assert.equal(rows.length, 2)
  assert.equal(rows[0].url, rows[1].url)
  assert.notEqual(rows[0].position, rows[1].position)
})
