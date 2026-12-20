import { codexModels } from './codex-models.ts'
import { diagnose, ProviderError } from './provider-errors.ts'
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
    '--verbose',
    '--output-format',
    'stream-json',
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
type Execution = { ok: boolean; stdout: string; stderr: string }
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
    return await new Promise<Execution>((resolve, reject) => {
      stop.throwIfAborted()
      const child = spawn(id, argv, {
        cwd,
        env: environment(id),
        shell: false,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stderr = ''
      const chunks: Buffer[] = []
      let bytes = 0
      let tooLarge = false
      const terminate = () => {
        // Le lanceur Codex peut avoir démarré un second processus.
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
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
      // Garder uniquement la fin du diagnostic, même si le programme écrit en boucle.
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-16 * 1024)
      })
      child.stderr.on('error', () => terminate())
      // Un binaire qui quitte avant la lecture de stdin peut émettre EPIPE.
      child.stdin.on('error', () => terminate())
      child.stdout.on('error', () => terminate())
      child.on('error', reject)
      child.once('close', (code) => {
        stop.removeEventListener('abort', terminate)
        if (stop.aborted) reject(stop.reason)
        else if (tooLarge) reject(new ProviderError(id, 'too_large'))
        else resolve({ ok: code === 0, stdout: Buffer.concat(chunks).toString('utf8'), stderr })
      })
      child.stdin.end(input)
    })
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

async function connected(id: Provider, signal?: AbortSignal) {
  const argv =
    id === 'claude'
      ? ['--safe-mode', '--strict-mcp-config', 'auth', 'status', '--json']
      : ['login', 'status']
  const result = await run(id, argv, undefined, signal)
  if (!result.ok) throw diagnose(id, [], result.stderr, 'auth')
  if (id === 'codex') return true
  return JSON.parse(result.stdout)?.loggedIn === true
}

export async function providers(): Promise<Status[]> {
  return Promise.all(
    (['codex', 'claude'] as const).map(async (id) => {
      const output = await run(id, ['--version'])
        .then((r) => (r.ok ? r.stdout : ''))
        .catch(() => '')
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

function answer(id: Provider, { ok, stdout, stderr }: Execution): string {
  let text: unknown
  let completed = false
  let failed = false
  const failures: unknown[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      failed = true
      if (!ok) failures.push(line)
      continue
    }
    // Ne jamais inspecter les textes générés, les informations de compte ou
    // le raisonnement pour en déduire un quota. Seuls les échecs font foi.
    if (event?.type === 'error') failures.push(event)
    if (id === 'claude') {
      if (event?.type === 'rate_limit_event' && event.rate_limit_info?.status === 'rejected') {
        failures.push(event.rate_limit_info)
      }
      if (event?.type === 'assistant' && event.error) failures.push(event.error)
      if (event?.type !== 'result') continue
      if (event.is_error === false && event.subtype === 'success') {
        text = event.result
        completed = true
      } else {
        failed = true
        failures.push(event)
      }
    } else {
      if (event?.type === 'turn.failed') {
        failures.push(event)
        failed = true
      }
      if (event?.type === 'item.completed' && event.item?.type === 'agent_message') {
        text = event.item.text
        completed = false
      }
      if (event?.type === 'turn.completed') completed = true
    }
  }
  if (ok && completed && !failed && typeof text === 'string' && text.trim()) return text.trim()
  throw diagnose(id, failures, stderr)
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
  const argv = agentArgs(provider, options)
  const timeoutMs = extendedEffort(options.effort) ? 600_000 : 90_000
  try {
    signal?.throwIfAborted()
    if (!(await connected(provider, signal))) throw new ProviderError(provider, 'auth')
    return answer(provider, await run(provider, argv, prompt, signal, timeoutMs))
  } catch (error) {
    if (signal?.aborted) throw new ProviderError(provider, 'cancelled')
    if (error instanceof ProviderError) throw error
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new ProviderError(provider, 'timeout')
    }
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'EACCES', 'ENOEXEC'].includes(String(error.code))
    ) {
      throw new ProviderError(provider, 'configuration')
    }
    throw new ProviderError(provider, 'unknown')
  }
}
