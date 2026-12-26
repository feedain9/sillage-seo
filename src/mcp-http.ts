import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'

type Factory = (args: string[]) => Promise<McpServer>
type Session = { transport: StreamableHTTPServerTransport; timer: NodeJS.Timeout }
const idle = 15 * 60 * 1000
const maxBody = 256 * 1024

// Reject a large body even when the caller uses chunked transfer encoding.
async function message(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > maxBody) {
      res.writeHead(413, { Connection: 'close' }).end()
      return
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown
  } catch {
    res.writeHead(400).end()
  }
}

export async function listenHttp(port: number, token: string, create: Factory) {
  if (!/^[A-Za-z0-9._~-]{32,256}$/.test(token))
    throw new Error(
      'Définis SILLAGE_MCP_TOKEN avec 32 à 256 caractères parmi A-Z, a-z, 0-9, point, tiret, tiret bas et tilde.',
    )
  const expected = Buffer.from('Bearer ' + token)
  const sessions = new Map<string, Session>()
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const host = '127.0.0.1:' + req.socket.localPort
    const { origin, authorization } = req.headers
    if (req.headers.host !== host || (origin !== undefined && origin !== 'http://' + host))
      return res.writeHead(403).end()
    if (req.url !== '/mcp') return res.writeHead(404).end()
    const provided = Buffer.from(authorization ?? '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
      return res
        .writeHead(401, { 'WWW-Authenticate': 'Bearer' })
        .end('Authentification Bearer requise.')
    if (!['POST', 'GET', 'DELETE'].includes(req.method ?? ''))
      return res.writeHead(405, { Allow: 'POST, GET, DELETE' }).end()

    const body = req.method === 'POST' ? await message(req, res) : undefined
    if (res.writableEnded || res.destroyed) return
    const id = req.headers['mcp-session-id']
    if (id !== undefined) {
      const session = typeof id === 'string' && sessions.get(id)
      if (!session) return res.writeHead(404).end()
      session.timer.refresh()
      return session.transport.handleRequest(req, res, body)
    }
    if (!isInitializeRequest(body)) return res.writeHead(400).end()
    if (sessions.size >= 4)
      return res
        .writeHead(503)
        .end('Quatre sessions MCP sont ouvertes. Ferme une session ou attends son expiration.')

    // Reserve a slot before any asynchronous work. A separate server keeps
    // the two active captures private to the client that requested them.
    const key = randomUUID()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => key })
    const timer = setTimeout(() => void transport.close(), idle).unref()
    sessions.set(key, { transport, timer })
    transport.onclose = () => {
      clearTimeout(timer)
      sessions.delete(key)
    }
    try {
      const server = await create(['--workspace'])
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } finally {
      if (!transport.sessionId) await transport.close()
    }
  }

  const http = createServer({ headersTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    })
  })
  http.maxConnections = 32
  const address = await new Promise<string>((resolve, reject) => {
    http.once('error', () => reject(new Error('Port MCP indisponible sur ce Mac.')))
    http.listen(port, '127.0.0.1', () => {
      const addr = http.address()
      if (addr && typeof addr === 'object') resolve('http://127.0.0.1:' + addr.port + '/mcp')
    })
  })
  return {
    address,
    async close() {
      const stopped = new Promise<void>((done) => http.close(() => done()))
      await Promise.all([...sessions.values()].map(({ transport }) => transport.close()))
      http.closeAllConnections()
      await stopped
    },
  }
}

export async function serveHttp(args: string[], create: Factory) {
  if (
    args.length &&
    (args.length !== 2 ||
      args[0] !== '--port' ||
      !/^[1-9]\d{0,4}$/.test(args[1]) ||
      Number(args[1]) > 65535)
  )
    throw new Error('Usage · sillage-mcp http [--port 37373]')
  const server = await listenHttp(Number(args[1] ?? 37373), process.env.SILLAGE_MCP_TOKEN ?? '', create)
  console.error('Sillage MCP en écoute locale sur ' + server.address + ' · Ctrl+C pour arrêter.')
  const stop = () => void server.close()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
