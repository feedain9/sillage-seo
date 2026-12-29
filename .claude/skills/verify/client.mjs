// Agent relié au serveur MCP du code présent, dans un projet et un dossier personnel à part.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const cli = resolve(import.meta.dirname, '../../../src/cli.ts')
const project = (home) => join(home, 'projet')
const environment = (home) => ({ HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' })

/** Ce que tape la personne dans son projet pour ouvrir un site et ses audits à l’agent. */
export function authorize(home, origin) {
  const options = { cwd: project(home), env: environment(home), stdio: 'inherit' }
  execFileSync(process.execPath, [cli, 'mcp', 'site', origin], options)
}

/** answer lit chaque demande d’autorisation et rend accept ou decline. */
export async function connect(home, name, answer) {
  const cwd = project(home)
  mkdirSync(join(cwd, '.git'), { recursive: true })
  const client = new Client({ name, version: '1.0' }, { capabilities: { elicitation: { form: {} } } })
  client.setRequestHandler(ElicitRequestSchema, ({ params }) => ({ action: answer(params.message) }))
  const env = environment(home)
  const args = [cli, 'mcp', '--workspace']
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args, env, cwd, stderr: 'inherit' }),
  )
  return client
}
