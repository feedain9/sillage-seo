// Serveur de développement et préproduction demandés par un agent.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import { crawl, crawlWithTransport } from '../src/crawler.ts'
import { localCall } from '../src/mcp-call.ts'
import type { Start } from '../src/server.ts'
import type { Crawl, Server } from '../src/types.ts'
import { triagePath, writeTriage } from '../src/triage-store.ts'
import { ignore, untouched } from '../src/triage.ts'
import { call, memory, names, project, reject, type Run } from './mcp-client.ts'

const site = 'https://exemple.test'
const preview = 'https://preprod.exemple.com'
const visit: Run = (url, options) => crawl(url, options)
type Row = { code: string; change: string; page: { url: string } }

/** Site fictif servi sur ce Mac. /cassee répond 404 tant que la correction n’est pas faite. */
async function serve(t: TestContext) {
  const state = { fixed: false, requests: 0 }
  const server = createServer((req, res) => {
    state.requests++
    if (req.url === '/robots.txt') return res.writeHead(404).end()
    if (req.url === '/cassee' && !state.fixed) return res.writeHead(404).end()
    if (req.url === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css', 'content-length': '20000' })
      return res.end('a'.repeat(20_000))
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(
      `<!doctype html><html lang="fr"><head><title>Boutique de thé, page ${req.url}</title>` +
        `<link rel="stylesheet" href="/style.css"></head><body><h1>Thé</h1><a href="/cassee">Suite</a></body></html>`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { state, server, origin: `http://localhost:${(server.address() as AddressInfo).port}` }
}

/** Audit du site en ligne, tel que l’application l’aurait enregistré. */
async function online(seed = site + '/', created = '2026-12-20T10:00:00.000Z'): Promise<Crawl> {
  const routes: Record<string, string> = { '/': '<a href="/cassee">Suite</a>' }
  const data = await crawlWithTransport(seed, async (url) => {
    const body = routes[new URL(url).pathname]
    const document = `<!doctype html><title>Boutique de thé en ligne</title>${body}`
    return body ? { status: 200, body: document } : { status: 404 }
  })
  return { ...data, created }
}

test('Un seul accord ouvre les serveurs de ce Mac, comparés à l’audit du site en ligne', async (t) => {
  const p = project(t)
  const { state, origin } = await serve(t)
  p.save('org.sillage.native', await online())
  p.site(site, 40)
  const messages: string[] = []
  const client = await memory(t, await p.start(visit, 20_000), (message) => {
    messages.push(message)
    return 'accept'
  })
  assert.deepEqual((await call(client, 'audit_summary')).allowedServers, [])
  const first = await call(client, 'crawl_site', { server: origin, resources: true })
  assert.match(messages[0], /serveurs web de ce Mac.*n’importe quel service web/)
  assert.doesNotMatch(messages[0], /localhost:/)
  assert.deepEqual(
    [first.state, first.source, first.seed, first.server, first.before, first.beforeServer],
    ['done', 'crawl', site + '/', origin, '2026-12-20T10:00:00.000Z', undefined],
  )
  assert.deepEqual([first.allowedOrigin, first.allowedServers], [site, ['localhost']])
  assert.match(String(first.notes), /Pages lues sur le serveur local localhost:\d+/)
  const codes = { code: 'http_4xx' }
  assert.deepEqual(
    ((await call(client, 'audit_changes', codes)).rows as Row[]).map((r) => [r.change, r.page.url]),
    [['persistent', site + '/cassee']],
  )

  // La page se cherche par l’une ou l’autre adresse. Le cache dépend du futur hébergement.
  const page = await call(client, 'get_page', { page: origin + '/cassee' })
  assert.equal((page.page as { url: string }).url, site + '/cassee')
  assert.equal(page.server, origin)
  const files = await call(client, 'site_insights', { section: 'resources' })
  assert.deepEqual(
    (files.rows as { url: string; problems: string[] }[]).map((r) => [r.url, r.problems]),
    [[site + '/style.css', []]],
  )

  // Après correction, la référence reste le site en ligne. L’accord vaut aussi pour un autre port.
  state.fixed = true
  const other = await serve(t)
  other.state.fixed = true
  for (const server of [origin, other.origin]) {
    const again = await call(client, 'crawl_site', { server })
    assert.deepEqual([again.server, again.before], [server, '2026-12-20T10:00:00.000Z'])
    const { counts, server: from } = await call(client, 'audit_changes', codes)
    assert.deepEqual([counts, from], [{ new: 0, persistent: 0, resolved: 1, unknown: 0 }, server])
  }
  assert.equal(messages.length, 1)
  assert.deepEqual(p.access().servers, [{ network: 'local', scripts: true, external: true }])
  assert.equal(p.read()?.origin, site)
})

test('Une adresse locale seule suffit, avec sa visite précédente pour référence', async (t) => {
  const p = project(t)
  const { state, origin } = await serve(t)
  p.serve({ origin, network: 'local' })
  const client = await memory(t, await p.start(visit, 20_000))
  const first = await call(client, 'crawl_site', { url: origin + '/' })
  assert.deepEqual([first.seed, first.server, first.before], [origin + '/', origin, null])
  assert.match(String(first.notes), /adresse publique du site est inconnue/)
  assert.doesNotMatch(String(first.next), /relance crawl_site/)
  state.fixed = true
  const second = await call(client, 'crawl_site', { server: origin })
  assert.deepEqual([second.before, second.beforeServer], [first.created, origin])
  const changes = await call(client, 'audit_changes', { code: 'http_4xx' })
  assert.deepEqual([changes.beforeServer, (changes.rows as Row[])[0].change], [origin, 'resolved'])
  // Ce port sert peut-être à un autre projet. Le tri que la personne y a fait ne se lit pas.
  const { path } = p.save('org.sillage.native')
  const every = ignore(untouched, { path: '/' })
  writeTriage(triagePath(path), origin, every)
  assert.equal((await call(client, 'audit_overview')).ignored, undefined)
  // Avec un site autorisé, l’agent apprend comment obtenir la comparaison avec lui.
  p.site(site)
  assert.match(
    String((await call(client, 'crawl_site', { url: origin + '/' })).next),
    /exemple\.test, relance crawl_site avec server et sans url/,
  )
})

test('Chaque capture suit son propre accord, celui du serveur ou celui du site', async (t) => {
  const p = project(t)
  const { state, server, origin } = await serve(t)
  const { path } = p.save('Sillage', await online())
  writeTriage(triagePath(path), site, ignore(untouched, { code: 'broken_link' }))
  p.site(site)
  p.serve({ origin, network: 'local' })
  const client = await memory(t, await p.start(visit, 20_000))
  const ignored = async () => (await call(client, 'audit_overview')).ignored
  assert.ok((await call(client, 'crawl_site', { server: origin })).before)
  assert.deepEqual(await ignored(), { rules: 1, findings: 1 })
  // Un autre site prive la capture de sa référence en ligne et du tri. Le serveur reste autorisé.
  p.site('https://autre.test')
  assert.equal(await ignored(), undefined)
  p.site(site)
  assert.ok(await ignored())
  p.site('https://autre.test')
  const kept = await call(client, 'audit_summary')
  assert.deepEqual(
    [kept.source, kept.server, kept.before, kept.allowedOrigin],
    ['crawl', origin, null, 'https://autre.test'],
  )
  await reject(client, 'audit_changes', {}, /Aucune référence/)
  // Le retrait de l’accord emporte la capture du serveur.
  p.reset()
  p.site(site)
  const closed = await call(client, 'audit_summary')
  assert.deepEqual([closed.source, closed.server], ['history', undefined])
  await reject(client, 'crawl_site', { server: origin }, /mcp server localhost"/)
  await reject(client, 'crawl_status', {}, /Aucun crawl/)

  // Un retrait pendant la visite l’arrête à la page suivante, sans qu’un outil soit appelé.
  p.serve({ origin, network: 'local' })
  const slow: Run = (url, options) =>
    crawl(url, {
      ...options,
      onPage: (page) => {
        p.reset()
        options.onPage?.(page)
      },
    })
  const watching = await memory(t, await p.start(slow, 20_000))
  const before = state.requests
  await reject(watching, 'crawl_site', { server: origin }, /a changé entre-temps/)
  assert.equal(state.requests, before + 3)

  // La cause affichée reste claire. Elle ne vient jamais du message réseau brut.
  p.serve({ origin, network: 'local' })
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  await reject(client, 'crawl_site', { server: origin }, /localhost:\d+ ne répond pas\. Démarre/)
})

/** Préproduction simulée, sans requête réelle. */
function simulated(robots = '') {
  const opened: Server[] = []
  const run: Run = (url, options) =>
    crawlWithTransport(
      url,
      async (href) =>
        new URL(href).pathname === '/robots.txt'
          ? { status: 200, body: robots }
          : { status: 200, body: '<!doctype html><title>Préproduction</title>' },
      options,
    )
  const open = async (server: Server, url?: string): Promise<Start> => {
    opened.push(server)
    return { seed: url ?? server.origin, server }
  }
  return { opened, run, open }
}

test('Aucun nom public n’est cherché avant l’accord, et un réseau privé demande le sien', async (t) => {
  const p = project(t)
  p.site(site)
  const { opened, run, open } = simulated()
  const asked: string[] = []
  const answers: Record<string, string> = {
    'preprod.exemple.com': '93.184.215.14',
    'interne.exemple.com': '10.0.0.5',
  }
  const messages: string[] = []
  const replies: ('accept' | 'decline')[] = []
  const network = { locate: names(answers, asked), open }
  const client = await memory(t, await p.start(run, 20_000, network), (message) => {
    messages.push(message)
    return replies.shift() ?? 'decline'
  })
  await reject(client, 'crawl_site', { server: preview }, /refusée/)
  assert.match(messages[0], /la préproduction https:\/\/preprod\.exemple\.com pour le projet site, 100/)
  assert.deepEqual([asked, opened, p.access().servers], [[], [], []])

  replies.push('accept')
  const done = await call(client, 'crawl_site', { server: preview, limit: 7 })
  assert.deepEqual([done.seed, done.server], [site + '/', preview])
  // Le nombre annoncé est celui qui est enregistré, même pour une visite plus courte.
  assert.match(messages[1], /, 100 URL au plus par crawl/)
  const open100 = { maxPages: 100, scripts: true, external: true }
  assert.deepEqual(p.access().servers, [{ origin: preview, network: 'public', ...open100 }])
  assert.deepEqual([messages.length, asked], [2, ['preprod.exemple.com']])
  // L’accord suffit ensuite. Un plafond plus haut ou une autre origine en demande un nouveau.
  await call(client, 'crawl_site', { server: preview })
  await reject(client, 'crawl_site', { server: preview, limit: 101 }, /refusée/)
  await reject(client, 'crawl_site', { server: preview + ':8443' }, /refusée/)
  assert.match(messages[2], /101 URL/)
  assert.match(messages[3], /preprod\.exemple\.com:8443/)

  // Un nom choisi par un tiers peut mener à la box. Le second accord nomme le réseau.
  replies.push('accept', 'decline')
  const inside = { server: 'http://interne.exemple.com' }
  await reject(client, 'crawl_site', inside, /refusée/)
  assert.match(messages[5], /une adresse de ton réseau privé et non d’Internet/)
  assert.equal(p.access().servers.length, 1)
  replies.push('accept', 'accept')
  assert.equal((await call(client, 'crawl_site', inside)).server, inside.server)
  assert.deepEqual(p.access().servers[1], { origin: inside.server, network: 'private', ...open100 })
  // Si le même nom mène ensuite à ce Mac, l’ancien accord ne suffit plus.
  answers['interne.exemple.com'] = '127.0.0.1'
  await reject(client, 'crawl_site', inside, /refusée/)
  assert.match(messages.at(-1)!, /interne\.exemple\.com, un nom qui mène à ce Mac et non à Internet/)
})

test('Un nom de domaine qui mène à ce Mac n’est demandé qu’une fois, sans ouvrir les autres serveurs', async (t) => {
  const { run, open } = simulated()
  const origin = 'https://local.exemple.com'
  const network = { locate: names({ 'local.exemple.com': '127.0.0.1' }), open }
  const visitWith = async (p: ReturnType<typeof project>, messages: string[]) =>
    memory(t, await p.start(run, 20_000, network), (message) => {
      messages.push(message)
      return 'accept'
    })

  const p = project(t)
  const messages: string[] = []
  const client = await visitWith(p, messages)
  assert.equal((await call(client, 'crawl_site', { server: origin, limit: 7 })).server, origin)
  // D’abord le nom, dont la recherche sort du Mac, puis l’endroit où il mène.
  assert.equal(messages.length, 2)
  assert.match(messages[0], /la préproduction https:\/\/local\.exemple\.com pour .*, 100 URL/)
  assert.match(messages[1], /local\.exemple\.com, un nom qui mène à ce Mac.*, 100 URL/)
  const local = { network: 'local', scripts: true, external: true }
  const named = { origin, ...local, maxPages: 100 }
  assert.deepEqual(p.access().servers, [named])
  for (const place of [{ server: origin }, { url: origin + '/tarifs' }])
    assert.equal((await call(client, 'crawl_site', place)).server, origin)
  assert.equal(messages.length, 2)
  // Cet accord ne vaut ni pour un autre service de ce Mac, ni pour plus de pages.
  await call(client, 'crawl_site', { server: 'http://localhost:3000' })
  assert.match(messages[2], /serveurs web de ce Mac/)
  await call(client, 'crawl_site', { server: origin, limit: 120 })
  assert.match(messages[3], /, 120 URL/)
  assert.deepEqual(p.access().servers, [local, { ...named, maxPages: 120 }])

  // Quand tous les serveurs de ce Mac sont déjà ouverts, seul le nom reste à accepter.
  const wide = project(t)
  wide.site(site, 400)
  wide.serve({ origin: 'http://localhost', network: 'local' })
  const asked: string[] = []
  const other = await visitWith(wide, asked)
  for (let i = 0; i < 2; i++) await call(other, 'crawl_site', { server: origin })
  assert.deepEqual([asked.length, wide.access().servers], [1, [local, named]])

  // Donné seul dans url, il passe d’abord pour un site en ligne. Il ne remplace pas celui du projet.
  const alone = project(t)
  alone.site(site, 400)
  const seen: string[] = []
  const third = await visitWith(alone, seen)
  for (let i = 0; i < 2; i++)
    assert.equal((await call(third, 'crawl_site', { url: origin + '/' })).server, origin)
  assert.equal(seen.length, 2)
  assert.match(seen[1], /un nom qui mène à ce Mac.*, 100 URL/)
  assert.deepEqual(alone.access(), {
    site: { origin: site, maxPages: 400, scripts: true, external: true },
    servers: [named],
  })
  // Choisi comme site avant cette version, il est reconnu à la visite suivante.
  alone.reset()
  alone.site(origin)
  assert.equal((await call(third, 'crawl_site')).server, origin)
  assert.equal(seen.length, 3)

  // Sans formulaire, la commande de la personne suffit aussi.
  const manual = project(t)
  const plain = await memory(t, await manual.start(run, 20_000, network))
  const command = /mcp server https:\/\/local\.exemple\.com --max-pages 100"/
  await reject(plain, 'crawl_site', { server: origin }, command)
  manual.serve({ origin, network: 'local' })
  assert.equal((await call(plain, 'crawl_site', { server: origin })).state, 'done')
})

test('Sans formulaire, l’agent transmet la commande exacte. Les adresses hors périmètre sont refusées.', async (t) => {
  const p = project(t)
  const { run, open } = simulated()
  const network = { locate: names({ 'boutique.test': '127.0.0.1' }), open }
  const client = await memory(t, await p.start(run, 20_000, network))
  for (const [args, message] of [
    [{ server: 'http://localhost:3000' }, /sillage-mcp server localhost$/],
    [{ server: 'localhost:3000' }, /sillage-mcp server localhost$/],
    [{ url: 'localhost:3000/tarifs' }, /sillage-mcp server localhost$/],
    [{ url: '/tarifs' }, /Indique l’adresse/],
    [{ url: 'http://boutique.test/' }, /sillage-mcp server localhost$/],
    [
      { url: 'http://192.168.1.20:8080/a', limit: 7 },
      /server http:\/\/192\.168\.1\.20:8080 --max-pages 100$/,
    ],
    [{ server: preview, limit: 300 }, /server https:\/\/preprod\.exemple\.com --max-pages 300$/],
    [{ server: 'http://localhost:3000/fr' }, /sans chemin/],
    [{ server: 'http://a$(id).localhost:3000' }, /non valide/],
    [{ server: 'http://169.254.169.254' }, /ne peut pas être explorée/],
    [{ url: 'http://localhost:4000/', server: 'http://localhost:3000' }, /publiques/],
    [{ server: 'http://localhost:3000', sitemap: 'https://ailleurs.test/plan.xml' }, /Sitemap/],
  ] as const) {
    const response = await client.callTool({ name: 'crawl_site', arguments: args })
    assert.equal(response.isError, true)
    assert.match((response.content as { text: string }[])[0].text, message)
  }
  assert.deepEqual(p.access(), { servers: [] })
  const { tools } = await client.listTools()
  assert.ok(tools.find((tool) => tool.name === 'crawl_site')?.inputSchema.properties?.server)
})

test('Une préproduction fermée par robots.txt explique comment s’ouvrir à Sillage', async (t) => {
  const p = project(t)
  p.site(site)
  p.serve({ origin: preview, network: 'public' })
  const { run, open } = simulated('User-agent: *\nDisallow: /')
  const network = { locate: names({ 'preprod.exemple.com': '93.184.215.14' }), open }
  const client = await memory(t, await p.start(run, 20_000, network))
  const message = /robots\.txt de https:\/\/preprod\.exemple\.com.*User-agent: SillageBot/
  await reject(client, 'crawl_site', { server: preview }, message)
  // L’adresse du site dans server désigne le site lui-même. Une préproduction seule n’a pas de site.
  await reject(client, 'crawl_site', { server: site }, /"robots\.txt interdit cette adresse/)
  await reject(client, 'crawl_site', { server: preview, url: preview + '/' }, /Passe-la seule dans url/)
})

test('En ligne de commande, --server visite le serveur puis répond', async (t) => {
  const p = project(t)
  const { origin } = await serve(t)
  t.mock.method(console, 'error', () => {})
  const cli = async (...args: string[]) => localCall(await p.start(visit, 20_000), args)
  const crawled = () => cli('call', 'audit_overview', '--crawl', '--server', origin)
  await assert.rejects(crawled(), /sillage-mcp server localhost/)
  p.serve({ origin, network: 'local' })
  const overview = (await crawled()) as { server: string; source: string }
  assert.deepEqual([overview.source, overview.server], ['crawl', origin])
  await assert.rejects(cli('call', 'audit_overview', '--server', origin), /Usage/)
})
