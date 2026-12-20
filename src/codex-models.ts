import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { AgentModel } from './model-options.ts'

const supported = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

// Les libellés de passerelle peuvent identifier le compte. Ne garder que la mise en forme du modèle.
const normalized = (name: string) => name.toLowerCase().replace(/[-_. ()]/g, '')

function pickerModel(value: unknown): AgentModel | undefined {
  if (!isObject(value) || (value.hidden !== undefined && value.hidden !== false)) return
  const id = value.model ?? value.id
  if (typeof id !== 'string' || id.length > 96 || !/^(?:gpt|codex|o\d+)(?:-[a-z0-9_.-]+)?$/.test(id))
    return
  const name = value.displayName
  const label =
    typeof name === 'string' && name.length <= 96 && normalized(name) === normalized(id)
      ? name.trim()
      : id
  const options = value.supportedReasoningEfforts
  if (!Array.isArray(options) || options.length > 32) return
  const efforts = supported.filter((level) =>
    options.some((item) => isObject(item) && item.reasoningEffort === level),
  )
  const row: AgentModel = { id, label, efforts }
  const initial = value.defaultReasoningEffort
  if (typeof initial === 'string' && efforts.includes(initial)) row.defaultEffort = initial
  if (value.isDefault === true) row.isDefault = true
  return row
}

// Le catalogue du CLI fournit les valeurs par défaut et les niveaux de réflexion compatibles.
// Pas de conversation, de génération ni de réponse aux requêtes initiées par le serveur.
const flags = [
  'app-server',
  '--listen',
  'stdio://',
  ...['hooks', 'shell_tool', 'plugins', 'apps', 'memories'].flatMap((key) => ['--disable', key]),
  '-c',
  'analytics.enabled=false',
  '-c',
  'mcp_servers={}',
  '-c',
  'model_provider="openai"',
]

async function requestCatalog(env: NodeJS.ProcessEnv, cwd: string) {
  return new Promise<AgentModel[]>((resolve) => {
    const child = spawn('codex', flags, {
      env: {
        HOME: env.HOME,
        PATH: env.PATH,
        LANG: env.LANG,
        TMPDIR: env.TMPDIR,
        CODEX_HOME: env.CODEX_HOME,
      },
      cwd,
      shell: false,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const models = new Map<string, AgentModel>()
    const cursors = new Set<string>()
    let expected = 1
    let bytes = 0
    let buffer = ''
    let finished = false
    let aborted = false
    const fail = () => {
      if (aborted) return
      aborted = true
      // Un descendant du lanceur peut conserver les flux ouverts après son arrêt.
      child.stdout.destroy()
      child.stdin.destroy()
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    const timeout = setTimeout(fail, 10_000)
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.once('close', (code) => {
      clearTimeout(timeout)
      resolve(!aborted && finished && code === 0 ? [...models.values()] : [])
    })
    const send = (request: object) => child.stdin.write(JSON.stringify(request) + '\n')
    function handle(message: unknown) {
      if (!isObject(message)) return fail()
      if ('method' in message && !('id' in message)) return // Notification non sollicitée.
      const result = message.result
      if (message.id !== expected || !isObject(result) || 'error' in message || 'method' in message)
        return fail()
      let cursor: string | undefined
      if (expected === 1) {
        send({ method: 'initialized', params: {} })
      } else {
        if (!Array.isArray(result.data) || result.data.length > 100) return fail()
        for (const value of result.data) {
          const model = pickerModel(value)
          if (model && !models.has(model.id)) models.set(model.id, model)
        }
        if (result.nextCursor == null) {
          finished = true
          child.stdin.end()
          return
        }
        const next = result.nextCursor
        if (
          typeof next !== 'string' ||
          !next ||
          next.length > 2048 ||
          cursors.has(next) ||
          cursors.size >= 4
        )
          return fail()
        cursors.add(next)
        cursor = next
      }
      send({
        id: ++expected,
        method: 'model/list',
        params: { limit: 100, includeHidden: false, cursor },
      })
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (part: string) => {
      bytes += Buffer.byteLength(part)
      if (bytes > 512 * 1024) return fail()
      const lines = (buffer + part).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        if (aborted || finished) return
        if (!line.trim()) continue
        try {
          handle(JSON.parse(line))
        } catch {
          return fail()
        }
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'sillage', version: '1.0.0' }, capabilities: {} },
    })
  })
}

export async function codexModels(env: NodeJS.ProcessEnv): Promise<AgentModel[]> {
  if (
    !env.PATH ||
    !env.HOME ||
    !isAbsolute(env.HOME) ||
    (env.CODEX_HOME && !isAbsolute(env.CODEX_HOME))
  )
    return []
  const cwd = await mkdtemp(join(tmpdir(), 'sillage-models-'))
  try {
    return await requestCatalog(env, cwd)
  } catch {
    return []
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}
