import { BrowserWindow, session } from 'electron'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ReadResource, RenderBudget } from '../src/crawler.ts'

const policy = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
].join('; ')
const maxOutput = 2 * 1024 * 1024
// Un flux ouvert pour recharger la page pendant le développement. Il ne finit jamais et ne porte
// aucun contenu. Vite et Next passent par WebSocket, déjà refusé.
const live = /^\/(?:browser-sync|socket\.io|sockjs-node|__webpack_hmr|_next\/webpack-hmr)(?:\/|$)/
// Au-delà, un chemin redemandé est une interrogation régulière. Elle ne retient plus la capture.
const maxRepeats = 3
const forbidden = () => new Response(null, { status: 403 })

// Only one render is active. Chromium receives the already-fetched document and
// delegates optional scripts / data back to the crawler's restricted transport.
export async function renderPage(
  url: string,
  html: string,
  signal: AbortSignal,
  read: ReadResource,
  budget: RenderBudget,
) {
  signal.throwIfAborted()
  const origin = new URL(url).origin
  const isolated = session.fromPartition('sillage-render', { cache: false })
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setDevicePermissionHandler(() => false)
  isolated.enableNetworkEmulation({ offline: true })
  const blockDownload = (event: Electron.Event) => event.preventDefault()
  isolated.on('will-download', blockDownload)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(budget.ms)])
  let active = true
  let documentSent = false
  let count = 0
  let inflight = 0
  let activity = 0
  const asked = new Map<string, number>()
  let blocked = false
  let total = 0
  let tail = Promise.resolve()
  const serve = async (request: Request): Promise<Response> => {
    const target = new URL(request.url)
    if (
      !active ||
      deadline.aborted ||
      target.origin !== origin ||
      target.username ||
      target.password ||
      request.method !== 'GET'
    )
      return forbidden()
    if (!documentSent && request.url === url) {
      documentSent = true
      return new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': policy,
          'X-DNS-Prefetch-Control': 'off',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      })
    }
    const destination = request.headers.get('sec-fetch-dest') ?? request.destination
    if (destination && !['script', 'empty'].includes(destination)) return forbidden()
    if (live.test(target.pathname) || request.headers.get('accept') === 'text/event-stream')
      return forbidden()
    if (++count > budget.requests || total >= budget.bytes) {
      blocked = true
      return forbidden()
    }
    const times = (asked.get(target.pathname) ?? 0) + 1
    asked.set(target.pathname, times)
    const step = times > maxRepeats ? 0 : 1
    inflight++
    activity += step
    const task = tail.then(async () => {
      if (!active || deadline.aborted) return forbidden()
      const result = await read(request.url)
      if (!active || deadline.aborted) return forbidden()
      const type = (result.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      total += Buffer.byteLength(result.body)
      if (
        result.status !== 200 ||
        total > budget.bytes ||
        !/^(?:text|application)\/(?:javascript|ecmascript|x-javascript|json|plain|[a-z0-9.+-]+\+json)$/.test(
          type,
        )
      ) {
        blocked = true
        return forbidden()
      }
      return new Response(result.body, {
        headers: {
          'Content-Type': type + '; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    })
    tail = task.then(
      () => {},
      () => {},
    )
    try {
      return await task
    } catch {
      blocked = true
      return forbidden()
    } finally {
      inflight--
      activity += step
    }
  }
  isolated.webRequest.onBeforeRequest((details, respond) => {
    const target = URL.parse(details.url)
    const allowed =
      !!target &&
      target.origin === origin &&
      (target.protocol === 'https:' || target.protocol === 'http:') &&
      details.method === 'GET' &&
      ['mainFrame', 'script', 'xhr'].includes(details.resourceType)
    respond({ cancel: !allowed })
  })
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      devTools: false,
      disableDialogs: true,
      backgroundThrottling: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  })
  const contents = window.webContents
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
  const destroy = () => {
    if (!window.isDestroyed()) window.destroy()
  }
  deadline.addEventListener('abort', destroy, { once: true })
  try {
    isolated.protocol.handle('https', serve)
    isolated.protocol.handle('http', serve)
    await window.loadURL(url)
    // Laisser finir l’hydratation. Un module à peine lu en demande souvent d’autres, ou change la page.
    // Une page qui charge sans fin est prise à la première pause, passé un quart du temps prévu.
    const patience = performance.now() + budget.ms / 4
    let seen
    do {
      seen = activity
      await sleep(400, undefined, { signal: deadline })
    } while (inflight > 0 || (activity !== seen && performance.now() < patience))
    if (!documentSent || blocked || contents.getURL() !== url) throw new Error('Rendu incomplet.')
    const result: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [
      {
        code: '(() => { const s = document.documentElement.outerHTML; return s.length > 2097152 ? null : s })()',
      },
    ])
    if (typeof result !== 'string' || Buffer.byteLength(result) > maxOutput)
      throw new Error('DOM trop volumineux.')
    return result
  } finally {
    active = false
    deadline.removeEventListener('abort', destroy)
    destroy()
    isolated.protocol.unhandle('http')
    isolated.protocol.unhandle('https')
    isolated.removeListener('will-download', blockDownload)
    await isolated.clearStorageData()
  }
}
