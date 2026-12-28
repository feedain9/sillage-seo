import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { renderPage } from '../desktop/render.ts'

app.on('window-all-closed', () => {})

/** Tout ce qu’une page peut tenter pour joindre un serveur sans passer par Sillage. */
async function escapes(signal: AbortSignal) {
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
  // Toute recherche de nom arrive à ce port, sans rien demander à Internet.
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'secure',
    secureDnsServers: [`https://127.0.0.1:${port}/dns-query`],
  })
  const own = `http://localhost:${port}/`
  const far = 'nom.sillage.test'
  const page = `<!doctype html><title></title><link rel="preconnect" href="${own}"><link rel="dns-prefetch" href="https://${far}/">
    <script type="speculationrules">
    {"prefetch":[{"source":"list","urls":["https://${far}/"],"eagerness":"immediate"}]}
    </script>
    <link rel="stylesheet" href="${own}style"><link rel="icon" href="${own}icone"><img src="${own}image">
    <iframe src="${own}cadre"></iframe><video src="${own}video" autoplay></video>
    <script>
    const attempts = [
      () => new WebSocket('ws://localhost:${port}/ws'),
      () => new WebSocket('ws://127.0.0.1:${port}/ws'),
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
  const refuse = async () => {
    throw new Error('Aucune demande attendue.')
  }
  try {
    for (const address of [own, 'https://sillage.test/']) {
      assert.match(await renderPage(address, page, signal, refuse), /<title>Essayé<\/title>/)
      // Quitter la page peut la rendre incomplète. Seule compte ici l’absence de connexion.
      for (const leave of [link, form]) await renderPage(address, leave, signal, refuse).catch(() => {})
      await sleep(300)
      assert.deepEqual(seen, [], 'connexions ouvertes depuis ' + address)
    }
  } finally {
    for (const server of [four, six, udp]) server.close()
  }
}

app
  .whenReady()
  .then(async () => {
    const visited: string[] = []
    const url = 'https://sillage.test/'
    const controller = new AbortController()
    const rendered = await renderPage(
      url,
      `<!doctype html><title>avant</title>
 <body><script>
 localStorage.setItem("test","oui")
 document.title=typeof process+","+typeof require+","+typeof window.sillage
 window.open("https://autre.test/")
 fetch("https://autre.test/").catch(()=>{})
 fetch("http://127.0.0.1/").catch(()=>{})
 fetch("/envoi",{method:'POST'}).catch(()=>{})
 </script>
 <script src="/app.js"></script><script src="https://autre.test/x.js"></script></body>`,
      controller.signal,
      async (resource) => {
        visited.push(resource)
        if (resource === url + 'app.js')
          return {
            status: 200,
            headers: { 'content-type': 'application/javascript' },
            body: `fetch('/data').then(r=>r.json()).then(data=>{document.body.insertAdjacentHTML("beforeend","<h1>"+data.head+"</h1>")})`,
          }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '{"head":"Hydratation"}',
        }
      },
    )
    assert.match(rendered, /<title>undefined,undefined,undefined<\/title>/)
    assert.match(rendered, /<h1>Hydratation<\/h1>/)
    assert.deepEqual(visited, [url + 'app.js', url + 'data'])
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    const again = await renderPage(
      url,
      '<title>Deux</title><script>document.title=String(localStorage.getItem("test"))</script>',
      controller.signal,
      async () => {
        throw new Error()
      },
    )
    assert.match(again, /<title>null<\/title>/)
    await escapes(controller.signal)
    const stop = renderPage(url, '<title>Pause</title>', controller.signal, async () => {
      throw new Error()
    })
    setTimeout(() => controller.abort(), 90)
    await assert.rejects(stop)
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    console.log(
      'OK · rendu DOM, script, JSON, isolation, refus des ressources hors origine, aucune connexion directe, annulation',
    )
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
