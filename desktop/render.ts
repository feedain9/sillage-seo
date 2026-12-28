import { app, BrowserWindow, session } from 'electron'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ReadResource } from '../src/crawler.ts'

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
const forbidden = () => new Response(null, { status: 403 })

// Rien dans Sillage ne passe par le réseau de Chromium. Il ne cherche donc l’adresse d’aucun site, même
// si une page le demande par WebRTC ou par une prélecture.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')

// Only one render is active. Chromium receives the already-fetched document and
// delegates optional scripts / data back to the crawler's restricted transport.
export async function renderPage(url: string, html: string, signal: AbortSignal, read: ReadResource) {
  signal.throwIfAborted()
  const origin = new URL(url).origin
  const isolated = session.fromPartition('sillage-render', { cache: false })
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setDevicePermissionHandler(() => false)
  isolated.enableNetworkEmulation({ offline: true })
  const blockDownload = (event: Electron.Event) => event.preventDefault()
  isolated.on('will-download', blockDownload)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(24000)])
  let active = true
  let documentSent = false
  let count = 0
  let inflight = 0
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
    if (++count > 12 || total >= 8 * 1024 * 1024) {
      blocked = true
      return forbidden()
    }
    inflight++
    const task = tail.then(async () => {
      if (!active || deadline.aborted) return forbidden()
      const result = await read(request.url)
      if (!active || deadline.aborted) return forbidden()
      const type = (result.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      total += Buffer.byteLength(result.body)
      if (
        result.status !== 200 ||
        total > 8 * 1024 * 1024 ||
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
  // WebRTC ignore le mode hors ligne et enverrait ses paquets directement à une adresse.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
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
    // Let asynchronous hydration finish, with a quiet period and a hard limit.
    do {
      await sleep(400, undefined, { signal: deadline })
    } while (inflight > 0)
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
