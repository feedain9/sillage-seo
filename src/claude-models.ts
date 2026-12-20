import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { AgentModel as Model } from './model-options.ts'

const supported = ['low', 'medium', 'high', 'xhigh', 'max']
const requestId = 'sillage-init'
// Only initialize the control channel. Never send a user message or supply a prompt.
const initialize =
  JSON.stringify({
    type: 'control_request',
    request_id: requestId,
    request: { subtype: 'initialize', hooks: null, skills: [] },
  }) + '\n'

const args = [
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
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
]

// Never use arbitrary display names or descriptions. They can identify a custom gateway.
function modelName(id: unknown) {
  if (typeof id !== 'string' || id.length > 72) return
  const parts =
    /^(?:claude-)?(opus|sonnet|fable|haiku)(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:-\d{8})?(\[1m\])?$/.exec(id)
  if (!parts) return
  const [, family, major, minor, long] = parts
  const name = family[0].toUpperCase() + family.slice(1)
  return name + (major ? ' ' + major + (minor ? '.' + minor : '') : '') + (long ? ' · 1M' : '')
}

function parseModels(lines: string): Model[] {
  for (const line of lines.split('\n')) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    const result = event?.response
    if (event?.type !== 'control_response' || result?.request_id !== requestId) continue
    const models = result.response?.models
    if (result.subtype !== 'success' || !Array.isArray(models) || models.length > 128) return []
    const catalog = new Map<string, Model>()
    for (const model of models) {
      const value = model?.value
      const isDefault = value === 'default'
      const name = modelName(value)
      if (!isDefault && !name) continue
      const id = isDefault ? '' : value
      if (catalog.has(id)) continue
      const resolved = modelName(model.resolvedModel)
      const label = isDefault
        ? resolved
          ? 'Par défaut · ' + resolved
          : 'Par défaut'
        : resolved && !value.endsWith('[1m]')
          ? resolved
          : name!
      const levels = model.supportedEffortLevels
      const efforts =
        model.supportsEffort === false || !Array.isArray(levels)
          ? []
          : supported.filter((level) => levels.includes(level))
      catalog.set(id, { id, label, efforts, ...(isDefault ? { isDefault: true } : {}) })
    }
    return [...catalog.values()]
  }
  return []
}

async function metadata(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('claude', args, {
      cwd,
      shell: false,
      detached: true,
      env: {
        PATH: env.PATH,
        HOME: env.HOME,
        USER: env.USER,
        LANG: env.LANG,
        TMPDIR: env.TMPDIR,
        CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let bytes = 0
    const chunks: Buffer[] = []
    let aborted = false
    const stop = () => {
      if (aborted) return
      aborted = true
      if (!child.pid) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    const timer = setTimeout(stop, 15_000)
    child.once('error', stop)
    child.stdin.once('error', stop)
    child.stdout.once('error', stop)
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 512 * 1024) stop()
      else chunks.push(chunk)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve(!aborted && code === 0 ? Buffer.concat(chunks).toString('utf8') : '')
    })
    child.stdin.end(initialize)
  })
}

export async function claudeModels(env: NodeJS.ProcessEnv): Promise<Model[]> {
  if (
    !env.PATH ||
    !env.HOME ||
    !isAbsolute(env.HOME) ||
    (env.CLAUDE_CONFIG_DIR && !isAbsolute(env.CLAUDE_CONFIG_DIR))
  )
    return []
  const cwd = await mkdtemp(join(tmpdir(), 'sillage-claude-'))
  try {
    return parseModels(await metadata(cwd, env))
  } catch {
    // The control response also contains account details. No raw output reaches IPC or logs.
    return []
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}
