import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { locate } from '../src/address.ts'
import type { CrawlOptions } from '../src/crawler.ts'
import { demo } from '../src/demo.ts'
import { History } from '../src/history.ts'
import { workspace } from '../src/mcp-workspace.ts'
import { createMcpServer } from '../src/mcp.ts'
import { open } from '../src/server.ts'
import type { Crawl } from '../src/types.ts'
import { withWebKit } from '../src/webkit.ts'

type Data = Record<string, unknown>
export const cli = join(import.meta.dirname, '../src/cli.ts')

export function directory(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sillage mcp ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export type Run = (url: string, options: CrawlOptions) => Promise<Crawl>

/** Sans réponse DNS prévue, un nom reste inconnu. Aucun test n’interroge un vrai serveur DNS. */
export const names =
  (answers: Record<string, string> = {}, asked: string[] = []): typeof locate =>
  (url) =>
    locate(url, async (host) => {
      asked.push(host)
      if (!answers[host]) throw new Error('ENOTFOUND')
      return [{ address: answers[host], family: 4 }]
    })

/** Projet et dossier personnel vides. homedir() suit HOME. */
export function project(t: TestContext) {
  const home = directory(t)
  const previous = process.env.HOME
  process.env.HOME = home
  t.after(() => (process.env.HOME = previous))
  const site = join(home, 'site')
  mkdirSync(join(site, '.git'), { recursive: true })
  const start = (run: Run = async () => demo(), pause = 20, system = {}) =>
    createMcpServer(
      ['--workspace', '--project', site],
      (url, options = {}) => run(url, options),
      pause,
      { locate: names(), open, withWebKit, findRenderer: () => 'sillage-render', ...system },
    )
  function save(app: string, ...crawls: Crawl[]) {
    const dir = join(home, 'Library/Application Support', app)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'sillage.sqlite')
    const history = new History(path)
    const ids = crawls.map((crawl) => history.save(crawl))
    history.close()
    return { path, ids }
  }
  return { ...workspace(site), home, directory: site, start, save }
}

export async function stdio(t: TestContext, args: string[], cwd?: string, env = {}) {
  const client = new Client({ name: 'sillage-smoke', version: '1.0' })
  t.after(() => client.close())
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', ...args], env, cwd }),
  )
  return client
}

type Answer = 'accept' | 'decline' | 'cancel'
type Ask = (message: string) => Answer | Promise<Answer>
/** ask simule la réponse de la personne à une demande d’autorisation. */
function answering(ask?: Ask) {
  const client = new Client(
    { name: 'sillage-test', version: '1.0' },
    { capabilities: ask ? { elicitation: { form: {} } } : {} },
  )
  if (ask)
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => ({
      action: await ask(params.message),
    }))
  return client
}

export async function memory(t: TestContext, server: McpServer, ask?: Ask) {
  const client = answering(ask)
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(() => client.close())
  return client
}

/** Client HTTP qui n’ouvre pas le flux GET, facultatif dans le protocole. */
export async function remote(t: TestContext, address: string, token: string, ask?: Ask) {
  const client = answering(ask)
  t.after(() => client.close())
  await client.connect(
    new StreamableHTTPClientTransport(new URL(address), {
      requestInit: { headers: { authorization: 'Bearer ' + token } },
      fetch: async (url, init) =>
        init?.method === 'GET' ? new Response(null, { status: 405 }) : fetch(url, init),
    }),
  )
  return client
}

export async function call(client: Client, name: string, args: Data = {}) {
  const response = await client.callTool({ name, arguments: args })
  assert.ok(!response.isError, JSON.stringify(response.content))
  assert.ok(response.structuredContent)
  assert.deepEqual(response.content, [
    { type: 'text', text: JSON.stringify(response.structuredContent) },
  ])
  return response.structuredContent as Data
}

export async function reject(client: Client, name: string, args: Data = {}, message?: RegExp) {
  const response = await client.callTool({ name, arguments: args })
  assert.equal(response.isError, true, name + ' ' + JSON.stringify(args))
  if (message) assert.match(JSON.stringify(response.content), message)
}
