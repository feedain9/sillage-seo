// Fait lire le même serveur aux deux moteurs, TypeScript et Rust, puis compare audits et requêtes.
// node .claude/skills/verify/moteurs.mjs ['commande de site.mjs' …] | http://localhost:3000 [limite]
// Avec --rendu en premier, les deux moteurs confient les pages à WebKit. Ensuite, --avec et un objet JSON
// ajoutent des options du crawl, comme '{"mobile":true,"scope":{"exclude":["/catalogue"]},"login":"a:b"}'.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { text } from 'node:stream/consumers'
import { startSite } from './site.mjs'

process.on('uncaughtException', (error) => {
  console.error('✗ ' + error.message)
  process.exit(1)
})
const root = resolve(import.meta.dirname, '../../..')
const { crawl } = await import(join(root, 'src/crawler.ts'))
const { target } = await import(join(root, 'src/server.ts'))
const { audit } = await import(join(root, 'src/audit.ts'))
const { typedUrl } = await import(join(root, 'src/urls.ts'))

const args = process.argv.slice(2)
const javascript = args[0] === '--rendu'
if (javascript) args.shift()
const { login, ...options } = args[0] === '--avec' ? JSON.parse(args.splice(0, 2)[1]) : {}
const address = /^https?:/.test(args[0] ?? '') ? args[0] : undefined
const limit = Number((address && args[1]) ?? 50)
if (address) args.length = 0
const env = { ...process.env, PATH: join(homedir(), '.cargo/bin') + ':' + process.env.PATH }
const cargo =
  'build --release --locked --features simulation --bin parity --manifest-path native/Cargo.toml'
execFileSync('cargo', [...cargo.split(' '), '--quiet'], { cwd: root, env, stdio: 'inherit' })

// Une commande trop longue est souvent arrêtée de l’extérieur. Rien ne doit rester derrière elle.
const folder = mkdtempSync(join(tmpdir(), 'sillage-moteurs-'))
process.env.TMPDIR = folder
let engine
process.on('exit', () => {
  engine?.kill('SIGKILL')
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130))

const { buildRenderer } = await import(join(root, 'tooling/build-render.mjs'))
const { webkit } = await import(join(root, 'src/webkit.ts'))
const program = javascript ? buildRenderer() : undefined

const engines = {
  async TypeScript(url) {
    const { seed, server } = await target(typedUrl(url), undefined, undefined, login)
    const browser = program && webkit(program)
    try {
      const { render } = browser ?? {}
      return await crawl(seed, { server, limit, resources: true, login, render, ...options })
    } finally {
      await browser?.close()
    }
  },
  async Rust(url) {
    engine = spawn(join(root, 'native/target/release/parity'), [join(folder, 'base.sqlite')])
    const request = [url, limit, { javascript, resources: true, ...options }]
    engine.stdin.end(JSON.stringify({ op: 'visit', args: request, login, program }) + '\n')
    const reply = JSON.parse(await text(engine.stdout))
    if (reply.error) throw new Error(reply.error)
    return reply.ok
  },
}

// Un site neuf par moteur, dans le même état. Seuls son port et les durées peuvent différer.
async function visit(read) {
  const site = address ? undefined : await startSite()
  try {
    for (const command of args) await site.run(command)
    const url = site?.url ?? address
    const result = await read(url).catch((error) => ({ refus: error.message }))
    if (site?.problems().length) throw new Error(site.problems().join('\n'))
    // Un ensemble. Chaque moteur le range à sa façon.
    result.reasons?.sort()
    // Une page interroge son serveur sans fin. Le nombre de ces demandes dépend du temps passé.
    let polls = 0
    const demandes = site?.requests().filter((path) => path !== '/api/etat.json' || !polls++)
    const plain = JSON.stringify({ result, demandes }, (key, value) =>
      ['started', 'created', 'ms'].includes(key) ? undefined : value,
    )
    return JSON.parse(site ? plain.replaceAll(new URL(url).host, 'SITE') : plain)
  } finally {
    await site?.close()
  }
}

let differences = 0
function compare(path, a, b, names = ['TypeScript', 'Rust']) {
  if (
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      compare(`${path}.${key}`, a[key], b[key], names)
  } else if (a !== b && ++differences <= 20) {
    const page = /^\.result\.pages\.(\d+)/.exec(path)?.[1]
    console.log(`✗ ${path}${page ? ' · ' + (left.result.pages[page]?.url ?? 'page absente') : ''}`)
    for (const [i, value] of [a, b].entries())
      console.log(`    ${names[i].padEnd(10)} ${JSON.stringify(value)?.slice(0, 200)}`)
  }
}

// Un serveur déjà lancé n’en reçoit qu’une à la fois.
const { TypeScript, Rust } = engines
const [left, right] = address
  ? [await visit(TypeScript), await visit(Rust)]
  : await Promise.all([visit(TypeScript), visit(Rust)])
compare('', left, right)

const { refus, pages = [], reasons = [] } = left.result
// Un serveur lent, ou de retour en moins de 15 s, doit être lu en entier. Avant sa première réponse, donc
// à la page de départ ou à robots.txt, il est attendu 5 s.
function patient(command) {
  const [, path, name, ms = 0] =
    /^(?:quand (\S+) )?(ralentit|redemarre|coupe)(?: (\d+))?$/.exec(command.trim()) ?? []
  if (name === 'ralentit') return true
  return name && path && Number(ms) < (path === '/' || path === '/robots.txt' ? 4_500 : 14_000)
}
const whole = !address && !login && !Object.keys(options).length && args.every(patient)
if (whole && refus) compare('.site', { refus: undefined }, { refus }, ['Attendu', 'Obtenu'])
else if (whole) {
  const paths = (list) => list.map((item) => new URL(item.url).pathname).join(' ')
  const { groups } = audit(left.result)
  const files = pages.flatMap((page) => page.resources?.checked ?? [])
  // Ce que contient le site, compté à la main. Deux moteurs d’accord peuvent se tromper ensemble.
  const known = {
    pages: javascript ? 19 : 18,
    application: javascript ? 'Titre créé par le script' : 'Chargement',
    erreurs: '/panne /supprimee',
    redirections: '/ancienne /boucle/a /boucle/b',
    noindex: '/brouillon',
    robots: '/prive',
    échecs: '/lourde',
    fichiers: '/absente.png',
  }
  const found = {
    pages: pages.length,
    application: pages.find((page) => page.url.endsWith('/application'))?.title,
    erreurs: paths(groups.broken),
    redirections: paths(groups.redirects),
    noindex: paths(groups.noindex),
    robots: paths(groups.robots),
    échecs: paths(groups.failed),
    fichiers: paths(files.filter((file) => file.status >= 400)),
  }
  compare('.site', known, found, ['Attendu', 'Obtenu'])
}
const failures = pages.filter((page) => page.error)
console.log(
  refus
    ? 'Visite refusée · ' + refus
    : `${pages.length} URL · ${
        failures.map((page) => page.error + ' ' + new URL(page.url).pathname).join(', ') ||
        'aucun échec'
      } · partiel ${reasons.join(', ') || 'non'}`,
)
if (!refus && !pages.length) throw new Error('Aucune page lue. Rien n’a été comparé.')
const verdict = `Mêmes audits, mêmes demandes (${left.demandes?.length ?? 'non suivies'})`
if (differences) console.log(`${differences} différence${differences > 1 ? 's' : ''}`)
else if (whole) console.log(`OK · ${verdict}, bilan attendu`)
// Dans cet état, l’outil ne sait pas ce qui est juste. Il ne dit donc pas OK.
else console.log(`${verdict}. Bilan à comparer au tableau de SKILL.md`)
process.exit(differences ? 1 : 0)
