import { workerData, parentPort } from 'node:worker_threads'
import { crawl, type ReadResource } from '../src/crawler.ts'
import { pending } from '../src/checkpoint.ts'
import { History } from '../src/history.ts'
import type { Work, ToWorker } from './runner.ts'

const port = parentPort!
const stop = new AbortController()
const { seed, limit, checkpoint, historyPath, javascript, sitemap, resources } = workerData as Work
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
        const response = await render.read(msg.url)
        port.postMessage({ kind: 'resource', id, key, response })
      } catch {
        port.postMessage({ kind: 'resource', id, key })
      }
    } else if (msg.html) render.resolve(msg.html)
    else render.reject(failed())
  }
})
async function requestRender(url: string, html: string, signal: AbortSignal, read: ReadResource) {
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
      port.postMessage({ kind: 'render', id, url, html })
    })
  } finally {
    signal.removeEventListener('abort', cancel)
    render = undefined
  }
}
async function run() {
  let total = pending(checkpoint)?.total ?? 0
  // Une page suit de près son dernier fichier. Chacun a sa cadence pour ne pas masquer l’autre.
  const reporter = () => {
    let last = -Infinity
    return (url: string) => {
      if (performance.now() - last <= 100 && total !== limit) return
      last = performance.now()
      port.postMessage({ kind: 'progress', total, url })
    }
  }
  const visited = reporter()
  const data = await crawl(seed, {
    limit,
    checkpoint,
    sitemap,
    resources,
    render: javascript ? requestRender : undefined,
    signal: stop.signal,
    onPage: (page) => {
      total++
      visited(page.url)
    },
    onResource: reporter(),
  })
  stop.signal.throwIfAborted()
  const error = data.pages[0]?.error
  if (error === 'robots-unavailable')
    throw new Error('robots.txt est inaccessible ou le délai exigé est trop long. Crawl interrompu.')
  if (error === 'tls') throw new Error('Certificat HTTPS de la page non vérifiable.')
  if (error === 'size')
    throw new Error('La première page dépasse 2 Mio, la limite de lecture de Sillage.')
  if (error === 'fetch') throw new Error('Impossible de lire la première page. Vérifie son adresse.')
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
