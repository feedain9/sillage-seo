import assert from 'node:assert/strict'
import test from 'node:test'
import { parse } from 'parse5'
import { demo } from '../src/demo.ts'
import type { OwnRule } from '../src/own-rules.ts'
import {
  defaultReportOptions as defaults,
  reportHtml,
  reportModel,
  validateReportOptions,
} from '../src/report.ts'
import { technicalAudit } from '../src/technical-audit.ts'
import { ignore, mark, untouched, withRule, type Triage } from '../src/triage.ts'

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
  // Le lecteur du rapport sait ce que la visite a laissé de côté, sans la valeur d’un paramètre.
  const scope = { exclude: ['/archives/', '/*?private=secret'], ignore: ['utm_*'] }
  const reduced = reportModel({ ...data, scope, mobile: true }, options)
  assert.equal(reduced.notes, 'Sans /archives/ et /*?…. Paramètres ignorés · utm_*.')
  assert.match(reduced.mode, / · Version mobile$/)
})

test('a report leaves out what is ignored, says how many, and adds the own controls', async () => {
  const data = await demo()
  const plain = reportModel(data, defaults)
  const labels = (triage: Triage, options = defaults) =>
    reportModel(data, options, triage).rows.flatMap((row) => row.labels)
  const count = (list: string[], label: string) => list.filter((item) => item === label).length
  const before = labels(untouched)
  const found = count(before, 'Lien vers une erreur HTTP')
  assert.ok(found > 0)
  assert.doesNotMatch(plain.scope, /ignorés/)
  // Une correction annoncée ne change pas le rapport.
  assert.deepEqual(reportModel(data, defaults, mark(untouched, { code: 'broken_link' })), plain)

  const calm = ignore(untouched, { code: 'broken_link' })
  assert.equal(count(labels(calm), 'Lien vers une erreur HTTP'), 0)
  assert.equal(labels(calm).length, before.length - found)
  assert.match(reportModel(data, defaults, calm).scope, new RegExp(`Constats ignorés · ${found}$`))
  // Ce que le rapport n’aurait pas montré ne se compte pas.
  assert.doesNotMatch(reportModel(data, { ...defaults, priority: 'low' }, calm).scope, /ignorés/)
  assert.doesNotMatch(reportModel(data, { ...defaults, filter: '/absente' }, calm).scope, /ignorés/)

  // Un lien écarté ne revient pas parce que la page en a un autre, jamais vérifié.
  const { findings } = technicalAudit(data)
  const link = findings.find(({ code }) => code === 'broken_link')!
  const others = findings.filter(({ code, url }) => code === 'broken_link' && url === link.url)
  const longer = (links: string[]) => [...links, data.seed + 'jamais-lue']
  const cut = {
    ...data,
    truncated: true,
    pages: data.pages.map((page) =>
      page.url === link.url ? { ...page, links: longer(page.links) } : page,
    ),
  }
  const aside = others.reduce(
    (sum, { code, target }) => ignore(sum, { code, url: link.url, target }),
    untouched,
  )
  assert.equal(technicalAudit(cut, aside).state('broken_link', link.url), 'unknown')
  const listed = (triage: Triage) =>
    reportModel(cut, defaults, triage)
      .rows.filter((row) => row.labels.includes('Lien vers une erreur HTTP'))
      .map((row) => cut.pages[row.position].url)
  assert.ok(listed(untouched).includes(link.url))
  assert.ok(!listed(aside).includes(link.url))
  assert.match(reportModel(cut, defaults, aside).scope, /Constats ignorés · 1$/)

  // Ignorer les erreurs du serveur garde les pages introuvables.
  const gone = data.pages.filter((page) => (page.status ?? 0) >= 400)
  assert.ok(gone.length > 1)
  const down = data.pages.map((page) => (page === gone[0] ? { ...page, status: 503 } : page))
  const errors = (code: string) =>
    reportModel({ ...data, pages: down }, defaults, ignore(untouched, { code }))
      .rows.filter((row) => row.labels.includes('Erreur HTTP'))
      .map((row) => row.status)
  assert.ok(!errors('http_5xx').includes(503))
  assert.equal(errors('http_5xx').length, gone.length - 1)
  assert.deepEqual(errors('http_4xx'), [503])

  // Une page entière part avec ses constats sans équivalent dans l’audit technique.
  const moved = data.pages.find((page) => page.redirect)!
  const spared = reportModel(data, defaults, ignore(untouched, { url: moved.url }))
  const row = spared.rows.find((row) => data.pages[row.position].url === moved.url)
  assert.deepEqual(row?.labels, [])

  const own: OwnRule = {
    code: 'own_1',
    title: 'Marque <b>absente</b>',
    severity: 'error',
    field: 'title',
    test: 'lacks',
    value: 'introuvable',
    fix: 'Ajouter la marque & le lieu.',
  }
  const mine = withRule(untouched, own)
  const pages = count(labels(mine), own.title)
  assert.ok(pages > 10)
  assert.equal(reportModel(data, defaults, mine).rows[0].priority, 'high')
  const html = reportHtml(data, { ...defaults, limit: 500 }, mine)
  assert.match(html, /Marque &lt;b&gt;absente&lt;\/b&gt;/)
  assert.match(html, /Ajouter la marque &amp; le lieu\./)
  assert.doesNotMatch(html, /<b>/)
  const hidden = reportModel(data, defaults, ignore(mine, { code: 'own_1' }))
  assert.match(hidden.scope, new RegExp(`Constats ignorés · ${pages}$`))
  // Le contenu GEO seul ne parle pas des contrôles de la personne.
  assert.equal(count(labels(mine, { ...defaults, sections: ['geo'] }), own.title), 0)
})
