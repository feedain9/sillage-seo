import { codexModels } from './codex-models.ts'
import { claudeModels } from './claude-models.ts'
import {
  defaults,
  extendedEffort,
  fallbackCatalog,
  isEffort,
  isModelId,
  type Catalog,
  type ModelOptions,
} from './model-options.ts'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join, normalize, sep } from 'node:path'

export type Provider = 'codex' | 'claude'
type Status = { id: Provider; installed: boolean; connected: boolean; version: string }

const codexDisabled = [
  'shell_tool',
  'shell_snapshot',
  'hooks',
  'plugins',
  'apps',
  'computer_use',
  'browser_use',
  'browser_use_external',
  'in_app_browser',
  'image_generation',
  'view_image',
  'memories',
  'multi_agent_v2',
  'goals',
]
const args: Record<Provider, string[]> = {
  codex: [
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '--skip-git-repo-check',
    '--no-subagents',
    '--json',
    ...codexDisabled.flatMap((feature) => ['--disable', feature]),
    '-c',
    'web_search="disabled"',
    '-c',
    'approval_policy="never"',
    '-',
  ],
  claude: [
    '-p',
    '--safe-mode',
    '--restricted',
    '--tools',
    '',
    '--strict-mcp-config',
    '--disallowedTools',
    'mcp__*',
    '--no-session-persistence',
    '--output-format',
    'json',
  ],
}

// Sur macOS, Claude Code identifie sa session avec USER. Un profil de test
// dont HOME est isolé ne doit pas hériter du compte système par défaut.
function claudeUser() {
  if (process.env.USER) return process.env.USER
  if (process.platform !== 'darwin') return undefined
  const account = userInfo()
  return account.homedir === process.env.HOME ? account.username : undefined
}

// Exclure les exécutables injectés par npm dans le projet et les secrets du processus hôte.
function environment(id: Provider): NodeJS.ProcessEnv {
  const dirs = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map(normalize)
    .filter((dir) => dir !== process.cwd() && !dir.split(sep).includes('node_modules'))
  // Only delegate the CLI's own profile directory. Never parse credential files or pass host API keys.
  const homeKey = id === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const profile = process.env[homeKey]
  if (profile && !isAbsolute(profile)) throw new Error('Dossier du profil non absolu.')
  return {
    HOME: process.env.HOME,
    USER: id === 'claude' ? claudeUser() : undefined,
    PATH: dirs.join(delimiter),
    LANG: 'en_US.UTF-8',
    TMPDIR: process.env.TMPDIR,
    [homeKey]: profile || undefined,
  }
}

// Le CLI gère ses identifiants. Le prompt passe uniquement par stdin et stderr
// n'est jamais propagé à l'interface (détails de compte ou de configuration).
async function run(
  id: Provider,
  argv: string[],
  input?: string,
  signal?: AbortSignal,
  timeoutMs = 90_000,
) {
  const cwd = await mkdtemp(join(tmpdir(), 'seo-chat-'))
  const timeout = AbortSignal.timeout(input === undefined ? 15_000 : timeoutMs)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    return await new Promise<string>((resolve, reject) => {
      stop.throwIfAborted()
      const child = spawn(id, argv, {
        cwd,
        env: environment(id),
        shell: false,
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      const chunks: Buffer[] = []
      let bytes = 0
      let tooLarge = false
      const terminate = () => {
        // Le lanceur Codex peut avoir démarré un second processus.
        if (!child.pid) return
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
      stop.addEventListener('abort', terminate, { once: true })
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes <= 256 * 1024) chunks.push(chunk)
        else if (!tooLarge) {
          tooLarge = true
          terminate()
        }
      })
      // Un binaire qui quitte avant la lecture de stdin peut émettre EPIPE.
      child.stdin.on('error', () => terminate())
      child.stdout.on('error', () => terminate())
      child.on('error', reject)
      child.once('close', (code) => {
        stop.removeEventListener('abort', terminate)
        if (stop.aborted) reject(stop.reason)
        else if (tooLarge) reject(new RangeError())
        else if (code !== 0) reject(new Error())
        else resolve(Buffer.concat(chunks).toString('utf8'))
      })
      child.stdin.end(input)
    })
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

async function connected(id: Provider, signal?: AbortSignal) {
  if (id === 'claude') {
    const raw = await run(
      id,
      ['--safe-mode', '--strict-mcp-config', 'auth', 'status', '--json'],
      undefined,
      signal,
    )
    return JSON.parse(raw)?.loggedIn === true
  }
  await run(id, ['login', 'status'], undefined, signal)
  return true // Le code de sortie de codex login status indique l'état.
}

export async function providers(): Promise<Status[]> {
  return Promise.all(
    (['codex', 'claude'] as const).map(async (id) => {
      const output = await run(id, ['--version']).catch(() => '')
      const version = output.match(/\b\d+\.\d+\.\d+\b/)?.[0] ?? ''
      return {
        id,
        version,
        installed: Boolean(version),
        connected: Boolean(version) && (await connected(id).catch(() => false)),
      }
    }),
  )
}

type Cached = { time: number; result: Promise<Catalog> }
const catalogs = new Map<Provider, Cached>()
export function modelCatalog(id: Provider, refresh = false): Promise<Catalog> {
  if (id !== 'codex' && id !== 'claude') throw new Error('Assistant inconnu.')
  const cached = catalogs.get(id)
  if (!refresh && cached && Date.now() - cached.time < 300000) return cached.result
  const result = discoverModels(id)
  catalogs.set(id, { time: Date.now(), result })
  return result
}
async function discoverModels(id: Provider): Promise<Catalog> {
  try {
    const values = await (id === 'codex' ? codexModels : claudeModels)(environment(id))
    const models = values
      .filter((m) => isModelId(m.id))
      .map((m) => ({ ...m, efforts: m.efforts.filter((e) => !!e && isEffort(e)) }))
    if (models.length) return { source: 'cli', models }
  } catch {
    /* Keep the CLI default available when metadata cannot be loaded. */
  }
  return fallbackCatalog(id)
}

function agentArgs(id: Provider, options: ModelOptions) {
  const { model, effort } = options
  if (!isModelId(model) || !isEffort(effort)) throw new Error('Réglages du modèle invalides.')
  const selection = model ? ['--model', model] : []
  if (effort) {
    if (id === 'codex') selection.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort))
    else selection.push('--effort', effort)
  }
  return id === 'codex'
    ? [...args.codex.slice(0, -1), ...selection, '-']
    : [...args.claude, ...selection]
}

function answer(id: Provider, output: string): string {
  let text: unknown
  if (id === 'claude') {
    const event = JSON.parse(output)
    if (event?.type === 'result' && event.is_error === false && event.subtype === 'success') {
      text = event.result
    }
  } else {
    let completed = false
    for (const line of output.trim().split(/\r?\n/)) {
      const event = JSON.parse(line)
      if (event?.type === 'turn.failed' || event?.type === 'error') throw new Error()
      if (event?.type === 'item.completed' && event.item?.type === 'agent_message') {
        text = event.item.text
      }
      if (event?.type === 'turn.completed') completed = true
    }
    if (!completed) throw new Error()
  }
  if (typeof text !== 'string' || !text.trim()) throw new Error()
  return text.trim()
}

export async function askAgent(
  provider: Provider,
  prompt: string,
  signal?: AbortSignal,
  options: ModelOptions = defaults,
): Promise<string> {
  if (provider !== 'codex' && provider !== 'claude') throw new Error('Assistant inconnu.')
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 64 * 1024) {
    throw new Error('La demande doit contenir entre 1 octet et 64 Kio.')
  }
  const name = provider === 'codex' ? 'Codex' : 'Claude Code'
  const login = provider === 'codex' ? 'codex login' : 'claude auth login'
  const argv = agentArgs(provider, options)
  const timeoutMs = extendedEffort(options.effort) ? 600_000 : 90_000
  const ready = !signal?.aborted && (await connected(provider, signal).catch(() => false))
  if (signal?.aborted) throw new Error('Demande annulée.')
  if (!ready) throw new Error(`${name} indisponible. Vérifiez son installation et lancez « ${login} ».`)
  try {
    return answer(provider, await run(provider, argv, prompt, signal, timeoutMs))
  } catch (error) {
    if (signal?.aborted) throw new Error('Demande annulée.')
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`${name} n’a pas répondu dans les ${timeoutMs / 1000} secondes.`)
    }
    if (error instanceof RangeError) throw new Error(`Réponse de ${name} trop volumineuse.`)
    throw new Error(`Échec de ${name}. Vérifiez la version du CLI, la connexion et le quota.`)
  }
}
