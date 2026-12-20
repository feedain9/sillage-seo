import { app, BrowserWindow } from 'electron'
import assert from 'node:assert/strict'
import { renderPage } from '../desktop/render.ts'

app.on('window-all-closed', () => {})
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
    const stop = renderPage(url, '<title>Pause</title>', controller.signal, async () => {
      throw new Error()
    })
    setTimeout(() => controller.abort(), 90)
    await assert.rejects(stop)
    assert.equal(BrowserWindow.getAllWindows().length, 0)
    console.log(
      'OK · rendu DOM, script, JSON, isolation, refus des ressources hors origine, annulation',
    )
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
