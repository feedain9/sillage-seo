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
import { startUrl } from './crawler.ts'
import { shell } from './shell.ts'
import { maxResources } from './technical-collect.ts'

export const maxProjectPages = 1000
export const defaultProjectPages = 100

export function allowedOrigin(value: string) {
  if (!/^https?:\/\/[^/?#@\s\\]+\/?$/i.test(value))
    throw new Error(
      'Autorise une origine HTTP(S) unique sans chemin, identifiants, paramètres ni fragment.',
    )
  const url = startUrl(value)
  // Un nom d’hôte peut contenir $() ou des guillemets. L’origine finit dans une commande à coller.
  if (url.href !== url.origin + '/' || !/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(url.hostname))
    throw new Error('Origine non valide.')
  return url.origin
}

export type Grant = { origin: string; maxPages: number }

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

  function read(): Grant | undefined {
    if (!eligible) return undefined
    try {
      const data: unknown = JSON.parse(smallFile(path))
      if (
        !data ||
        typeof data !== 'object' ||
        !('origin' in data) ||
        typeof data.origin !== 'string' ||
        !('maxPages' in data) ||
        typeof data.maxPages !== 'number' ||
        !Number.isInteger(data.maxPages) ||
        data.maxPages < 1 ||
        data.maxPages > maxProjectPages
      )
        throw new Error()
      return { origin: allowedOrigin(data.origin), maxPages: data.maxPages }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new Error('Choix du site illisible. Exécute sillage-mcp reset dans le projet.')
    }
  }
  function site(value: string, maxPages = defaultProjectPages): Grant {
    const grant = { origin: allowedOrigin(value), maxPages }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > maxProjectPages)
      throw new Error(`La limite doit être comprise entre 1 et ${maxProjectPages} URL.`)
    if (!eligible) throw new Error('Choisis un dossier de projet distinct du dossier personnel.')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temporary = join(dir, randomUUID() + '.tmp')
    try {
      writeFileSync(temporary, JSON.stringify(grant) + '\n', { flag: 'wx', mode: 0o600 })
      renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
    return grant
  }
  return { name, home, read, site, reset: () => rmSync(path, { force: true }) }
}
export type Project = ReturnType<typeof workspace>

/** Le lanceur installé transmet son chemin. Sinon, la commande documentée suffit. */
export function commandName() {
  const command = process.env.SILLAGE_MCP_COMMAND
  return command && isAbsolute(command) ? shell(command) : 'sillage-mcp'
}

export function projectCommand([command, ...args]: string[]) {
  const project = workspace()
  if (command === 'site') {
    const limit = args[2]
    if (
      args.length !== 1 &&
      !(args.length === 3 && args[1] === '--max-pages' && /^[1-9]\d{0,4}$/.test(limit))
    )
      throw new Error('Usage · sillage-mcp site https://example.org [--max-pages 100]')
    project.site(args[0], limit === undefined ? undefined : Number(limit))
  } else if (args.length) throw new Error('Cette commande ne prend aucun argument.')
  else if (command === 'reset') project.reset()
  const grant = project.read()
  return {
    project: project.name,
    allowedOrigin: grant?.origin ?? null,
    maxPages: grant?.maxPages ?? null,
    message: grant
      ? `Les agents lancés dans ce projet et ses worktrees peuvent explorer ${grant.origin}, ${grant.maxPages} URL au plus par crawl, plus ${maxResources} images, CSS et JavaScript si leur contrôle est demandé, et lire ses audits enregistrés dans Sillage. Aucune reconnexion n’est nécessaire. Retrait avec ${commandName()} reset.`
      : `Aucun site autorisé pour ce projet. Les agents ne voient que la démonstration. Autorisation avec ${commandName()} site https://example.org.`,
  }
}
