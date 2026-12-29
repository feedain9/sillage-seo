import { app, BrowserWindow, session } from 'electron'
import { join } from 'node:path'
import type { ReadResource, RenderBudget } from '../src/crawler.ts'

const policy = [
  // Ni boîte de dialogue, ni impression, ni téléchargement.
  'sandbox allow-scripts allow-same-origin',
  "default-src 'none'",
  // Alpine et les gabarits de Vue fabriquent leur code avec eval. Il n’a pas plus de droits que le leur.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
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
const computer = { width: 1280, height: 800 }
/** Écran d’un téléphone courant, en points. */
const phone = { width: 390, height: 844 }
// Un flux ouvert pour recharger la page pendant le développement. Il ne finit jamais et ne porte
// aucun contenu. Vite et Next passent par WebSocket, déjà refusé.
const live = /^\/(?:browser-sync|socket\.io|sockjs-node|__webpack_hmr|_next\/webpack-hmr)(?:\/|$)/
const readable =
  /^(?:text|application)\/(?:javascript|ecmascript|x-javascript|json|plain|[a-z0-9.+-]+\+json)$/
// Ces demandes préparent la page suivante. Elles ne changent rien à celle-ci.
const prefetches = ['sec-purpose', 'purpose', 'next-router-prefetch']
// Au-delà, un chemin redemandé est une interrogation régulière, et un ralentissement revient tout seul,
// comme celui d’un carrousel. Ils ne retiennent plus la capture.
const maxRepeats = 3
// Compte les images de la page en 400 ms. Un script qui l’occupe en fait perdre, ou retarde la réponse.
const pulse = `new Promise((done) => {
  let frames = 0
  let late = false
  let last = performance.now()
  const end = last + 400
  const check = () => {
    late ||= performance.now() - last > 100
    last = performance.now()
  }
  const beat = () => {
    check()
    if (last < end) frames++, requestAnimationFrame(beat)
  }
  requestAnimationFrame(beat)
  // Un calcul ou un Mac chargé a tout retardé. Les demandes prévues entre-temps partent seulement.
  setTimeout(() => (check(), done([frames, late])), 400)
})`
// Images d’une page au calme en 400 ms, soit 25 par seconde.
const calm = 10
const forbidden = () => new Response(null, { status: 403 })

// Rien dans Sillage ne passe par le réseau de Chromium. Il ne cherche donc l’adresse d’aucun site, même
// si une page le demande par WebRTC ou par une prélecture.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')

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
  const { origin, pathname } = new URL(url)
  // Chromium écrit %7C pour une barre verticale dans un chemin. Une fonction, car $& ou $$ auraient un
  // sens dans un texte de remplacement.
  const address = url.replace(origin + pathname, () => origin + pathname.replaceAll('|', '%7C'))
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
  /** Adresses chargées comme des scripts. Electron ne le dit pas au moment de répondre. */
  const scripts = new Set<string>()
  let blocked = false
  let left = false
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
    if (!documentSent && request.url === address) {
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
    if (
      live.test(target.pathname) ||
      request.headers.get('accept') === 'text/event-stream' ||
      prefetches.some((name) => request.headers.has(name))
    )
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
      const result = await read(request.url, Object.fromEntries(request.headers))
      if (!active || deadline.aborted) return forbidden()
      const type = (result.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      total += Buffer.byteLength(result.body)
      // Un script lit parfois un morceau de page. Une page à la place d’un script reste une erreur.
      const known = readable.test(type) || (type === 'text/html' && !scripts.has(request.url))
      if (result.status !== 200 || total > budget.bytes || !known) {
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
    if (details.resourceType === 'script') scripts.add(details.url)
    respond({ cancel: !allowed })
  })
  const window = new BrowserWindow({
    show: false,
    ...(budget.agent ? phone : computer),
    // Avec un cadre, macOS réduit la fenêtre à la taille de l’écran, moins une barre de titre.
    frame: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: isolated,
      preload: join(__dirname, 'render-preload.cjs'),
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
  if (budget.agent) contents.setUserAgent(budget.agent)
  // WebRTC ignore le mode hors ligne et enverrait ses paquets directement à une adresse.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  // Émis avant will-navigate, qui ne l’est plus une fois ce départ refusé.
  contents.on('will-frame-navigate', (event) => {
    event.preventDefault()
    // Un courriel ou un appel laisse la page en place.
    left ||= event.isMainFrame && /^https?:/.test(event.url)
  })
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
  const destroy = () => {
    if (!window.isDestroyed()) window.destroy()
  }
  deadline.addEventListener('abort', destroy, { once: true })
  // Une fenêtre détruite ne répond plus. Le délai doit alors rendre la main.
  const expired = new Promise<never>((_, reject) =>
    deadline.addEventListener('abort', () => reject(deadline.reason), { once: true }),
  )
  expired.catch(() => {})
  const ask = (code: string): Promise<unknown> =>
    Promise.race([contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]), expired])
  try {
    isolated.protocol.handle('https', serve)
    isolated.protocol.handle('http', serve)
    await window.loadURL(address)
    // Laisser finir l’hydratation. Un module à peine lu en demande souvent d’autres, ou change la page.
    // Une page qui charge ou calcule sans fin est prise à la première pause, passé un quart du temps
    // prévu.
    const patience = performance.now() + budget.ms / 4
    let busy
    let stalls = 0
    do {
      const seen = activity
      const [frames, late] = (await ask(pulse)) as [number, boolean]
      stalls = activity !== seen ? 0 : stalls + Number(late)
      busy = activity !== seen || frames < calm || (late && stalls <= maxRepeats)
    } while (inflight > 0 || (busy && performance.now() < patience))
    // Une page qui mène ailleurs n’est plus celle demandée. Une ancre reste sur place.
    const [current] = contents.getURL().split('#')
    if (!documentSent || blocked || left || current !== address) throw new Error('Rendu incomplet.')
    const result = await ask(
      '(() => { const s = document.documentElement.outerHTML; return s.length > 2097152 ? null : s })()',
    )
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
