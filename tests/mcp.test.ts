import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import { createMcpServer } from '../src/mcp.ts'

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-mcp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function stdio(t: TestContext, ...args: string[]) {
  const client = new Client({ name: 'sillage-smoke', version: '1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, '../src/cli.ts'), 'mcp', ...args],
    env: {},
  })
  t.after(() => client.close())
  await client.connect(transport)
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name, arguments: args })
  assert.ok(!response.isError, JSON.stringify(response.content))
  assert.ok(response.structuredContent)
  assert.deepEqual(response.content, [
    { type: 'text', text: JSON.stringify(response.structuredContent) },
  ])
  return response.structuredContent as Record<string, unknown>
}
async function reject(client: Client, name: string, args: Record<string, unknown> = {}) {
  assert.equal((await client.callTool({ name, arguments: args })).isError, true)
}

test('MCP stdio réel · négociation, découverte et interrogation des sept outils hors ligne', async (t) => {
  const client = await stdio(t)
  assert.equal(client.getServerVersion()?.name, 'sillage')
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'audit_summary',
    'compare_runs',
    'get_links',
    'get_page',
    'list_issues',
    'list_pages',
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
  const diff = await call(client, 'compare_runs', { change: 'new' })
  assert.equal(diff.total, 2)
  assert.deepEqual(diff.verdict, { status: 'fail', count: 2, threshold: 0 })
  await reject(client, 'crawl_site', { url: demoSeed })
  await reject(client, 'list_pages', { limit: 51 })
  await reject(client, 'list_pages', { status: [700] })
  await reject(client, 'list_pages', { filters: ['__proto__'] })
  await reject(client, 'audit_summary', { path: 'other.json' })
  await reject(client, 'get_page', { page: 'file:///etc/hosts' })
  await reject(client, 'get_links', { page: 'p2', command: 'echo hello' })
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
})

test('MCP stdio · capture explicite masquée, référence seulement si fournie', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'après test.json')
  const old = join(dir, 'avant.json')
  const example = await demo()
  example.pages[0].canonical = demoSeed + '?private=original'
  writeFileSync(path, JSON.stringify(example))
  writeFileSync(old, JSON.stringify(await demoBefore()))
  const masked = await stdio(t, '--snapshot', path)
  assert.equal((await call(masked, 'audit_summary')).beforeAvailable, false)
  assert.doesNotMatch(JSON.stringify(await call(masked, 'get_page', { page: 'p1' })), /original/)
  await reject(masked, 'compare_runs')
  await reject(masked, 'compare_runs', { before: old })
  const visible = await stdio(t, '--snapshot', path, '--before', old, '--include-query')
  assert.match(JSON.stringify(await call(visible, 'get_page', { page: 'p1' })), /original/)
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
  const client = await stdio(t, '--history', path, '--id', '3', '--before-id', '5')
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.created, (await demo()).created)
  assert.equal(summary.source, 'history')
  assert.equal((await call(client, 'compare_runs', { change: 'new' })).total, 2)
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
  const client = new Client({ name: 'sillage-test', version: '1.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(() => client.close())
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
  assert.equal(response.beforeAvailable, true)
  assert.equal(response.source, 'crawl')
  assert.equal(response.pages, 7)
  const failure = await client.callTool({ name: 'crawl_site', arguments: { url: demoSeed } })
  assert.equal(failure.isError, true)
  assert.doesNotMatch(JSON.stringify(failure), /divulguer/)
  assert.equal((await call(client, 'audit_summary')).pages, 7)
  assert.deepEqual(requests, [demoSeed, demoSeed])
})
