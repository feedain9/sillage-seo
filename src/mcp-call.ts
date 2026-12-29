import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

// The CLI uses the actual protocol, including schema validation, without starting an LLM.
export async function localCall(server: McpServer, [command, ...args]: string[]) {
  const client = new Client({ name: 'sillage-cli', version: '1.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  try {
    await client.connect(b)
    if (command === 'tools' && !args.length) return (await client.listTools()).tools
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        crawl: { type: 'boolean' },
        server: { type: 'string' },
        urls: { type: 'string', multiple: true },
        only: { type: 'string', multiple: true },
        exclude: { type: 'string', multiple: true },
        ignore: { type: 'string', multiple: true },
        javascript: { type: 'boolean' },
        mobile: { type: 'boolean' },
        resources: { type: 'boolean' },
        external: { type: 'boolean' },
      },
    })
    const [name, raw = '{}', ...rest] = positionals
    const { crawl, ...visit } = values
    if (command !== 'call' || !name || rest.length || (!crawl && Object.keys(visit).length))
      throw new Error(
        'Usage · sillage-mcp call <outil> [JSON] [--crawl [--server http://localhost:3000] [--urls /page] [--only /blog/] [--exclude /panier/] [--ignore utm_*] [--javascript] [--mobile] [--resources] [--external]]',
      )
    let params: unknown
    try {
      params = JSON.parse(raw)
    } catch {
      throw new Error('Arguments JSON invalides.')
    }
    if (!params || typeof params !== 'object' || Array.isArray(params))
      throw new Error('Fournis un objet JSON.')
    const call = async (tool: string, values: Record<string, unknown>) => {
      const response = await client.callTool({ name: tool, arguments: values })
      if (response.isError || !response.structuredContent) {
        const first = Array.isArray(response.content) ? response.content[0] : null
        throw new Error(first?.type === 'text' ? first.text : 'Échec de l’appel MCP.')
      }
      return response.structuredContent as Record<string, unknown>
    }
    // La visite s’arrêterait avec ce processus. Attendre ici sa fin.
    const complete = async (tool: string, values: Record<string, unknown>) => {
      let state = await call(tool, values)
      while (state.state === 'running') {
        const files =
          state.resources === undefined ? '' : ` · ${state.resources} fichiers ou liens contrôlés`
        console.error(`${state.pages} URL lues sur ${state.limit} au plus${files}`)
        state = await call('crawl_status', {})
      }
      return state
    }
    if (crawl) {
      if (!(await client.listTools()).tools.some((t) => t.name === name && t.annotations?.readOnlyHint))
        throw new Error('Avec --crawl, choisis un outil de consultation.')
      const { allowedOrigin } = await call('audit_summary', {})
      if (!allowedOrigin && !visit.server)
        throw new Error('Aucun site autorisé. Choisis une origine avec sillage-mcp site.')
      // Une visite absente de l’historique disparaît avec ce processus. Sa réponse le dit.
      const { notice } = await complete('crawl_site', visit)
      if (notice) console.error(notice)
    }
    return await complete(name, params as Record<string, unknown>)
  } finally {
    await client.close()
    await server.close()
  }
}
