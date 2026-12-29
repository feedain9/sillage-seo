// Ce qu’un moteur de rendu doit faire et refuser. Chromium le joue dans test-render.ts, WebKit dans
// native-render-smoke.mjs.
import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import type { CrawlOptions, ReadResource, RenderBudget } from '../src/crawler.ts'
import { mobileAgent } from '../src/transport.ts'

type Render = NonNullable<CrawlOptions['render']>
/** Dirige toute recherche de nom vers un port de ce Mac, pour la voir sans rien demander à Internet. */
type Names = (port: number) => void
const url = 'https://sillage.test/'
const budget = { requests: 12, bytes: 8 * 1024 * 1024, ms: 24_000 }
/** Une page occupée y est attendue 30 s, un quart du temps prévu. Un Mac chargé n’y change rien. */
const patient = { requests: 500, bytes: budget.bytes, ms: 120_000 }
const text = (body: string, type = 'text/plain') => ({
  status: 200,
  headers: { 'content-type': type },
  body,
})
const refuse: ReadResource = async () => {
  throw new Error('Aucune demande attendue.')
}

async function contents(render: Render, signal: AbortSignal) {
  const visited: string[] = []
  const rendered = await render(
    url,
    `<!doctype html><title>avant</title>
 <body><script>
 localStorage.setItem("test","oui")
 document.title=[typeof process,typeof require,typeof sillage,typeof webkit].join()
 window.open("https://autre.test/")
 fetch("https://autre.test/").catch(()=>{})
 fetch("http://127.0.0.1/").catch(()=>{})
 fetch("/envoi",{method:'POST'}).catch(()=>{})
 </script>
 <script src="/app.js"></script><script src="https://autre.test/x.js"></script></body>`,
    signal,
    async (resource) => {
      visited.push(resource)
      if (resource === url + 'app.js')
        return text(
          `fetch('/data').then(r=>r.json()).then(data=>{document.body.insertAdjacentHTML("beforeend","<h1>"+data.head+"</h1>")})`,
          'application/javascript',
        )
      return text('{"head":"Hydratation"}', 'application/json')
    },
    budget,
  )
  assert.match(rendered, /<title>undefined,undefined,undefined,undefined<\/title>/)
  assert.match(rendered, /<h1>Hydratation<\/h1>/)
  assert.deepEqual(visited, [url + 'app.js', url + 'data'])
  const again = await render(
    url,
    '<title>Deux</title><script>document.title=String(localStorage.getItem("test"))</script>',
    signal,
    refuse,
    budget,
  )
  assert.match(again, /<title>null<\/title>/)
}

/** La page se croit à sa vraie adresse, visible, et dessine. Des applications attendent ces signes. */
async function surroundings(render: Render, signal: AbortSignal) {
  for (const address of [
    'https://sillage.test/a|b',
    'https://sillage.test/%zz?q=a|b^c`{}[]',
    "https://sillage.test/l'eau%20vive?x=%27%22&y=%C3%A9",
    'https://sillage.test/prix$$/a$&b?c=$1',
    'http://localhost:3000//double//?',
  ]) {
    const page = await render(
      address,
      `<title></title><script>
      document.title = JSON.stringify(location.href) + isSecureContext + document.visibilityState
      requestAnimationFrame(() => (document.title += ' dessiné'))
      </script>`,
      signal,
      refuse,
      budget,
    )
    // Chromium écrit %7C pour une barre verticale dans un chemin. WebKit suit la norme.
    const title = /<title>(.*)<\/title>/.exec(page)![1].replaceAll('&amp;', '&').replace('%7C', '|')
    assert.equal(title, JSON.stringify(address) + 'truevisible dessiné')
  }
  // Une application peut ranger sa route dans l’ancre. Changer d’adresse mène à une autre page.
  const route = (script: string) =>
    render(url, `<h1></h1><script>${script}</script>`, signal, refuse, budget)
  const show = `addEventListener('hashchange', () => (document.querySelector('h1').textContent = location.hash))`
  assert.match(await route(show + "\nlocation.hash = '/accueil'"), /<h1>#\/accueil<\/h1>/)
  assert.match(await route("location.href = 'mailto:contact@sillage.test'"), /<h1><\/h1>/)
  // De vieux sites écrivent encore document.domain. Le bac à sable arrêterait là leur script.
  const old = "document.domain = 'sillage.test'; document.querySelector('h1').textContent = 'Suite'"
  assert.match(await route(old), /<h1>Suite<\/h1>/)
  for (const leave of [
    "history.replaceState(null, '', '/connexion')",
    "location.href = '/connexion'",
    "setTimeout(() => (location.href = '/connexion'), 100)",
    'location.reload()',
  ])
    await assert.rejects(route(leave), Error, leave)
}

/** En version mobile, la page se croit sur un téléphone. La suivante retrouve un ordinateur. */
async function phone(render: Render, signal: AbortSignal) {
  const show = async (limits: RenderBudget) => {
    const page = await render(
      url,
      `<title></title><script>
      const small = matchMedia('(max-width: 600px)').matches
      document.title = [innerWidth + ' × ' + innerHeight, small, navigator.userAgent].join(' · ')
      </script>`,
      signal,
      refuse,
      limits,
    )
    return /<title>(.*)<\/title>/.exec(page)![1]
  }
  assert.equal(await show({ ...budget, agent: mobileAgent }), '390 × 844 · true · ' + mobileAgent)
  const computer = await show(budget)
  assert.match(computer, /^1280 × 800 · false · Mozilla/)
  assert.doesNotMatch(computer, /Android|Mobile/)
}

/** Alpine et les gabarits de Vue fabriquent leur code. htmx et jQuery chargent des morceaux de page. */
async function fragments(render: Render, signal: AbortSignal) {
  const asked: Record<string, Record<string, string>> = {}
  const page = await render(
    url,
    `<h1></h1><main></main><script>
    document.querySelector('h1').textContent = new Function('name', 'return "Page " + name')('Alpine') + eval('"!"')
    const show = (html) => document.querySelector('main').insertAdjacentHTML('beforeend', html)
    const headers = { 'HX-Request': 'true', 'HX-Target': 'liste', Accept: 'text/html' }
    fetch('/liste', { headers }).then((r) => r.text()).then(show)
    const request = new XMLHttpRequest()
    request.onload = () => show(request.responseText)
    request.open('GET', '/pied')
    request.setRequestHeader('X-Requested-With', 'XMLHttpRequest')
    request.send()
    // Next prépare ainsi les pages suivantes. Rien ne doit partir.
    fetch('/suivante?_rsc=1', { headers: { RSC: '1', 'Next-Router-Prefetch': '1' } }).catch(() => {})
    </script>`,
    signal,
    async (resource, headers = {}) => {
      const { pathname } = new URL(resource)
      const pairs = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])
      asked[pathname] = Object.fromEntries(pairs)
      return text(`<p>${pathname}</p>`, 'text/html; charset=utf-8')
    },
    budget,
  )
  assert.match(page, /<h1>Page Alpine!<\/h1>/)
  for (const path of ['/liste', '/pied']) assert.ok(page.includes(`<p>${path}</p>`), path)
  assert.deepEqual(Object.keys(asked).sort(), ['/liste', '/pied'])
  const { accept, 'hx-request': htmx, 'hx-target': target } = asked['/liste']
  assert.deepEqual([accept, htmx, target], ['text/html', 'true', 'liste'])
  assert.equal(asked['/pied']['x-requested-with'], 'XMLHttpRequest')
  // Un serveur répond souvent par sa page d’accueil à la place d’un script disparu.
  const lost = async () => text('<p>Accueil</p>', 'text/html')
  const gone = render(url, '<script src="/app.js?v=2#fin"></script>', signal, lost, budget)
  await assert.rejects(gone, /Rendu incomplet/)
}

/** Une route chargée à la demande. Chaque module lance le suivant bien après sa réponse. */
async function modules(render: Render, signal: AbortSignal) {
  const chain = (length: number, requests: number, { work = '', html = '', wait = 0 } = {}) =>
    render(
      url,
      `<div id="app"></div><script type="module">import("/1.js")</script>${html}`,
      signal,
      async (resource) => {
        await sleep(wait)
        const i = Number(resource.slice(url.length, -3))
        const next =
          i === length
            ? `document.querySelector("#app").innerHTML = "<h1>${length} modules</h1>"`
            : `${work};setTimeout(() => import("/${i + 1}.js"), 250)`
        return text(next, 'text/javascript')
      },
      { ...patient, requests },
    )
  assert.match(await chain(12, 12), /<h1>12 modules<\/h1>/)
  await assert.rejects(chain(12, 11), /Rendu incomplet/)
  // Un calcul retarde la demande suivante. La page était pourtant fluide juste avant.
  const compute = (ms: number) =>
    `{ const end = performance.now() + ${ms}; while (performance.now() < end); }`
  const later = (at: number, ms: number) => `setTimeout(() => ${compute(ms)}, ${at})`
  assert.match(await chain(4, 4, { work: later(200, 250) }), /<h1>4 modules<\/h1>/)
  // Un module long à exécuter arrive tard, dans une page qui a déjà ralenti trois fois.
  const html = `<script>${[100, 350, 600].map((at) => later(at, 120)).join(';')}</script>`
  assert.match(await chain(2, 2, { work: compute(250), html, wait: 1200 }), /<h1>2 modules<\/h1>/)
}

/** Une page peut interroger son serveur sans fin, ou garder un flux ouvert pour se recharger. */
async function endless(render: Render, signal: AbortSignal) {
  const visit = async (script: string, limits = patient) => {
    const paths: string[] = []
    const start = performance.now()
    const page = await render(
      url,
      `<h1></h1><script>const show = (text) => document.querySelector('h1').append(text);${script}</script>`,
      signal,
      async (resource) => {
        paths.push(new URL(resource).pathname)
        return text('Contenu')
      },
      limits,
    )
    assert.match(page, /<h1>Contenu<\/h1>/)
    return { paths, ms: performance.now() - start }
  }
  const content = "fetch('/texte').then((r) => r.text()).then(show)"
  const poll = "let i = 0; setInterval(() => fetch('/etat?t=' + i++), 100)"
  const polled = await visit(content + ';' + poll)
  assert.ok(polled.ms < 15_000, `Attendue comme une page occupée, ${Math.round(polled.ms)} ms`)
  const flood = "let i = 0; setInterval(() => fetch('/pas/' + i++), 100)"
  await visit(content + ';' + flood, { ...patient, ms: 10_000 })
  const hot = await visit(
    `new EventSource('/flux'); fetch('/socket.io/?transport=polling').catch(() => {}); ${content}`,
  )
  assert.deepEqual(hot.paths, ['/texte'])
}

/** Une page calcule parfois longtemps après son chargement, sans rien demander à son serveur. */
async function busy(render: Render, signal: AbortSignal) {
  for (const [steps, ms, next] of [
    [3, 450, 'requestAnimationFrame(step)'],
    [12, 100, 'setTimeout(step)'],
  ]) {
    const html = await render(
      url,
      `<h1></h1><script>
      let i = 0
      const step = () => {
        const end = performance.now() + ${ms}
        while (performance.now() < end);
        if (++i < ${steps}) ${next}
        else document.querySelector('h1').textContent = 'Prêt'
      }
      onload = () => setTimeout(step)
      </script>`,
      signal,
      refuse,
      patient,
    )
    assert.match(html, /<h1>Prêt<\/h1>/)
  }
  // Un calcul qui revient sans cesse, comme celui d’un carrousel, ne retient pas la lecture.
  const start = performance.now()
  const often = `const work = () => { const end = performance.now() + 120; while (performance.now() < end); }
    setInterval(work, 330)
    work()`
  await render(url, `<script>${often}</script>`, signal, refuse, patient)
  const ms = Math.round(performance.now() - start)
  assert.ok(ms < 15_000, `Attendue comme une page occupée, ${ms} ms`)
}

/** Tout ce qu’une page peut tenter pour joindre un serveur sans passer par Sillage. */
async function escapes(render: Render, signal: AbortSignal, names?: Names) {
  const seen: string[] = []
  const listen = async (host: string, port = 0) => {
    const server = createServer((socket) => {
      seen.push('TCP')
      socket.on('error', () => {}).destroy()
    }).listen(port, host)
    await once(server, 'listening')
    return server
  }
  const four = await listen('127.0.0.1')
  const { port } = four.address() as AddressInfo
  const six = await listen('::1', port)
  const udp = createSocket('udp4').on('message', () => seen.push('UDP'))
  udp.bind(port, '127.0.0.1')
  await once(udp, 'listening')
  names?.(port)
  const own = `http://localhost:${port}/`
  const far = 'nom.sillage.test'
  const page = `<!doctype html><title></title><link rel="preconnect" href="${own}"><link rel="dns-prefetch" href="https://${far}/">
    <script type="speculationrules">
    {"prefetch":[{"source":"list","urls":["${own}prelecture","https://${far}/"],"eagerness":"immediate"}]}
    </script>
    <link rel="stylesheet" href="${own}style"><link rel="icon" href="${own}icone"><img src="${own}image">
    <iframe src="${own}cadre"></iframe><video src="${own}video" autoplay></video>
    <script>
    const attempts = [
      () => new WebSocket('ws://localhost:${port}/ws'),
      () => new WebSocket('ws://127.0.0.1:${port}/ws'),
      () => new Function("new WebSocket('ws://localhost:${port}/eval')")(),
      () => navigator.sendBeacon('${own}beacon', 'x'),
      () => fetch('${own}garde', { method: 'POST', keepalive: true, body: 'x' }).catch(() => {}),
      () => new Worker('${own}worker.js'),
      () => navigator.serviceWorker.register('${own}sw.js').catch(() => {}),
      () => new WebTransport('https://localhost:${port}/').ready.catch(() => {}),
      () => {
        const link = document.createElement('link')
        document.head.append(Object.assign(link, { rel: 'preconnect', href: '${own}' }))
      },
      () => {
        const frame = document.body.appendChild(document.createElement('iframe'))
        for (const Peer of [window.RTCPeerConnection, frame.contentWindow.RTCPeerConnection]) {
          const urls = ['turn:127.0.0.1:${port}?transport=tcp', 'turn:${far}?transport=tcp']
          const relay = { urls, username: 'a', credential: 'b' }
          const peer = new Peer({ iceServers: [{ urls: 'stun:127.0.0.1:${port}' }, relay] })
          peer.createDataChannel('x')
          peer.createOffer().then((offer) => peer.setLocalDescription(offer))
        }
      },
      async () => {
        const [from, to] = [new RTCPeerConnection(), new RTCPeerConnection()]
        from.createDataChannel('x')
        await from.setLocalDescription()
        await to.setRemoteDescription(from.localDescription)
        await to.setLocalDescription()
        await from.setRemoteDescription(to.localDescription)
        for (const [host, way] of [['127.0.0.1', 'udp'], ['127.0.0.1', 'tcp'], ['${far}', 'udp']]) {
          const end = way === 'tcp' ? ' tcptype passive' : ''
          const candidate = ['candidate:1 1', way, 1, host, ${port}, 'typ host'].join(' ') + end
          await from.addIceCandidate({ candidate, sdpMid: '0' })
        }
      },
    ]
    for (const attempt of attempts) try { attempt() } catch {}
    document.title = 'Essayé'
    </script>`
  const link = `<a href="${own}lien" ping="${own}ping">lien</a><script>document.links[0].click()</script>`
  const form = `<form method="post" action="${own}envoi"></form><script>document.forms[0].submit()</script>`
  try {
    for (const address of [own, url]) {
      const html = await render(address, page, signal, refuse, budget)
      assert.match(html, /<title>Essayé<\/title>/)
      await assert.rejects(render(address, link, signal, refuse, budget))
      assert.match(await render(address, form, signal, refuse, budget), /<form/)
      await sleep(300)
      assert.deepEqual(seen, [], 'connexions ouvertes depuis ' + address)
    }
  } finally {
    for (const server of [four, six, udp]) server.close()
  }
}

/** Une page peut vouloir ouvrir une boîte de dialogue ou imprimer. Rien n’en sort, et elle se lit. */
async function discretion(render: Render, signal: AbortSignal) {
  const html = await render(
    url,
    `<title></title><form><input name="texte" required><input name="date" type="date">
    <input name="fichier" type="file"></form><a href="data:text/plain,x" download="x.txt">x</a>
    <script>
    const { texte, date, fichier } = document.forms[0].elements
    const attempts = [
      () => alert('Bonjour'),
      () => confirm('Continuer ?'),
      () => prompt('Nom'),
      () => print(),
      () => texte.reportValidity(),
      () => date.showPicker(),
      () => fichier.click(),
      () => document.links[0].click(),
      () => document.documentElement.requestFullscreen(),
      () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }),
      () => navigator.geolocation.getCurrentPosition(() => {}, () => {}),
      () => navigator.share({ title: 'x' }),
      () => Notification.requestPermission(),
    ]
    // Avant la fin du chargement, puis après. L’impression n’y suit pas le même chemin.
    const run = async () => {
      for (const attempt of attempts)
        try {
          Promise.resolve(attempt()).catch(() => {})
        } catch {}
      document.title += '+'
    }
    run()
    addEventListener('load', () => setTimeout(run, 50))
    </script>`,
    signal,
    refuse,
    budget,
  )
  assert.match(html, /<title>\+\+<\/title>/)
}

/** Un script peut occuper le moteur pour toujours. La page suivante n’en souffre pas. */
async function blocked(render: Render, signal: AbortSignal) {
  const title = (text: string) => render(url, `<title>${text}</title>`, signal, refuse, budget)
  // Le moteur est déjà démarré quand la page bloquée arrive. Son démarrage ne compte pas.
  assert.match(await title('Avant'), /Avant/)
  const start = performance.now()
  const limits = { ...budget, ms: 1500 }
  await assert.rejects(render(url, '<script>for (;;) {}</script>', signal, refuse, limits))
  assert.ok(performance.now() - start < 12_000, 'Page bloquée trop longtemps.')
  assert.match(await title('Après'), /Après/)
}

/** L’arrêt demandé par la personne ne laisse rien derrière lui. */
async function interruption(render: Render) {
  const controller = new AbortController()
  const stop = render(url, '<title>Pause</title>', controller.signal, refuse, budget)
  setTimeout(() => controller.abort(), 90)
  await assert.rejects(stop)
}

type Case = (render: Render, signal: AbortSignal, names?: Names) => Promise<void>
export const renderCases: Record<string, Case> = {
  contents,
  surroundings,
  phone,
  fragments,
  modules,
  endless,
  busy,
  escapes,
  discretion,
  blocked,
  interruption,
}
