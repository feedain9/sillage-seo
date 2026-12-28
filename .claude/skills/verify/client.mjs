// Agent relié au serveur MCP du code présent, dans un projet et un dossier personnel à part.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const cli = resolve(import.meta.dirname, '../../../src/cli.ts')

/** answer lit chaque demande d’autorisation et rend accept ou decline. */
export async function connect(home, name, answer) {
  const cwd = join(home, 'projet')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  const client = new Client({ name, version: '1.0' }, { capabilities: { elicitation: { form: {} } } })
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => ({ action: answer(params.message) }))
  const env = { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' }
  const args = [cli, 'mcp', '--workspace']
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args, env, cwd, stderr: 'inherit' }),
  )
  return client
}
