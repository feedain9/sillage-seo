import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { locate, networks, startUrl } from './address.ts'
import { renderBudget } from './crawler.ts'
import { serverOrigin } from './server.ts'
import { shell } from './shell.ts'
import { maxResources } from './technical-collect.ts'
import type { Server } from './types.ts'
import { typedUrl, unowned } from './urls.ts'

export const maxProjectPages = 1000
const maxServers = 20
export const defaultProjectPages = 100

// Un nom d’hôte peut contenir $() ou des guillemets. L’origine finit dans une commande à coller.
const plainHost = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/

export function allowedOrigin(value: string) {
  if (!/^https?:\/\/[^/?#@\s\\]+\/?$/i.test(value))
    throw new Error(
      'Autorise une origine HTTP(S) unique sans chemin, identifiants, paramètres ni fragment.',
    )
  const url = startUrl(value)
  if (url.href !== url.origin + '/' || !plainHost.test(url.hostname))
    throw new Error('Origine non valide.')
  return url.origin
}

/** Origine d’un serveur demandé par un agent ou en ligne de commande. */
export function servedOrigin(value: string) {
  const origin = serverOrigin(value)
  if (!plainHost.test(new URL(origin).hostname)) throw new Error('Origine non valide.')
  return origin
}

const additions = ['scripts', 'external'] as const
/** Demandes qui s’ajoutent aux pages. Un accord plus ancien n’en couvre aucune qu’il n’annonçait pas. */
export type Additions = { [key in (typeof additions)[number]]?: boolean }
const everything: Additions = { scripts: true, external: true }
const added = {
  scripts: 'l’exécution des scripts',
  external: 'le contrôle des liens vers d’autres sites',
} as const satisfies Record<keyof Additions, string>
/** Ce que l’accord n’annonçait pas, en toutes lettres. */
export const uncovered = (wanted: Additions, grant?: Additions) =>
  additions
    .filter((key) => wanted[key] && !grant?.[key])
    .map((key) => added[key])
    .join(' ni ')
/** Site en ligne choisi pour le projet. */
export type Grant = { origin: string; maxPages: number } & Additions
/**
 * Serveur ouvert aux agents du projet. Sans origine, tous ceux de ce Mac, parce que chaque
 * worktree a son port. Sinon, une origine exacte et le réseau où la personne l’a acceptée.
 */
export type Served = ({ network: 'local' } | (Server & { maxPages: number })) & Additions
type Access = { site?: Grant; servers: Served[] }

/** Demandes qui s’ajoutent aux pages. Les mêmes mots les annoncent avant et après l’accord. */
export function extras(network: Server['network'], { scripts, external }: Additions = everything) {
  const links = external ? ` et ${maxResources} liens vers d’autres sites` : ''
  const files = `plus ${maxResources} images, CSS et JavaScript${links} si leur contrôle est demandé`
  const { requests } = renderBudget(network !== 'public')
  return files + (scripts ? `, et ${requests} fichiers par page si ses scripts sont exécutés` : '')
}

const pageLimit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxProjectPages
const fields = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
  return value as Record<string, unknown>
}
const covered = (data: Record<string, unknown>): Additions =>
  Object.fromEntries(additions.filter((key) => data[key] === true).map((key) => [key, true]))
function siteOf(data: Record<string, unknown>): Grant {
  const { origin, maxPages } = data
  if (typeof origin !== 'string' || !pageLimit(maxPages)) throw new Error()
  return { origin: allowedOrigin(origin), maxPages, ...covered(data) }
}
function serverOf(value: unknown): Served {
  const data = fields(value)
  const { network: found, origin, maxPages } = data
  if (found === 'local' && origin === undefined) return { network: found, ...covered(data) }
  const network = networks.find((name) => name === found)
  if (!network || !pageLimit(maxPages)) throw new Error()
  if (typeof origin !== 'string' || servedOrigin(origin) !== origin) throw new Error()
  return { origin, network, maxPages, ...covered(data) }
}

function smallFile(path: string) {
  const file = lstatSync(path)
  if (!file.isFile() || file.size > 8192) throw new Error()
  return readFileSync(path, 'utf8').trim()
}

// Les worktrees d’un dépôt partagent le choix du site. Un fichier .git copié dans un
// autre dossier ne suffit pas. Le dépôt désigné doit aussi déclarer ce worktree.
function repository(root: string) {
  const dot = join(root, '.git')
  try {
    if (lstatSync(dot).isDirectory()) return realpathSync(dot)
    const target = /^gitdir: ([^\r\n]+)$/.exec(smallFile(dot))?.[1]
    if (!target) return root
    const admin = realpathSync(resolve(root, target))
    const common = realpathSync(resolve(admin, smallFile(join(admin, 'commondir'))))
    const declared = realpathSync(resolve(admin, smallFile(join(admin, 'gitdir'))))
    if (dirname(admin) === join(common, 'worktrees') && declared === realpathSync(dot)) return common
  } catch {
    // Dossier sans dépôt, sous-module ou lien incomplet. Le choix reste propre à ce dossier.
  }
  return root
}

/** Le choix est enregistré hors du projet. Aucun fichier du dépôt ne peut l’accorder. */
export function workspace(directory = process.cwd(), home = homedir()) {
  if (!isAbsolute(directory)) throw new Error('Indique le chemin absolu du projet.')
  const cwd = realpathSync(directory)
  let root = cwd
  while (!existsSync(join(root, '.git'))) {
    const parent = dirname(root)
    if (parent === root) {
      root = cwd
      break
    }
    root = parent
  }
  const project = repository(root)
  const stat = statSync(project, { bigint: true })
  if (!stat.isDirectory()) throw new Error('Dossier du projet introuvable.')
  const key = createHash('sha256')
    .update(JSON.stringify([project, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]))
    .digest('hex')
  const dir = join(home, '.config', 'sillage', 'projects')
  const path = join(dir, key + '.json')
  // Un dépôt placé à la racine du dossier personnel engloberait tous les autres projets.
  const eligible = root !== dirname(root) && root !== realpathSync(home)
  const name = basename(basename(project) === '.git' ? dirname(project) : project).replace(/\.git$/, '')

  function access(): Access {
    if (!eligible) return { servers: [] }
    try {
      const { servers = [], ...data } = fields(JSON.parse(smallFile(path)))
      if (!Array.isArray(servers) || servers.length > maxServers) throw new Error()
      // Un choix sans site n’existe que pour des serveurs. Autrement, le fichier est abîmé.
      const site = 'origin' in data || !servers.length ? siteOf(data) : undefined
      return { site, servers: servers.map(serverOf) }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { servers: [] }
      throw new Error('Choix du site illisible. Exécute sillage-mcp reset dans le projet.')
    }
  }
  function write({ site, servers }: Access) {
    if (!eligible) throw new Error('Choisis un dossier de projet distinct du dossier personnel.')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temporary = join(dir, randomUUID() + '.tmp')
    const data = JSON.stringify({ ...site, ...(servers.length ? { servers } : {}) })
    try {
      writeFileSync(temporary, data + '\n', { flag: 'wx', mode: 0o600 })
      renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  const limited = (maxPages: number) => {
    if (!pageLimit(maxPages))
      throw new Error(`La limite doit être comprise entre 1 et ${maxProjectPages} URL.`)
    return maxPages
  }
  function site(value: string, maxPages = defaultProjectPages): Grant {
    const grant = { origin: allowedOrigin(value), maxPages: limited(maxPages), ...everything }
    // Un choix devenu illisible est remplacé. Il n’accorde déjà plus rien.
    let servers: Served[] = []
    try {
      servers = access().servers
    } catch {}
    write({ site: grant, servers })
    return grant
  }
  /** Ajoute un serveur sans toucher au site en ligne. */
  function serve({ origin, network }: Server, maxPages = defaultProjectPages): Served {
    // localhost vaut pour tous les ports. Un nom de domaine qui mène à ce Mac ne vaut que pour lui.
    const added: Served =
      network === 'local' && unowned(new URL(origin))
        ? { network, ...everything }
        : { origin, network, maxPages: limited(maxPages), ...everything }
    const { site, servers } = access()
    const place = (s: Served) => ('origin' in s ? s.origin : undefined)
    const others = servers.filter((s) => place(s) !== place(added))
    if (others.length >= maxServers)
      throw new Error('Trop de serveurs autorisés. Exécute sillage-mcp reset puis recommence.')
    write({ site, servers: [...others, added] })
    return added
  }
  /** Accord qui couvre ce serveur, le plus précis d’abord. */
  function allows({ origin, network }: Server) {
    const here = access().servers.filter((s) => s.network === network)
    return here.find((s) => 'origin' in s && s.origin === origin) ?? here.find((s) => !('origin' in s))
  }
  const reset = () => rmSync(path, { force: true })
  return { name, home, access, read: () => access().site, site, serve, allows, reset }
}
export type Project = ReturnType<typeof workspace>

/** Le lanceur installé transmet son chemin. Sinon, la commande documentée suffit. */
export function commandName() {
  const command = process.env.SILLAGE_MCP_COMMAND
  return command && isAbsolute(command) ? shell(command) : 'sillage-mcp'
}

export async function projectCommand([command, ...args]: string[]) {
  const project = workspace()
  if (command === 'site' || command === 'server') {
    const [address = '', option, limit] = args
    if (
      args.length !== 1 &&
      !(args.length === 3 && option === '--max-pages' && /^[1-9]\d{0,4}$/.test(limit))
    )
      throw new Error(
        `Usage · sillage-mcp ${command} ${command === 'site' ? 'https://example.org' : 'localhost'} [--max-pages 100]`,
      )
    const maxPages = limit === undefined ? undefined : Number(limit)
    const value = typedUrl(address)
    // localhost, sans rien d’autre, désigne tous les serveurs de ce Mac.
    if (command === 'server') project.serve(await locate(servedOrigin(value)), maxPages)
    else {
      const url = URL.parse(value)
      // Les noms en .test passent pour publics. Ils désignent souvent un serveur de ce Mac.
      const near = url && unowned(url) ? await locate(value).catch(() => undefined) : undefined
      if (near && near.network !== 'public')
        throw new Error(
          `${near.origin} n’est pas un site en ligne. Pour l’autoriser, exécute ${commandName()} server ${shell(near.origin)}`,
        )
      project.site(value, maxPages)
    }
  } else if (args.length) throw new Error('Cette commande ne prend aucun argument.')
  else if (command === 'reset') project.reset()
  const { site, servers } = project.access()
  const local = servers.find((s) => !('origin' in s))
  const others = servers.flatMap((s) => ('origin' in s ? [s] : []))
  const open = [
    ...(site
      ? [
          `${site.origin}, ${site.maxPages} URL au plus par crawl, ${extras('public', site)}, et lire ses audits enregistrés dans Sillage, avec ton tri des problèmes`,
        ]
      : []),
    ...(local
      ? [
          `tous les serveurs web de ce Mac, ${maxProjectPages} URL au plus par crawl, ${extras('local', local)}`,
        ]
      : []),
    ...others.map((s) => `${s.origin}, ${s.maxPages} URL au plus par crawl, ${extras(s.network, s)}`),
  ]
  return {
    project: project.name,
    allowedOrigin: site?.origin ?? null,
    maxPages: site?.maxPages ?? null,
    localServers: !!local,
    servers: others,
    message: open.length
      ? `Les agents lancés dans ce projet et ses worktrees peuvent explorer ${open.join(' · ')}. Chaque crawl s’ajoute à l’historique de Sillage Native. Aucune reconnexion n’est nécessaire. Retrait avec ${commandName()} reset.`
      : `Aucun site autorisé pour ce projet. Les agents ne voient que la démonstration. Autorisation avec ${commandName()} site https://example.org, ou ${commandName()} server localhost pour les serveurs de ce Mac.`,
  }
}
