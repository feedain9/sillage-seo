// Rendu JavaScript d’une visite d’agent ou de la ligne de commande. Le programme de Sillage Native exécute
// les pages dans WebKit. native/src/crawl_render.rs tient le même dialogue.
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CrawlOptions } from './crawler.ts'
import { lines } from './lines.ts'

export type Render = NonNullable<CrawlOptions['render']>
type Ask = { url: string; headers: Record<string, string> }
type Message = { ready?: boolean; ask?: Ask; html?: string; failed?: string }

/** Message destiné à la personne. */
export class RenderError extends Error {}

/** Démarrage de WebKit et page d’essai. Un Mac très chargé peut prendre plusieurs secondes. */
const startTime = 30_000

export function webkit(program: string) {
  // WebKit range ses fichiers dans le dossier personnel. Celui-ci disparaît avec le programme.
  const home = mkdtempSync(join(tmpdir(), 'sillage-rendu-'))
  const children: ChildProcess[] = []
  const start = () => {
    const env = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, LANG: 'fr_FR.UTF-8' }
    const child = spawn(program, [], { cwd: home, env, stdio: ['pipe', 'pipe', 'inherit'] })
    children.push(child)
    // Un programme qui ne démarre pas ferme aussi sa sortie. C’est elle qui le dit.
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    const messages = lines(child.stdout)
    const next = async () => {
      const { value, done } = await messages.next()
      if (done) throw new Error('Le rendu s’est arrêté.')
      return JSON.parse(value) as Message
    }
    const send = (order: object) => child.stdin.write(JSON.stringify(order) + '\n')
    return { child, next, send, first: next() }
  }
  let current: ReturnType<typeof start> | undefined
  /** Programme en marche, arrêté si personne ne l’attend plus. */
  async function using<T>(signal: AbortSignal, work: (engine: ReturnType<typeof start>) => Promise<T>) {
    signal.throwIfAborted()
    const engine = (current ??= start())
    // La page suivante arrive parfois avant sa fin. Elle doit déjà en démarrer un neuf.
    const stop = () => {
      if (current === engine) current = undefined
      engine.child.kill('SIGKILL')
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (!(await engine.first).ready) throw new Error('Rendu indisponible.')
      return await work(engine)
    } catch (error) {
      if (!(error as Error).message.startsWith('Rendu incomplet')) stop()
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  const render: Render = (url, html, signal, read, budget) =>
    using(signal, async ({ next, send }) => {
      send({ page: { url, html, ...budget } })
      for (;;) {
        const message = await next()
        if (message.html !== undefined) return message.html
        if (message.failed) throw new Error('Rendu incomplet · ' + message.failed)
        const { url, headers } = message.ask!
        const reply = await read(url, headers).catch(() => undefined)
        const type = reply?.headers['content-type'] ?? ''
        send({ resource: reply ? { status: reply.status, type, body: reply.body } : {} })
      }
    })
  /** Sans WebKit, aucune page ne serait lue. À vérifier avant la visite. */
  async function ready(signal: AbortSignal) {
    try {
      await using(AbortSignal.any([signal, AbortSignal.timeout(startTime)]), async () => {})
    } catch {
      signal.throwIfAborted()
      throw new RenderError(
        'Le rendu JavaScript ne démarre pas sur ce Mac. Relance le crawl, ou fais-le sans les scripts.',
      )
    }
  }
  const close = async () => {
    const running = children.filter((child) => child.exitCode === null && child.signalCode === null)
    await Promise.all(running.map((child) => (child.kill('SIGKILL'), once(child, 'exit'))))
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { render, ready, close, home, children }
}

/**
 * Programme de rendu, ou la raison de son absence. L’application le range à côté du serveur MCP. Depuis
 * les sources, il se compile à part.
 */
export function findRenderer() {
  const folder = dirname(realpathSync(process.argv[1]))
  const date = (path: string) => statSync(join(folder, path), { throwIfNoEntry: false })?.mtimeMs ?? 0
  const [packaged, built] = ['sillage-render', '../native/target/render/sillage-render']
  if (date(packaged)) return join(folder, packaged)
  const source = date('../native/render/main.swift')
  // Plus ancien que sa source, il ne tiendrait plus le même dialogue.
  if (source && date(built) > source) return join(folder, built)
  throw new RenderError(
    source
      ? 'Compile d’abord le programme de rendu avec node tooling/build-render.mjs.'
      : 'Cette version de Sillage ne sait pas exécuter les scripts d’une page. Installe Sillage Native.',
  )
}

/** Visite dont chaque page passe par WebKit. Le programme s’arrête avec elle. */
export async function withWebKit<T>(signal: AbortSignal, visit: (render: Render) => Promise<T>) {
  const engine = webkit(findRenderer())
  try {
    await engine.ready(signal)
    return await visit(engine.render)
  } finally {
    await engine.close()
  }
}
