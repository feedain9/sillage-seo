// Joue un scénario dans la vraie fenêtre de Sillage, avec un profil vide et un site fictif.
// Le scénario se lit sur l’entrée standard, une étape par ligne. Voir SKILL.md.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { connect } from './client.mjs'
import { commands, startSite } from './site.mjs'

const help = `cliquer <nom exact, ou css=sélecteur>     écrire <champ> = <valeur>, où \\n passe à la ligne
choisir <liste> = <option>                touche <Entrée, Échap, Tab, Meta+l…>
attendre <texte nouveau depuis la dernière action, 25 s au plus>
voir <texte affiché>                      absent <texte à faire disparaître>
copié <texte de la dernière copie>        le vrai presse-papiers ne change pas
      un texte peut s’écrire re=expression régulière
site <commande de site.mjs>               photo <nom>
demandes [n]          ce que le site a reçu depuis la dernière fois. Plus de n chemins déjà demandés
                      avant font échouer l’étape
envois [n]            ce que Google, simulé, a reçu depuis la dernière fois. Un autre compte que n
                      fait échouer l’étape
taille <1080x680>                         relancer
répondre <bouton de la prochaine boîte de dialogue du système>
fichier <chemin à ouvrir dans le prochain sélecteur de fichier>
agent <claude-code, codex-mcp-client…> [arguments JSON de crawl_site]
                      visite demandée par un agent, dans un autre processus. Seulement avec --native
SITE vaut l’adresse du site fictif, sans http. Après site, écrire :
${commands}`

const { values } = parseArgs({ options: { native: { type: 'boolean' } } })
const steps = readFileSync(0, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
if (!steps.some((step) => /^(?:attendre|voir|absent|copié|photo) /.test(step))) {
  console.error('Ce scénario ne vérifie rien.\n' + help)
  process.exit(2)
}

const { open } = await import(values.native ? './natif.mjs' : './classique.mjs')
const folder = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)))
const profile = folder('sillage-verify-')
const shots = process.env.SILLAGE_SHOTS ?? folder('sillage-photos-')
mkdirSync(shots, { recursive: true })
const site = await startSite()
const host = new URL(site.url).host
const started = performance.now()
const clean = (text) => text.replace(/\s+/g, ' ').trim()
// « 5 / 20 » n’est pas dans « 15 / 20 », ni « 4 sur 24 » dans « 24 sur 24 ».
function has(text, value) {
  if (value.startsWith('re=')) return new RegExp(value.slice(3), 'u').test(text)
  for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + 1)) {
    const joined =
      /^\d\d/.test(text.slice(i - 1, i + 1)) || /^\d\d$/.test(text.substr(i + value.length - 1, 2))
    if (!joined) return true
  }
  return false
}
const short = (path) => path.replace(/^(.{30}).{10,}$/, '$1…')
const asked = new Set()
let received = 0
let view
let before = ''
let seen = ''
let copied = ''

async function screen() {
  const text = clean(await view.text())
  seen += '\n' + text
  return text
}
async function until(test, ms, message) {
  const end = performance.now() + ms
  while (!test(await screen())) {
    if (performance.now() > end) throw new Error(message)
    await sleep(100)
  }
}
async function leave() {
  // Une erreur peut suivre d’un instant ce que la dernière étape a affiché.
  await sleep(300)
  // Une réponse qui n’a pas servi annonce une boîte de dialogue jamais venue.
  const unused = await view.unused()
  if (unused) throw new Error(`Aucune boîte de dialogue n’a demandé « ${unused} ».`)
  await view.close()
  if (view.problems().length) throw new Error('Une erreur est survenue avant la fermeture complète.')
}
const pair = (value) => {
  const [, field, content] = /^(.+?) =(?: (.*))?$/.exec(value) ?? []
  if (!field) throw new Error('Forme attendue · <champ> = <valeur>')
  return [field, content ?? '']
}

// Rend une remarque à afficher, ou rien.
const verbs = {
  async attendre(value) {
    if (has(before, value))
      throw new Error('Déjà affiché avant la dernière action. L’attendre ne prouverait rien.')
    await until((text) => has(text, value), 25_000, 'Texte jamais apparu.')
  },
  async voir(value) {
    await until((text) => has(text, value), 3000, 'Texte absent de l’écran.')
    if (has(before, value)) return 'déjà affiché avant la dernière action'
  },
  async absent(value) {
    const known = has(seen, value)
    await until((text) => !has(text, value), 25_000, 'Texte toujours affiché.')
    if (!known) return 'jamais affiché pendant ce scénario'
  },
  copié(value) {
    if (!has(clean(copied), value))
      throw new Error(copied ? 'Absent de la dernière copie.\n' + copied : 'Rien n’a été copié.')
  },
  async photo(value) {
    const path = await view.photo(join(shots, value + '.png'))
    const wide = await view.overflowing()
    if (wide.length) throw new Error('Contenu plus large que sa place.\n  ' + wide.join('\n  '))
    return path
  },
  demandes(most) {
    const paths = site.requests()
    const again = [...new Set(paths.filter((path) => asked.has(path)))]
    for (const path of paths) asked.add(path)
    const note = again.length ? 'déjà demandés avant : ' + again.map(short).join(' ') : ''
    if (most && !(again.length <= Number(most))) throw new Error(`${again.length} chemins ${note}`)
    return [paths.map(short).join(' ') || 'aucune', note].filter(Boolean).join(' · ')
  },
  envois(count) {
    const journal = join(profile, 'google.log')
    const sent = existsSync(journal) ? readFileSync(journal, 'utf8').trim().split('\n') : []
    const found = sent.slice(received)
    received += found.length
    if (count && found.length !== Number(count))
      throw new Error(`${found.length} · ${found.join(', ')}`)
    return found.join(', ') || 'aucun'
  },
}
const actions = {
  cliquer: (value) => view.click(value),
  écrire: (value) => view.fill(...pair(value).map((text) => text.replaceAll('\\n', '\n'))),
  choisir: (value) => view.choose(...pair(value)),
  touche: (value) => view.press({ Entrée: 'Enter', Échap: 'Escape' }[value] ?? value),
  taille: (value) => view.resize(...value.split('x').map(Number)),
  répondre: (value) => view.reply(value),
  fichier: (value) => view.pick(value),
  site: (value) => site.run(value),
  async agent(value) {
    const [, name, json = '{}'] = /^(\S+)(?: (\{.*\}))?$/.exec(value) ?? []
    if (!name) throw new Error('Forme attendue · agent <client> [arguments JSON de crawl_site]')
    const client = await connect(view.agentHome(), name, () => 'accept')
    try {
      const params = { url: site.url, ...JSON.parse(json) }
      const { isError, content, structuredContent } = await client.callTool({
        name: 'crawl_site',
        arguments: params,
      })
      if (isError) throw new Error(content[0].text)
      const { state, audit, pages, notice } = structuredContent
      if (state !== 'done') throw new Error('Visite encore en cours. Réduis limit.')
      return [`${pages} URL`, audit, notice].filter(Boolean).join(' · ')
    } finally {
      await client.close()
      // La personne revient à Sillage, qui relit l’historique sans attendre cinq secondes.
      await view.focus()
    }
  },
  async relancer() {
    await leave()
    view = await open(profile, shots)
  },
}

// Une commande trop longue est souvent arrêtée de l’extérieur. Rien ne doit rester derrière elle.
process.on('exit', () => {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  try {
    rmdirSync(shots)
  } catch {
    // Il contient des photos ou des fichiers enregistrés.
  }
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.once(signal, async () => {
    await view?.close().catch(() => {})
    process.exit(130)
  })

let current = 'démarrage'
try {
  view = await open(profile, shots)
  for (current of steps) {
    const [verb] = current.split(' ', 1)
    const value = clean(current.slice(verb.length)).replaceAll('SITE', host)
    let note
    if (Object.hasOwn(actions, verb)) {
      before = await screen()
      note = await actions[verb](value)
      if (verb === 'relancer') before = ''
    } else if (Object.hasOwn(verbs, verb)) note = await verbs[verb](value)
    else throw new Error('Étape inconnue.\n' + help)
    console.log('✓ ' + current + (note ? `   (${note})` : ''))
    for (const line of await view.events()) console.log('  ' + line)
    for (copied of await view.copies()) console.log('  copié · ' + short(clean(copied)))
  }
  current = 'fermeture'
  await leave()
  if (site.problems().length) throw new Error(site.problems().join('\n  '))
  const seconds = ((performance.now() - started) / 1000).toFixed(1).replace('.', ',')
  console.log(`OK · ${steps.length} étape${steps.length > 1 ? 's' : ''} en ${seconds} s`)
} catch (error) {
  console.error(`✗ ${current}\n  ${error.message}`)
  process.exitCode = 1
  if (view) {
    for (const problem of view.problems()) console.error('  ' + problem)
    const text = await view.text().catch(() => '')
    if (text) console.error('--- Écran\n' + text.replace(/\n\s*\n/g, '\n').slice(0, 2500))
    const path = await view.photo(join(shots, 'echec.png')).catch(() => undefined)
    if (path) console.error('--- Photo ' + path)
    await view.close().catch(() => {})
  }
} finally {
  await site.close()
}
process.exit()
