import { workerData, parentPort } from 'node:worker_threads'
import { crawl, type ReadResource, type RenderBudget } from '../src/crawler.ts'
import { pending } from '../src/checkpoint.ts'
import { failure } from '../src/coverage.ts'
import { History } from '../src/history.ts'
import { target } from '../src/server.ts'
import { mapping } from '../src/urls.ts'
import type { Work, ToWorker } from './runner.ts'

const port = parentPort!
const stop = new AbortController()
const work = workerData as Work
const { limit, checkpoint, historyPath, javascript, sitemap, scope, login } = work
const { resources, external, mobile } = work
let number = 0
let render:
  | { id: number; read: ReadResource; resolve: (html: string) => void; reject: (err: Error) => void }
  | undefined
const failed = () => new Error('Rendu interrompu.')
port.on('message', async (msg: ToWorker) => {
  if (msg.kind === 'stop') {
    stop.abort()
    render?.reject(failed())
  } else if (render && render.id === msg.id) {
    if (msg.kind === 'resource') {
      const { id, key } = msg
      try {
        const response = await render.read(msg.url, msg.headers)
        port.postMessage({ kind: 'resource', id, key, response })
      } catch {
        port.postMessage({ kind: 'resource', id, key })
      }
    } else if (msg.html) render.resolve(msg.html)
    else render.reject(failed())
  }
})
async function requestRender(
  url: string,
  html: string,
  signal: AbortSignal,
  read: ReadResource,
  budget: RenderBudget,
) {
  signal.throwIfAborted()
  const id = ++number
  const cancel = () => {
    port.postMessage({ kind: 'cancel', id })
    render?.reject(failed())
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await new Promise<string>((resolve, reject) => {
      render = { id, read, resolve, reject }
      port.postMessage({ kind: 'render', id, url, html, budget })
    })
  } finally {
    signal.removeEventListener('abort', cancel)
    render = undefined
  }
}
async function run() {
  // Une reprise retrouve son serveur dans les réglages, sans relire la page de départ.
  const saved = pending(checkpoint)
  const { seed, server } =
    saved ??
    (work.planned
      ? { seed: work.seed, server: undefined }
      : await target(work.seed, work.server, stop.signal, login))
  // L’adresse vraiment demandée. Celle du site ferait croire à une visite en ligne.
  const { address } = mapping(new URL(seed).origin, server)
  let total = saved?.total ?? 0
  // Dix messages par seconde au plus. Le dernier part toujours, car la page suivante peut être lente.
  let latest = ''
  let timer: NodeJS.Timeout | undefined
  const report = (url: string) => {
    latest = url
    timer ??= setTimeout(() => {
      timer = undefined
      port.postMessage({ kind: 'progress', total, url: address(latest) })
    }, 100).unref()
  }
  const data = await crawl(seed, {
    server,
    limit,
    checkpoint,
    sitemap,
    scope,
    resources,
    external,
    mobile,
    login,
    render: javascript ? requestRender : undefined,
    signal: stop.signal,
    onPage: (page) => {
      total++
      report(page.url)
    },
    onResource: report,
  })
  clearTimeout(timer)
  stop.signal.throwIfAborted()
  const problem = failure(data)
  // Un refus de robots.txt est un résultat. Il est enregistré avec la page de départ.
  if (problem && data.pages[0].error !== 'robots') throw new Error(problem)
  const history = new History(historyPath)
  try {
    const id = history.archive(data)
    port.postMessage({ kind: 'done', snapshot: { id, data } })
  } finally {
    history.close()
  }
}
void run()
  .catch((e) =>
    port.postMessage({ kind: 'error', message: stop.signal.aborted ? 'Crawl suspendu.' : e.message }),
  )
  .finally(() => port.close())
