import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { renderPage } from '../desktop/render.ts'

app.on('window-all-closed', () => {})
app
  .whenReady()
  .then(async () => {
    const visited: string[] = []
    const url = 'https://sillage.test/'
    const budget = { requests: 12, bytes: 8 * 1024 * 1024, ms: 24_000 }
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
      budget,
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
      budget,
    )
    assert.match(again, /<title>null<\/title>/)
    // Une route chargée à la demande. Chaque module lance le suivant bien après sa réponse.
    const chain = (requests: number) =>
      renderPage(
        url,
        '<div id="app"></div><script type="module">import("/0.js")</script>',
        controller.signal,
        async (resource) => {
          const i = Number(resource.slice(url.length, -3))
          const next =
            i === 11
              ? 'document.querySelector("#app").innerHTML = "<h1>Douze modules</h1>"'
              : `setTimeout(() => import("/${i + 1}.js"), 250)`
          return { status: 200, headers: { 'content-type': 'text/javascript' }, body: next }
        },
        { ...budget, requests },
      )
    assert.match(await chain(12), /<h1>Douze modules<\/h1>/)
    await assert.rejects(chain(11), /Rendu incomplet/)
    // Une page peut interroger son serveur sans fin, ou garder un flux ouvert pour se recharger.
    const endless = async (script: string, limits = budget) => {
      const paths: string[] = []
      const start = performance.now()
      const page = await renderPage(
        url,
        `<h1></h1><script>const show = (text) => document.querySelector('h1').append(text);${script}</script>`,
        controller.signal,
        async (resource) => {
          paths.push(new URL(resource).pathname)
          return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'Contenu' }
        },
        limits,
      )
      assert.match(page, /<h1>Contenu<\/h1>/)
      return { paths, ms: performance.now() - start }
    }
    const content = "fetch('/texte').then((r) => r.text()).then(show)"
    const poll = "let i = 0; setInterval(() => fetch('/etat?t=' + i++), 100)"
    const polled = await endless(content + ';' + poll)
    assert.ok(polled.ms < 3000, `${Math.round(polled.ms)} ms`)
    const flood = "let i = 0; setInterval(() => fetch('/pas/' + i++), 100)"
    await endless(content + ';' + flood, { requests: 500, bytes: budget.bytes, ms: 6000 })
    const hot = await endless(
      `new EventSource('/flux'); fetch('/socket.io/?transport=polling').catch(() => {}); ${content}`,
    )
    assert.deepEqual(hot.paths, ['/texte'])
    const stop = renderPage(
      url,
      '<title>Pause</title>',
      controller.signal,
      async () => {
        throw new Error()
      },
      budget,
    )
    setTimeout(() => controller.abort(), 90)
    await assert.rejects(stop)
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    console.log(
      'OK · rendu DOM, script, JSON, modules en cascade, interrogations sans fin, budget, isolation, refus des ressources hors origine, annulation',
    )
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
