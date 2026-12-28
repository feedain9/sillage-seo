// Le programme de rendu de Sillage Native, conduit depuis Node pour les essais.
// native/src/crawl_render.rs tient le même dialogue.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CrawlOptions } from '../src/crawler.ts'
import { lines } from '../src/lines.ts'

type Render = NonNullable<CrawlOptions['render']>
type Message = { ready?: boolean; ask?: string; html?: string; failed?: string }

export function nativeRenderer(program: string) {
  // WebKit range ses fichiers dans le dossier personnel. Celui-ci disparaît avec le programme.
  const home = mkdtempSync(join(tmpdir(), 'sillage-rendu-'))
  const pids: (number | undefined)[] = []
  const start = () => {
    const env = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, LANG: 'fr_FR.UTF-8' }
    const child = spawn(program, [], { env, stdio: ['pipe', 'pipe', 'inherit'] })
    pids.push(child.pid)
    child.stdin.on('error', () => {})
    const messages = lines(child.stdout)
    const next = async () => {
      const { value, done } = await messages.next()
      if (done) throw new Error('Le rendu s’est arrêté.')
      return JSON.parse(value) as Message
    }
    const send = (order: object) => child.stdin.write(JSON.stringify(order) + '\n')
    return { child, next, send, ready: next() }
  }
  let process: ReturnType<typeof start> | undefined
  const stop = async () => {
    const child = process?.child
    process = undefined
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGKILL')
    await once(child, 'exit')
  }
  const render: Render = async (url, html, signal, read, budget) => {
    signal.throwIfAborted()
    const { child, next, send, ready } = (process ??= start())
    const cancel = () => child.kill('SIGKILL')
    signal.addEventListener('abort', cancel, { once: true })
    try {
      if (!(await ready).ready) throw new Error('Rendu indisponible.')
      send({ page: { url, html, ...budget } })
      for (;;) {
        const message = await next()
        if (message.html !== undefined) return message.html
        if (message.failed) throw new Error('Rendu incomplet · ' + message.failed)
        const reply = await read(message.ask!).catch(() => undefined)
        const type = reply?.headers['content-type'] ?? ''
        send({ resource: reply ? { status: reply.status, type, body: reply.body } : {} })
      }
    } catch (error) {
      if (!(error as Error).message.startsWith('Rendu incomplet')) await stop()
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  const close = async () => {
    await stop()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { render, close, home, pids, child: () => process?.child }
}
