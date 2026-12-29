// Joue un agent relié au serveur MCP du code présent, dans un projet et un dossier personnel vides.
// Les étapes se lisent sur l’entrée standard, une par ligne. Voir SKILL.md.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { triagePath, writeTriage } from '../../../src/triage-store.ts'
import { untouched } from '../../../src/triage.ts'
import { buildRenderer } from '../../../tooling/build-render.mjs'
import { authorize, connect } from './client.mjs'
import { commands, online, secret, startSite } from './site.mjs'

const help = `<outil> [arguments JSON]     ! <outil> [arguments JSON]   le serveur doit refuser
accepter | refuser           réponse à la prochaine demande d’autorisation
autoriser <origine>          accord donné d’avance dans le terminal, qui ouvre aussi ses audits
trier <JSON>                 tri que la personne fait pendant ce temps dans Sillage Native, avec ignored,
                             done et rules
voir <texte de la dernière réponse>
site <commande de site.mjs>
SITE vaut l’adresse du site fictif, sans http. Après site, écrire :
${commands}`

const steps = readFileSync(0, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
const home = realpathSync(mkdtempSync(join(tmpdir(), 'sillage-agent-')))
// Une commande trop longue est souvent arrêtée de l’extérieur. Rien ne doit rester derrière elle.
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130))

// Le serveur MCP cherche ce programme pour les visites avec javascript.
if (steps.some((step) => step.includes('javascript'))) buildRenderer()
const site = await startSite()
let answer
let surprise
const client = await connect(home, 'essai', (message) => {
  const action = answer ?? 'decline'
  if (!answer) surprise = 'Cette autorisation n’était pas prévue. Ajoute accepter ou refuser avant.'
  answer = undefined
  console.log(`  autorisation demandée → ${action}\n    ${message.replaceAll('\n', '\n    ')}`)
  if (message.includes(secret)) surprise = 'Cette demande montre le jeton de /compte.'
  return action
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
    } else if (verb === 'autoriser') authorize(home, rest)
    else if (verb === 'trier') {
      const native = join(home, 'Library/Application Support/org.sillage.native')
      writeTriage(triagePath(join(native, 'sillage.sqlite')), online, {
        ...untouched,
        ...JSON.parse(rest),
      })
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
