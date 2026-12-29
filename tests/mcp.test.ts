import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import { createMcpServer } from '../src/mcp.ts'
import { auditRules } from '../src/technical-audit.ts'
import { triagePath, writeTriage } from '../src/triage-store.ts'
import { ignore, untouched } from '../src/triage.ts'
import { call, directory, memory, reject, stdio } from './mcp-client.ts'

test('MCP stdio réel · négociation, découverte et interrogation des treize outils hors ligne', async (t) => {
  const client = await stdio(t, [])
  assert.equal(client.getServerVersion()?.name, 'sillage')
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'audit_changes',
    'audit_findings',
    'audit_overview',
    'audit_rules',
    'audit_summary',
    'compare_runs',
    'get_links',
    'get_page',
    'link_ideas',
    'list_issues',
    'list_pages',
    'page_changes',
    'site_insights',
  ])
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint && !tool.annotations.openWorldHint))
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.source, 'demo')
  assert.equal(summary.pages, 24)
  assert.equal(summary.links, 41)
  const pages = await call(client, 'list_pages', {
    filters: ['description'],
    status: [200],
    minDepth: 2,
    limit: 1,
  })
  assert.equal(pages.total, 2)
  assert.equal(pages.nextOffset, 1)
  const page = await call(client, 'get_page', { page: '/lampe-iris' })
  assert.match(JSON.stringify(page), /Rétablis la page/)
  assert.equal((await call(client, 'get_links', { targetStatus: 404 })).total, 4)
  assert.match(JSON.stringify(await call(client, 'list_issues')), /"code":"incoming404"/)
  assert.equal((await call(client, 'site_insights', { section: 'loops' })).total, 1)
  const ideas = await call(client, 'link_ideas')
  assert.deepEqual([ideas.total, ideas.ranked, ideas.notes], [2, 15, undefined])
  const bench = await call(client, 'link_ideas', { page: '/banc-aube', limit: 2 })
  assert.deepEqual([bench.total, bench.nextOffset], [3, 2])
  assert.match(
    JSON.stringify(bench.rows),
    /"url":"[^"]+collection","status":200,"words":"Banc Aube","times":1/,
  )
  const diff = await call(client, 'compare_runs', { change: 'new' })
  assert.equal(diff.total, 2)
  assert.deepEqual(diff.verdict, { status: 'fail', count: 2, threshold: 0 })
  await reject(client, 'crawl_site', { url: demoSeed })
  await reject(client, 'list_pages', { limit: 51 })
  await reject(client, 'list_pages', { status: [1000] })
  await reject(client, 'list_pages', { filters: ['__proto__'] })
  await reject(client, 'audit_summary', { path: 'other.json' })
  await reject(client, 'get_page', { page: 'file:///etc/hosts' })
  await reject(client, 'get_links', { page: 'p2', command: 'echo hello' })
  await reject(client, 'link_ideas', { page: '/absente' })
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
})

test('MCP stdio · capture explicite masquée, référence seulement si fournie', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'après test.json')
  const old = join(dir, 'avant.json')
  const example = await demo()
  example.pages[0].canonical = demoSeed + '?private=original'
  const bench = demoSeed + 'banc-aube'
  writeFileSync(path, JSON.stringify(example).replaceAll(bench, bench + '?private=original'))
  writeFileSync(old, JSON.stringify(await demoBefore()))
  const masked = await stdio(t, ['--snapshot', path])
  assert.equal((await call(masked, 'audit_summary')).beforeAvailable, false)
  assert.doesNotMatch(JSON.stringify(await call(masked, 'get_page', { page: 'p1' })), /original/)
  const [idea] = (await call(masked, 'link_ideas')).rows as { id: string; ideas: number }[]
  assert.equal(idea.ideas, 3)
  for (const args of [{}, { page: idea.id }])
    assert.doesNotMatch(JSON.stringify(await call(masked, 'link_ideas', args)), /original/)
  await reject(masked, 'compare_runs')
  await reject(masked, 'compare_runs', { before: old })
  const visible = await stdio(t, ['--snapshot', path, '--before', old, '--include-query'])
  assert.match(JSON.stringify(await call(visible, 'get_page', { page: 'p1' })), /original/)
  assert.match(JSON.stringify(await call(visible, 'link_ideas')), /original/)
  assert.equal((await call(visible, 'compare_runs', { check: 'title', change: 'new' })).total, 1)
})

test('MCP stdio · deux captures SQLite anciennes, sans migration ni accès à un autre identifiant', async (t) => {
  const path = join(directory(t), 'ancien.sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec('CREATE TABLE audits(id INTEGER PRIMARY KEY, created TEXT, snapshot TEXT)')
    const insert = db.prepare('INSERT INTO audits VALUES(?,?,?)')
    const data = await demo()
    insert.run(3, data.created, JSON.stringify({ ...data, created: undefined }))
    insert.run(
      5,
      '2026-12-01T10:00:00Z',
      JSON.stringify({ ...(await demoBefore()), created: undefined }),
    )
    insert.run(6, '2026-12-01T10:00:00Z', 'invalide')
  } finally {
    db.close()
  }
  const bytes = readFileSync(path)
  const client = await stdio(t, ['--history', path, '--id', '3', '--before-id', '5'])
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.created, (await demo()).created)
  assert.equal(summary.source, 'history')
  assert.equal((await call(client, 'compare_runs', { change: 'new' })).total, 2)
  // Le tri est celui du fichier placé à côté de cet historique.
  assert.equal((await call(client, 'audit_findings', { code: 'broken_link' })).total, 4)
  writeTriage(triagePath(path), summary.seed as string, ignore(untouched, { code: 'broken_link' }))
  assert.equal((await call(client, 'audit_findings', { code: 'broken_link' })).total, 0)
  await reject(client, 'audit_summary', { id: 6 })
  await assert.rejects(createMcpServer(['--history', path, '--id', '6']), /sélection/)
  assert.deepEqual(readFileSync(path), bytes)
})

test('options strictes et captures invalides refusées au démarrage', async (t) => {
  const path = join(directory(t), 'absente.json')
  writeFileSync(path, JSON.stringify({ seed: demoSeed, pages: [], truncated: false }))
  for (const args of [
    ['--snapshot', path],
    ['--demo', '--history', path, '--id', '1'],
    ['--before', path],
    ['--history', path],
    ['--id', '1'],
    ['--id', '2', '--id', '1'],
    ['--before-id', '3'],
    ['--max-pages', '5'],
    ['--allow-origin', 'file:///'],
    ['--allow-origin', 'https://example.test/x'],
    ['--allow-origin', 'https://who@site.test'],
    ['--allow-origin', demoSeed, '--max-pages', '101'],
    ['--allow-origin', demoSeed, '--allow-origin', 'https://other.test'],
  ])
    await assert.rejects(createMcpServer(args))
})

test('crawl optionnel sous plafond et origine explicites, aucune écriture, première capture conservée en cas d’échec', async (t) => {
  const requests: string[] = []
  const server = await createMcpServer(
    ['--allow-origin', demoSeed, '--max-pages', '7'],
    async (url, options) => {
      requests.push(url)
      assert.equal(options?.limit, 7)
      assert.ok(options?.signal)
      assert.equal(options.checkpoint, undefined)
      assert.equal(options.render, undefined)
      if (requests.length > 1) throw new Error('détail réseau à ne pas divulguer')
      const data = await demo()
      return {
        ...data,
        created: '2026-12-19T13:00:00Z',
        pages: data.pages.slice(0, 7),
        truncated: true,
      }
    },
  )
  const client = await memory(t, server)
  const tool = (await client.listTools()).tools.find((t) => t.name === 'crawl_site')
  assert.equal(tool?.annotations?.readOnlyHint, false)
  assert.equal(tool?.annotations?.openWorldHint, true)
  for (const url of [
    'https://other.test/',
    'http://maison-orme.test/',
    'https://x@maison-orme.test/',
    demoSeed + '?x=1',
    demoSeed + '#test',
    'file:///',
    'blob:' + demoSeed,
  ])
    await reject(client, 'crawl_site', { url })
  await reject(client, 'crawl_site', { url: demoSeed, limit: 8 })
  await reject(client, 'crawl_site', { url: demoSeed, checkpoint: '/tmp/foo' })
  assert.deepEqual(requests, [])
  const response = await call(client, 'crawl_site', { url: demoSeed })
  assert.equal(response.beforeAvailable, false) // La démo ne sert jamais de référence à un site réel.
  assert.equal(response.source, 'crawl')
  assert.equal(response.pages, 7)
  const failure = await client.callTool({ name: 'crawl_site', arguments: { url: demoSeed } })
  assert.equal(failure.isError, true)
  assert.doesNotMatch(JSON.stringify(failure), /divulguer/)
  assert.equal((await call(client, 'audit_summary')).pages, 7)
  assert.deepEqual(requests, [demoSeed, demoSeed])
})

test('Audit technique · priorités, pagination et preuves contextualisées jusque dans get_page', async (t) => {
  const client = await stdio(t, ['--demo'])
  const overview = await call(client, 'audit_overview', { limit: 1 })
  assert.equal(overview.source, 'demo')
  assert.equal(overview.ruleCount, Object.keys(auditRules).length)
  const categories = new Set(Object.values(auditRules).map((rule) => rule.category))
  assert.equal((overview.categories as unknown[]).length, categories.size)
  assert.equal(overview.nextOffset, 1)
  assert.match(JSON.stringify(overview.rows), /"severity":"error"/)
  // Les priorités d’un dossier suivent ses compteurs, pas ceux du site entier.
  const folder = await call(client, 'audit_overview', { pathPrefix: '/liv' })
  const ranks = (folder.rows as { severity: string; affected: number }[]).map((row) => [
    ['error', 'warning', 'notice'].indexOf(row.severity),
    -row.affected,
  ])
  assert.ok(ranks.length > 3)
  assert.deepEqual(
    ranks,
    ranks.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]),
  )
  const catalog = await call(client, 'audit_rules', { category: 'images' })
  assert.equal(catalog.total, 4)
  assert.match(JSON.stringify(catalog.rows), /"scope":/)
  await reject(client, 'audit_findings', { state: 'unknown' })
  const unknown = await call(client, 'audit_findings', { code: 'http_4xx', state: 'unknown' })
  assert.equal(unknown.total, 1)
  assert.match(JSON.stringify(unknown.rows), /prive/)
  const broken = await call(client, 'audit_findings', { code: 'broken_link', limit: 1 })
  assert.equal(broken.total, 4)
  assert.equal(broken.affectedUrls, 4)
  assert.equal(broken.nextOffset, 1)
  const detail = await call(client, 'audit_findings', { page: '/collection', code: 'broken_link' })
  assert.equal(detail.total, 1)
  assert.match(JSON.stringify(detail.rows), /lampe-iris/)
  assert.match(JSON.stringify(detail.rows), /"status":404/)
  // La correction est décrite une fois par contrôle, pas à chaque preuve.
  assert.doesNotMatch(JSON.stringify(detail.rows), /fix/)
  assert.match(JSON.stringify(detail.rules), /"broken_link":\{.*"fix":/)
  const image = await call(client, 'audit_findings', { category: 'images', pathPrefix: '/banc' })
  assert.deepEqual(
    (image.rows as { code: string }[]).map((row) => row.code),
    ['image_broken', 'image_alt_missing'],
  )
  const alt = await call(client, 'get_page', { page: '/banc-aube' })
  assert.match(JSON.stringify(alt.technical), /"missingAlt":1/)
  const lang = await call(client, 'audit_findings', { code: 'hreflang_return_missing' })
  assert.equal(lang.total, 1)
  assert.match(JSON.stringify(lang.rows), /collection/)
  const changes = await call(client, 'audit_changes', { code: 'http_4xx', change: 'new' })
  assert.equal(changes.total, 1)
  assert.match(JSON.stringify(changes.rows), /lampe-iris/)
  assert.deepEqual(changes.counts, { new: 1, persistent: 1, resolved: 1, unknown: 0 })
  const photo = await call(client, 'audit_changes', { code: 'image_broken' })
  assert.deepEqual(photo.counts, { new: 1, persistent: 0, resolved: 0, unknown: 0 })
  for (const code of ['constructor', '__proto__', 'inconnu'])
    await reject(client, 'audit_rules', { code }, /Code inconnu|match/)
  await reject(client, 'audit_findings', { code: 'broken_links' }, /broken_link/)
  await reject(client, 'audit_findings', { category: 'constructor' }, /Catégorie inconnue/)
  await reject(client, 'audit_findings', { offset: -1 })
  await reject(client, 'audit_overview', { site: 'https://example.test' })
  await reject(client, 'audit_changes', { change: 'maybe' })
})

test('Audit technique · inconnues historiques, retrait des paramètres et périmètre de comparaison', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'after.json')
  const before = join(dir, 'before.json')
  const data = await demo()
  const original = structuredClone(data)
  for (const p of original.pages) delete p.technical
  data.pages = data.pages.filter((p) => p.status !== 404)
  data.truncated = true
  const page = data.pages.find((p) => p.url.endsWith('/tables'))!
  page.url += '?token=prive-1'
  page.technical!.hreflang[0].url += '?secret=prive-2'
  page.technical!.missingAlt = page.technical!.images = 1
  writeFileSync(path, JSON.stringify(data))
  writeFileSync(before, JSON.stringify(original))
  const client = await stdio(t, ['--snapshot', path, '--before', before])
  for (const [name, args] of [
    ['audit_findings', {}],
    ['get_page', { page: '/tables' }],
    ['audit_changes', {}],
  ] as const)
    assert.doesNotMatch(JSON.stringify(await call(client, name, args)), /prive-[12]/)
  const diff = await call(client, 'audit_changes', { code: 'http_4xx' })
  assert.equal(diff.partial, true)
  assert.deepEqual(diff.counts, { new: 0, persistent: 0, resolved: 0, unknown: 2 })
  assert.equal(
    (await call(client, 'audit_changes', { code: 'image_alt_missing', change: 'new' })).total,
    0,
  )
  const snapshot = await stdio(t, ['--snapshot', before])
  await reject(snapshot, 'audit_changes')
  assert.match(
    JSON.stringify((await call(snapshot, 'audit_rules', { code: 'image_alt_missing' })).rows),
    /"unknown":17/,
  )
  original.seed = original.pages[1].url
  writeFileSync(before, JSON.stringify(original))
  await reject(await stdio(t, ['--snapshot', path, '--before', before]), 'audit_changes')
})

test('MCP · sitemap contraint, invalidation de l’analyse et référence du second crawl', async (t) => {
  let runs = 0
  const server = await createMcpServer(['--allow-origin', demoSeed], async (_, opts) => {
    assert.equal(opts?.sitemap, demoSeed + 'sitemap.xml')
    runs++
    return runs === 1 ? demoBefore() : demo()
  })
  const client = await memory(t, server)
  assert.equal((await call(client, 'audit_findings', { code: 'title_missing' })).total, 1)
  const args = { url: demoSeed, sitemap: demoSeed + 'sitemap.xml' }
  for (const sitemap of [
    'https://other.test/x',
    'https://user@maison-orme.test/x',
    'file:///x',
    args.sitemap + '?private=1',
    args.sitemap + '#fragment',
  ])
    await reject(client, 'crawl_site', { url: demoSeed, sitemap })
  assert.equal(runs, 0)
  assert.equal((await call(client, 'crawl_site', args)).beforeAvailable, false)
  assert.equal((await call(client, 'audit_findings', { code: 'title_missing' })).total, 0)
  await reject(client, 'audit_changes')
  assert.equal((await call(client, 'crawl_site', args)).beforeAvailable, true)
  assert.equal((await call(client, 'audit_changes', { code: 'title_missing', change: 'new' })).total, 1)
})
