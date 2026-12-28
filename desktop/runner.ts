import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import type { ReadResource, RenderBudget } from '../src/crawler.ts'
import type { ScanConfig, Snapshot } from './bridge.ts'
import { renderPage } from './render.ts'

export type Work = ScanConfig & {
  seed: string
  limit: number
  checkpoint: string
  historyPath: string
  /** Visite planifiée. Personne ne la suit, elle reste donc sur Internet. */
  planned?: true
}
type Resource = Awaited<ReturnType<ReadResource>>
export type ToWorker =
  | { kind: 'stop' }
  | { kind: 'resource'; id: number; key: number; url: string; headers?: Record<string, string> }
  | { kind: 'rendered'; id: number; html?: string }
type FromWorker =
  | { kind: 'progress'; total: number; url: string }
  | { kind: 'render'; id: number; url: string; html: string; budget: RenderBudget }
  | { kind: 'resource'; id: number; key: number; response?: Resource }
  | { kind: 'cancel'; id: number }
  | { kind: 'done'; snapshot: Snapshot }
  | { kind: 'error'; message: string }

export async function clearCheckpoint(path: string) {
  for (const suffix of ['-shm', '-wal', '-journal', '']) await rm(path + suffix, { force: true })
}

export async function runScan(
  options: Work,
  signal: AbortSignal,
  progress: (total: number, url: string) => void,
) {
  signal.throwIfAborted()
  const worker = new Worker(join(__dirname, 'worker.cjs'), { workerData: options })
  const send = (msg: ToWorker) => worker.postMessage(msg)
  let current: { id: number; controller: AbortController } | undefined
  let rendering = Promise.resolve()
  let seq = 0
  const jobs = new Map<number, (response?: Resource) => void>()
  const cancel = () => {
    current?.controller.abort()
    for (const finish of jobs.values()) finish()
    jobs.clear()
  }
  const stop = () => {
    cancel()
    send({ kind: 'stop' })
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const snapshot = await new Promise<Snapshot>((resolve, reject) => {
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('Le moteur de crawl a quitté avant la fin.')))
      worker.on('message', (msg: FromWorker) => {
        switch (msg.kind) {
          case 'done':
            resolve(msg.snapshot)
            break
          case 'error':
            reject(new Error(msg.message))
            break
          case 'progress':
            progress(msg.total, msg.url)
            break
          case 'cancel':
            if (current?.id === msg.id) cancel()
            break
          case 'resource':
            if (current?.id === msg.id) {
              jobs.get(msg.key)?.(msg.response)
              jobs.delete(msg.key)
            }
            break
          case 'render': {
            const id = msg.id
            const controller = new AbortController()
            current = { id, controller }
            const read: ReadResource = (url, headers) =>
              new Promise((resolve, reject) => {
                const key = ++seq
                jobs.set(key, (r) => (r ? resolve(r) : reject(new Error('Ressource indisponible.'))))
                send({ kind: 'resource', id, key, url, headers })
              })
            rendering = rendering.then(async () => {
              let html: string | undefined
              try {
                html = await renderPage(
                  msg.url,
                  msg.html,
                  AbortSignal.any([controller.signal, signal]),
                  read,
                  msg.budget,
                )
              } catch {
                /* The crawler records this as an incomplete render. */
              } finally {
                if (current?.id === id) {
                  cancel()
                  current = undefined
                }
                send({ kind: 'rendered', id, html })
              }
            })
            break
          }
        }
      })
    })
    await clearCheckpoint(options.checkpoint)
    return snapshot
  } finally {
    signal.removeEventListener('abort', stop)
    cancel()
    await rendering
    await worker.terminate()
  }
}
