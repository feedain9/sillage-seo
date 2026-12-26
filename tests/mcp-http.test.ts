import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { demo, demoSeed } from '../src/demo.ts'
import { listenHttp, serveHttp } from '../src/mcp-http.ts'
import { createMcpServer } from '../src/mcp.ts'

const token = randomBytes(32).toString('hex')
const headers = { authorization: 'Bearer ' + token }

test('MCP HTTP · sessions de travail distinctes, fermeture et limite de quatre clients', async (t) => {
  const server = await listenHttp(0, token, async (args) => {
    assert.deepEqual(args, ['--workspace'])
    return createMcpServer(['--allow-origin', demoSeed], async () => demo())
  })
  t.after(() => server.close())
  assert.match(server.address, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  async function connect() {
    const client = new Client({ name: 'sillage-http-test', version: '1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(server.address), {
      requestInit: { headers },
    })
    t.after(() => client.close())
    await client.connect(transport)
    return { client, transport }
  }
  const [a, b] = await Promise.all([connect(), connect()])
  assert.ok(a.transport.sessionId)
  assert.notEqual(a.transport.sessionId, b.transport.sessionId)
  assert.equal((await a.client.listTools()).tools.length, 13)
  const crawl = await a.client.callTool({ name: 'crawl_site', arguments: { url: demoSeed } })
  assert.match(JSON.stringify(crawl.structuredContent), /"source":"crawl"/)
  const first = await a.client.callTool({ name: 'audit_overview' })
  const second = await b.client.callTool({ name: 'audit_overview' })
  assert.match(JSON.stringify(first.structuredContent), /"source":"crawl"/)
  assert.match(JSON.stringify(second.structuredContent), /"source":"demo"/)
  await Promise.all([connect(), connect()])
  await assert.rejects(connect(), { code: 503 })
  const session = a.transport.sessionId
  await a.transport.terminateSession()
  const expired = await fetch(server.address, {
    method: 'DELETE',
    headers: { ...headers, 'mcp-session-id': session },
  })
  assert.equal(expired.status, 404)
  await connect()
})

test('MCP HTTP · refus avant ouverture de session, sans jeton dans la réponse', async (t) => {
  const create = async () => {
    throw new Error('Une session inattendue a été ouverte')
  }
  for (const key of ['', token.slice(0, 31), token + ' ', token + '/', 'x'.repeat(257)])
    await assert.rejects(listenHttp(0, key, create), /SILLAGE_MCP_TOKEN/)
  for (const args of [
    ['--port', '0'],
    ['--port', '65536'],
    ['--history', 'private'],
    ['--host', '0.0.0.0'],
  ])
    await assert.rejects(serveHttp(args, create), /Usage/)
  const server = await listenHttp(0, token, create)
  t.after(() => server.close())
  const url = server.address
  const get = async (headers: Record<string, string>) => fetch(url, { headers })
  const missing = await get({})
  assert.equal(missing.status, 401)
  assert.equal(missing.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await missing.text()).includes(token), false)
  assert.equal((await get({ authorization: 'Bearer ' + '0'.repeat(64) })).status, 401)
  assert.equal((await fetch(url + '?token=' + token, { headers })).status, 404)
  assert.equal((await get({ ...headers, origin: 'https://example.test' })).status, 403)
  assert.equal((await get({ ...headers, origin: 'null' })).status, 403)
  assert.equal((await get({ ...headers, origin: new URL(url).origin })).status, 400)
  const foreign = await new Promise<number | undefined>((resolve, reject) => {
    request(url, { headers: { ...headers, host: 'example.test' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
      .once('error', reject)
      .end()
  })
  assert.equal(foreign, 403)
  assert.equal((await fetch(url, { headers, method: 'OPTIONS' })).status, 405)
  const post = async (body: string) => fetch(url, { headers, method: 'POST', body })
  assert.equal((await post('{')).status, 400)
  assert.equal((await post('{}')).status, 400)
  assert.equal((await post('x'.repeat(256 * 1024 + 1))).status, 413)
})
