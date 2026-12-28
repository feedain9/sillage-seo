// Rendu JavaScript demandé en ligne de commande, comme par un agent. Il passe par le vrai WebKit, trouvé
// d’abord à côté des sources, puis à côté du serveur MCP que build-native.mjs vient de préparer.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { buildRenderer } from './build-render.mjs'

const root = resolve(import.meta.dirname, '..')
const resources = join(root, 'native/desktop/resources')
const app = 'document.title = "Titre du script"; root.innerHTML = "<a href=/suite>Suite</a>"'
const files = {
  '/': ['text/html', '<title>Avant</title><div id="root"></div><script src="/app.js"></script>'],
  '/suite': ['text/html', '<title>Suite</title>'],
  '/app.js': ['text/javascript', app],
}
const site = createServer(({ url }, res) => {
  const [type = 'text/plain', body = ''] = files[url] ?? []
  res.writeHead(files[url] ? 200 : 404, { 'content-type': type }).end(body)
}).listen(0, 'localhost')
await once(site, 'listening')
const url = 'http://localhost:' + site.address().port
const home = realpathSync(mkdtempSync(join(tmpdir(), 'sillage-agents-')))

/** Dossier de travail et fichiers temporaires propres à chaque commande. */
function terminal(name, program, script) {
  const [cwd, temporary] = ['projet', 'tmp'].map((part) => join(home, name, part))
  mkdirSync(join(cwd, '.git'), { recursive: true })
  mkdirSync(temporary)
  const env = { HOME: join(home, name), TMPDIR: temporary, PATH: '/usr/bin:/bin' }
  const run = promisify(execFile)
  return {
    json: async (...args) =>
      JSON.parse((await run(program, [script, ...args], { cwd, env, timeout: 60_000 })).stdout),
    clean: () => assert.deepEqual(readdirSync(temporary), [], 'Dossier laissé par le rendu.'),
  }
}
const titles = (pages) => pages.map((page) => page.title).sort()

async function sources() {
  buildRenderer()
  const { json, clean } = terminal('sources', process.execPath, join(root, 'src/cli.ts'))
  const audit = await json('crawl', url, '5', '--javascript')
  assert.equal(audit.javascript, true)
  assert.deepEqual(titles(audit.pages), ['Suite', 'Titre du script'])
  clean()
}

async function packaged() {
  const node = join(resources, 'node')
  const { json, clean } = terminal('paquet', node, join(resources, 'sillage-mcp.cjs'))
  await json('server', 'localhost')
  const crawl = ['--crawl', '--server', url]
  const list = await json('call', 'list_pages', ...crawl, '--javascript')
  assert.deepEqual(titles(list.rows), ['Suite', 'Titre du script'])
  const html = await json('call', 'list_pages', ...crawl)
  assert.deepEqual(titles(html.rows), ['Avant'])
  clean()
}

try {
  await Promise.all([sources(), packaged()])
  console.log('OK · rendu JavaScript en ligne de commande, depuis les sources et depuis le paquet')
} finally {
  site.close()
  rmSync(home, { recursive: true, force: true })
}
