import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import { quote, shell } from './shell.ts'

const marker = '# Lanceur Sillage MCP'
// Dans ses terminaux, Paradev place devant chaque agent un relais qui impose son compte par défaut.
const relay = '# Superset agent-wrapper'
const description =
  'Audit SEO technique du site du projet avec Sillage · crawl, liens cassés, redirections, canoniques, sitemap, contenus, données structurées, visibilité IA.'
const names = ['codex', 'claude', 'paradev'] as const
type Name = (typeof names)[number]
type Env = Record<string, string | undefined>
type Account = { config: string; env?: Env }
type Step = { client: string; state: string; detail?: string }

/** Le chemin reste le même quand Sillage est mis à jour. Les clients n’ont pas à être reconfigurés. */
export function launcherScript(fallback?: string[]) {
  return `#!/bin/sh
${marker} · recréé par sillage-mcp install
set -eu
export SILLAGE_MCP_COMMAND="$0"
for base in "$HOME/Applications" /Applications; do
  resources="$base/Sillage Native.app/Contents/Resources"
  if [ -x "$resources/node" ] && [ -f "$resources/sillage-mcp.cjs" ]; then
    exec "$resources/node" "$resources/sillage-mcp.cjs" "$@"
  fi
done
${fallback ? 'exec ' + fallback.map(quote).join(' ') + ' "$@"' : "echo 'Installe Sillage Native dans Applications.' >&2\nexit 3"}
`
}

/** Commandes officielles de chaque client. Lui seul modifie ses fichiers. */
const commands = (server: string[]) =>
  ({
    codex: {
      label: 'Codex',
      add: ['codex', 'mcp', 'add', 'sillage', '--', ...server],
      remove: ['codex', 'mcp', 'remove', 'sillage'],
    },
    claude: {
      label: 'Claude Code',
      add: [
        ...['claude', 'mcp', 'add', '--transport', 'stdio', '--scope', 'user', 'sillage', '--'],
        ...server,
      ],
      remove: ['claude', 'mcp', 'remove', '--scope', 'user', 'sillage'],
    },
    // Les outils se chargent à la demande. Les autres projets ne paient pas leur description.
    paradev: {
      label: 'Paradev',
      add: [
        ...['pdev', 'mcp', 'add', 'sillage', '--exposure', 'deferred', '--description', description],
        ...['--', ...server],
      ],
      remove: ['pdev', 'mcp', 'remove', 'sillage'],
    },
  }) satisfies Record<Name, { label: string; add: string[]; remove: string[] }>

/** Fichiers où chaque client garde ses serveurs, un par compte. */
function accounts(home: string): Record<Name, Account[]> {
  const dirs = (prefix: string) =>
    readdirSync(home)
      .filter((name) => name.startsWith(prefix))
      .map((name) => join(home, name))
  const codex = process.env.CODEX_HOME || join(home, '.codex')
  // Un compte déconnecté n’a plus d’auth.json, mais garde ses serveurs.
  const others = dirs('.codex').filter(
    (dir) => dir !== codex && ['auth.json', 'config.toml'].some((name) => existsSync(join(dir, name))),
  )
  // Claude Code lit ~/.claude.json quand la variable est absente.
  const claude = new Map<string, string | undefined>()
  const main = join(home, '.claude.json')
  if (existsSync(main)) claude.set(realpathSync(main), undefined)
  for (const dir of [...dirs('.claude-'), process.env.CLAUDE_CONFIG_DIR]) {
    const path = dir && join(dir, '.claude.json')
    if (path && existsSync(path) && !claude.has(realpathSync(path))) claude.set(realpathSync(path), dir)
  }
  if (!claude.size) claude.set(main, undefined)
  return {
    codex: [
      { config: join(codex, 'config.toml') },
      ...others.map((dir) => ({ config: join(dir, 'config.toml'), env: { CODEX_HOME: dir } })),
    ],
    claude: [...claude].map(([config, dir]) => ({ config, env: { CLAUDE_CONFIG_DIR: dir } })),
    paradev: [{ config: join(home, '.paradev', 'agent', 'mcp.json') }],
  }
}

function head(path: string) {
  const file = openSync(path, 'r')
  try {
    const bytes = Buffer.alloc(512)
    return bytes.toString('latin1', 0, readSync(file, bytes))
  } finally {
    closeSync(file)
  }
}

// Ni un exécutable des dépendances du projet, ni un relais ne doivent passer pour le vrai client.
function locate(command: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir) || dir.split(sep).includes('node_modules')) continue
    const path = join(dir, command)
    try {
      accessSync(path, constants.X_OK)
      if (!head(path).includes(relay)) return path
    } catch {
      // Dossier suivant.
    }
  }
}

function execute(path: string, args: string[], home: string, env: Env = {}, input?: string) {
  return new Promise<{ ok: boolean; output: string }>((resolve) => {
    const child = execFile(
      path,
      args,
      { cwd: home, env: { ...process.env, ...env }, timeout: 30_000, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({ ok: !error, output: (error && stderr.trim() ? stderr : stdout).trim() }),
    )
    // Un client qui se ferme sans lire son entrée a déjà donné sa réponse par son code de sortie.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function registered(path: string): { command?: unknown; args?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')).mcpServers?.sillage
  } catch {
    return undefined
  }
}

/** Un fichier présent mais illisible peut encore citer le lanceur. */
function cites(path: string, launcher: string) {
  try {
    return existsSync(path) && readFileSync(path, 'utf8').includes(launcher)
  } catch {
    return true
  }
}

async function writeLauncher(path: string, content: string, home: string) {
  if (existsSync(path) && !readFileSync(path, 'utf8').includes(marker))
    throw new Error(`Un autre programme occupe ${path}. Déplace-le avant l’installation.`)
  mkdirSync(dirname(path), { recursive: true })
  const temporary = path + '.' + randomUUID()
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o755 })
    // Des clients démarrent peut-être déjà le lanceur en place. Le nouveau doit d’abord répondre.
    const { ok, output } = await execute(temporary, ['status'], home)
    if (!ok)
      throw new Error(
        output.startsWith('Installe Sillage')
          ? output
          : 'La version installée de Sillage Native ne propose pas encore les sites par projet. Mets l’application à jour puis recommence.',
      )
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/** Inscrit le serveur dans les agents de ce compte, avec leurs propres commandes. */
export async function installCommand([command, ...args]: string[], home = homedir()) {
  const remove = command === 'uninstall'
  const dry = args.includes('--dry-run')
  const chosen = args.filter((arg) => arg !== '--dry-run')
  if (args.length - chosen.length > 1 || chosen.some((name) => !names.includes(name as Name)))
    throw new Error(`Usage · sillage-mcp ${command} [${names.join('] [')}] [--dry-run]`)
  const launcher = join(home, '.local', 'bin', 'sillage-mcp')
  const clients = commands([launcher, '--workspace'])
  const steps: Step[] = []
  const short = (path: string) => path.replace(realpathSync(home), '~').replace(home, '~')

  if (!remove && !dry) {
    // Depuis les sources, aucun bundle ne contient ce fichier. Rejouer alors la même commande.
    const invoked = process.argv.slice(1, process.argv.indexOf(command))
    const packaged = process.execPath.includes('.app/Contents/Resources/')
    const script = launcherScript(packaged ? undefined : [process.execPath, ...invoked])
    await writeLauncher(launcher, script, home)
  }

  async function run(name: Name, action: 'add' | 'remove', path: string, { config, env }: Account) {
    const client = `${clients[name].label} · ${short(config)}`
    const argv = clients[name][action]
    if (dry) return { client, state: 'prévu', detail: argv.map(shell).join(' ') }
    const { ok, output } = await execute(path, argv.slice(1), home, env)
    // Codex et Paradev répondent ainsi quand rien n’est inscrit, avec ou sans code d’erreur.
    if (action === 'remove' && /^No (?:global )?MCP server named /m.test(output))
      return { client, state: 'absent' }
    if (!ok) return { client, state: 'échec', detail: output.split('\n')[0].slice(0, 300) }
    if (cites(config, launcher) !== (action === 'add'))
      return {
        client,
        state: 'à vérifier',
        detail: `Commande acceptée, mais ce fichier ${action === 'add' ? 'ne cite pas' : 'cite encore'} ${short(launcher)}.`,
      }
    return { client, state: action === 'add' ? 'inscrit' : 'retiré' }
  }

  // Claude Code refuse de remplacer une inscription. Il faut la retirer d’abord.
  async function claude(path: string, account: Account): Promise<Step> {
    const client = `${clients.claude.label} · ${short(account.config)}`
    const current = registered(account.config)
    if (remove) return current ? run('claude', 'remove', path, account) : { client, state: 'absent' }
    if (current?.command === launcher && String(current.args) === '--workspace')
      return { client, state: 'déjà inscrit' }
    if (!current) return run('claude', 'add', path, account)
    const removed = await run('claude', 'remove', path, account)
    if (removed.state === 'échec') return removed
    const added = await run('claude', 'add', path, account)
    if (dry) return { ...added, detail: `${removed.detail} && ${added.detail}` }
    if (added.state !== 'échec') return added
    // L’ancienne inscription fonctionnait peut-être. Elle peut contenir un jeton, donc pas d’argument.
    const restore = ['mcp', 'add-json', '--scope', 'user', 'sillage', '-']
    const { ok } = await execute(path, restore, home, account.env, JSON.stringify(current))
    const detail = `${added.detail} · ancienne inscription ${ok ? 'rétablie' : 'perdue'}`
    return { ...added, detail }
  }

  for (const name of names) {
    if (chosen.length && !chosen.includes(name)) continue
    const path = locate(clients[name].add[0])
    if (!path) {
      steps.push({ client: clients[name].label, state: 'non installé' })
      continue
    }
    for (const account of accounts(home)[name])
      steps.push(
        await (name === 'claude'
          ? claude(path, account)
          : run(name, remove ? 'remove' : 'add', path, account)),
      )
  }
  // Un client encore inscrit démarre ce lanceur, même si sa commande est introuvable ici.
  const files = remove && !dry ? Object.values(accounts(home)).flat() : []
  const users = files.map(({ config }) => config).filter((path) => cites(path, launcher))
  const failed = steps.some(({ state }) => state === 'échec')
  const last = remove && !dry && !chosen.length && !users.length && !failed
  if (last && existsSync(launcher) && readFileSync(launcher, 'utf8').includes(marker)) rmSync(launcher)
  return {
    launcher: last ? null : launcher,
    clients: steps,
    ...(remove
      ? users.length && {
          next: `Lanceur conservé. Il est encore cité dans ${users.map(short).join(', ')}.`,
        }
      : {
          other: { mcpServers: { sillage: { command: launcher, args: ['--workspace'] } } },
          next: `Ouvre une nouvelle session de l’agent dans un projet, puis demande-lui d’auditer son site. ${launcher} site https://example.org autorise un site d’avance.`,
        }),
  }
}
