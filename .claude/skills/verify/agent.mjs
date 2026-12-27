// Joue un agent relié au serveur MCP du code présent, dans un projet et un dossier personnel vides.
// Les étapes se lisent sur l’entrée standard, une par ligne. Voir SKILL.md.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { commands, secret, startSite } from './site.mjs'

const help = `<outil> [arguments JSON]     ! <outil> [arguments JSON]   le serveur doit refuser
accepter | refuser           réponse à la prochaine demande d’autorisation
voir <texte de la dernière réponse>
site <commande de site.mjs>
SITE vaut l’adresse du site fictif, sans http. Après site, écrire :
${commands}`

const cli = resolve(import.meta.dirname, '../../../src/cli.ts')
const steps = readFileSync(0, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
const home = realpathSync(mkdtempSync(join(tmpdir(), 'sillage-agent-')))
// Une commande trop longue est souvent arrêtée de l’extérieur. Rien ne doit rester derrière elle.
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130))
const project = join(home, 'projet')
mkdirSync(join(project, '.git'), { recursive: true })

const site = await startSite()
const client = new Client(
  { name: 'essai', version: '1.0' },
  { capabilities: { elicitation: { form: {} } } },
)
let answer
let surprise
client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
  const action = answer ?? 'decline'
  if (!answer) surprise = 'Cette autorisation n’était pas prévue. Ajoute accepter ou refuser avant.'
  answer = undefined
  console.log(`  autorisation demandée → ${action}\n    ${params.message.replaceAll('\n', '\n    ')}`)
  if (params.message.includes(secret)) surprise = 'Cette demande montre le jeton de /compte.'
  return { action }
})

let last = ''
async function call(name, json, refused) {
  let progress = 0
  const params = { name, arguments: json ? JSON.parse(json) : {} }
  const reply = await client.callTool(params, undefined, {
    onprogress: () => progress++,
    timeout: 90_000,
  })
  last = reply.structuredContent
    ? JSON.stringify(reply.structuredContent, null, 1)
    : reply.content[0].text
  const flat = last.replace(/\n\s*/g, ' ')
  console.log(
    `  ${reply.isError ? 'refus · ' : ''}${flat.length > 1500 ? flat.slice(0, 1500) + ' …' : flat}`,
  )
  if (progress) console.log(`  ${progress} messages de progression`)
  if (surprise) throw new Error(surprise)
  if (JSON.stringify(reply).includes(secret))
    throw new Error('Cette réponse montre le jeton de /compte.')
  if (!!reply.isError !== refused)
    throw new Error(refused ? 'Le serveur devait refuser cet appel.' : 'Le serveur a refusé cet appel.')
}

try {
  const env = { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin' }
  const args = [cli, 'mcp', '--workspace']
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args, env, cwd: project, stderr: 'inherit' }),
  )
  if (!steps.length) {
    for (const { name, description } of (await client.listTools()).tools)
      console.log(`${name} · ${description}`)
    console.log('\n' + help)
  }
  for (const step of steps) {
    console.log('› ' + step)
    const [, no, verb, rest] = /^(! *)?(\S+) *(.*)$/.exec(
      step.replaceAll('SITE', new URL(site.url).host),
    )
    if (verb === 'accepter' || verb === 'refuser') {
      if (answer)
        throw new Error('La réponse précédente n’a pas servi. Rien n’a demandé d’autorisation.')
      answer = verb === 'accepter' ? 'accept' : 'decline'
    } else if (verb === 'site') await site.run(rest)
    else if (verb === 'voir') {
      if (!last.replace(/\n\s*/g, ' ').includes(rest)) throw new Error('Absent de la dernière réponse.')
    } else await call(verb, rest, !!no)
  }
  if (answer) throw new Error('Aucune autorisation n’a été demandée.')
  if (site.problems().length) throw new Error(site.problems().join('\n  '))
  if (steps.length) console.log(`OK · ${steps.length} étape${steps.length > 1 ? 's' : ''}`)
} catch (error) {
  console.error('✗ ' + error.message)
  process.exitCode = 1
} finally {
  await client.close()
  await site.close()
}
process.exit()
