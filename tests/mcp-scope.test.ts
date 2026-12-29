// Pages à lire, version mobile et liens vers d’autres sites demandés par un agent.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { crawl, crawlWithTransport, type CrawlOptions } from '../src/crawler.ts'
import { demo, demoSeed } from '../src/demo.ts'
import { createMcpServer } from '../src/mcp.ts'
import { call, memory, project, reject, type Run } from './mcp-client.ts'

const origin = demoSeed.slice(0, -1)
const at = (day: number) => `2026-12-1${day}T10:00:00.000Z`

/** Visite simulée qui retient ce qu’elle a reçu. */
function recorder() {
  const asked: CrawlOptions[] = []
  const run: Run = async (seed, options) => {
    asked.push(options)
    const { mobile, server } = options
    const created = at(asked.length + 3)
    return { ...(await demo()), seed, server, created, ...(mobile ? { mobile } : {}) }
  }
  return { asked, run }
}

test('Un agent écrit les réglages comme dans la fenêtre, et la visite n’en reçoit que les chemins', async (t) => {
  const p = project(t)
  p.site(origin)
  const { asked, run } = recorder()
  const client = await memory(t, await p.start(run, 5000))
  await call(client, 'crawl_site', {
    urls: ['/guide', origin + '/contact#plan', '/guide'],
    ignore: ['utm_*'],
  })
  assert.deepEqual(asked[0].scope, { list: ['/guide', '/contact'], ignore: ['utm_*'] })
  // Pour quelques pages, le sitemap n’est relu que si l’agent le donne.
  assert.equal(asked[0].discoverSitemap, false)
  await call(client, 'crawl_site', { only: ['blog/'], exclude: ['/blog/auteurs/', '/*?tri='] })
  assert.deepEqual(asked[1].scope, { only: ['/blog/'], exclude: ['/blog/auteurs/', '/*?tri='] })
  assert.equal(asked[1].discoverSitemap, true)
  await call(client, 'crawl_site')
  assert.equal(asked[2].scope, undefined)

  for (const [args, message] of [
    [{ urls: ['https://autre.test/guide'] }, /n’est pas sur maison-orme\.test/],
    // L’agent a reçu cette adresse avec ses paramètres masqués.
    [{ urls: ['/compte?…'] }, /sans paramètres.*only/],
    [{ urls: ['/guide', '/contact'], limit: 2 }, /limit doit valoir au moins 3/],
    [{ urls: [] }, /urls/],
    [{ ignore: ['*jeton'] }, /n’est pas un nom de paramètre/],
    [{ login: 'a:b' }, /login/],
  ] as const)
    await reject(client, 'crawl_site', args, message)
  assert.equal(asked.length, 3)
})

test('Une liste plus longue que l’accord en demande un nouveau, avec la place de ses redirections', async (t) => {
  const p = project(t)
  p.site(origin, 3)
  const { asked, run } = recorder()
  const messages: string[] = []
  const client = await memory(t, await p.start(run, 5000), (message) => {
    messages.push(message)
    return 'accept'
  })
  await call(client, 'crawl_site', { urls: ['/', '/a', '/b'] })
  assert.deepEqual([messages.length, asked[0].limit], [0, 3])
  await call(client, 'crawl_site', { urls: ['/a', '/b', '/c'] })
  // La page de départ, trois adresses et celle où chacune peut rediriger.
  assert.match(messages[0], /maison-orme\.test pour le projet site, 8 URL au plus par crawl/)
  assert.deepEqual([p.read()?.maxPages, asked[1].limit], [8, 8])
  await call(client, 'crawl_site', { urls: ['/a', '/b', '/c', '/d'] })
  assert.deepEqual([messages.length, asked[2].limit], [1, 8])
  // Le nombre que l’agent choisit reste le sien. Aucun accord ne dépasse mille pages.
  await call(client, 'crawl_site', { urls: ['/a', '/b'], limit: 3 })
  const many = Array.from({ length: 999 }, (_, i) => '/' + i)
  await call(client, 'crawl_site', { urls: many })
  assert.deepEqual([messages.length, asked[3].limit, asked[4].limit], [2, 3, 1000])
})

test('Un périmètre fixé au lancement n’offre pas ces réglages', async (t) => {
  const { run } = recorder()
  const client = await memory(
    t,
    await createMcpServer(['--allow-origin', origin], (url, options = {}) => run(url, options)),
  )
  const { tools } = await client.listTools()
  const schema = tools.find((tool) => tool.name === 'crawl_site')?.inputSchema.properties
  assert.deepEqual(Object.keys(schema ?? {}), ['url', 'limit', 'sitemap', 'resources'])
  await reject(client, 'crawl_site', { external: true })
})

test('Un ancien accord n’annonçait pas les liens vers d’autres sites. Il est redemandé une fois', async (t) => {
  const p = project(t)
  p.site(origin, 400)
  const choices = join(p.home, '.config/sillage/projects')
  const path = join(choices, readdirSync(choices)[0])
  const older = (accord: object) => writeFileSync(path, JSON.stringify(accord))
  older({ origin, maxPages: 400, scripts: true })
  const { asked, run } = recorder()
  const messages: string[] = []
  const answers = ['decline', 'accept', 'accept'] as const
  const client = await memory(
    t,
    await p.start(run, 5000),
    (message) => answers[messages.push(message) - 1],
  )
  // L’accord suffit toujours pour le reste, images comprises.
  await call(client, 'crawl_site', { resources: true })
  assert.deepEqual([messages.length, asked[0].external], [0, undefined])
  await reject(client, 'crawl_site', { external: true }, /refusée/)
  assert.deepEqual([p.read()?.external, asked.length], [undefined, 1])
  await call(client, 'crawl_site', { external: true })
  assert.match(
    messages[1],
    /^L’accord actuel ne couvre pas le contrôle des liens vers d’autres sites\. Autoriser .*400 URL au plus par crawl, plus 500 images, CSS et JavaScript et 500 liens vers d’autres sites si/,
  )
  const whole = { origin, maxPages: 400, scripts: true, external: true }
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), whole)
  await call(client, 'crawl_site', { external: true })
  assert.deepEqual([messages.length, asked.length, asked[2].external], [2, 3, true])

  // Les deux manques tiennent dans une seule demande. Sans formulaire, dans une seule commande.
  older({ origin, maxPages: 400 })
  const both = { external: true, javascript: true }
  const plain = await memory(t, await p.start(run, 5000))
  await reject(
    plain,
    'crawl_site',
    both,
    /pas encore l’exécution des scripts ni le contrôle des liens vers d’autres sites pour https:\/\/maison-orme\.test\. .* --max-pages 400/,
  )
})

test('Sans précision, la visite garde la version de l’audit ouvert et se compare à elle', async (t) => {
  const p = project(t)
  const data = await demo()
  p.save('org.sillage.native', { ...data, created: at(1) }, { ...data, created: at(2), mobile: true })
  p.site(origin)
  const { asked, run } = recorder()
  const client = await memory(t, await p.start(run, 5000))
  const { audit, scope, mobile } = await call(client, 'audit_summary')
  assert.deepEqual([audit, scope, mobile], ['native-2', ['Version mobile.'], true])
  assert.equal((await call(client, 'crawl_site')).before, at(2))
  assert.equal((await call(client, 'crawl_site', { mobile: false })).before, at(1))
  assert.deepEqual(
    asked.map((options) => !!options.mobile),
    [true, false],
  )
})

type Row = { page: { url: string }; change: string }

/** Petit site local, où chaque chemin donne ses liens, ou un statut. */
async function shop(t: TestContext, pages: Record<string, string[] | number>) {
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url!)
    const page = pages[req.url!] ?? 404
    if (typeof page === 'number') return res.writeHead(page).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    const links = page.map((path) => `<a href="${path}">${path}</a>`)
    res.end('<!doctype html><title>Boutique</title>' + links.join(''))
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { requests, local: `http://localhost:${(server.address() as AddressInfo).port}` }
}

test('Une correction se vérifie en relisant sa page seule', async (t) => {
  const p = project(t)
  const links = ['/cassee', '/saine', '/autre']
  const pages: Record<string, string[] | number> = {
    '/': links,
    '/saine': links,
    '/autre': ['/'],
    '/cassee': 404,
  }
  const { requests, local } = await shop(t, pages)
  p.serve({ origin: local, network: 'local' })
  const visit: Run = (url, options) => crawl(url, options)
  const client = await memory(t, await p.start(visit, 20_000))
  /** Relire ces pages, puis lire ce qu’un contrôle y a changé. */
  const reread = async (code: string, ...urls: string[]) => {
    await call(client, 'crawl_site', { server: local, urls })
    const { counts, rows, partial } = await call(client, 'audit_changes', { code })
    assert.equal(partial, true)
    const changed = (rows as Row[]).map(({ page, change }) => [new URL(page.url).pathname, change])
    return { counts, changed: Object.fromEntries(changed) }
  }
  const none = { new: 0, persistent: 0, resolved: 0, unknown: 0 }
  await call(client, 'crawl_site', { server: local })

  // Le lien est toujours là, et sa cible n’a pas été relue. Rien ne dit qu’il est réparé.
  const still = await reread('broken_link', '/saine')
  assert.deepEqual(still.changed, { '/': 'unknown', '/saine': 'unknown' })
  pages['/saine'] = ['/autre']
  requests.length = 0
  const removed = await reread('broken_link', '/saine')
  // L’accueil est lu une première fois pour savoir quel site ce serveur sert.
  assert.deepEqual(requests, ['/', '/robots.txt', '/', '/saine'])
  // La première vérification n’a pas remplacé l’audit complet, qui sait que /autre répond.
  assert.deepEqual(removed.changed, { '/': 'unknown', '/saine': 'resolved' })
  assert.deepEqual((await reread('broken_link', '/saine', '/cassee')).changed, {
    '/': 'persistent',
    '/saine': 'resolved',
  })
  // Une nouvelle cible se vérifie avec sa page.
  pages['/saine'] = pages['/nouvelle'] = ['/nouvelle']
  assert.equal((await reread('broken_link', '/saine')).changed['/saine'], 'unknown')
  const added = await reread('broken_link', '/saine', '/nouvelle')
  assert.equal(added.changed['/saine'], 'resolved')

  pages['/cassee'] = links
  const target = await reread('broken_link', '/cassee')
  // Personne n’a demandé /saine. Elle ne compte ni parmi les corrections, ni parmi les doutes.
  assert.deepEqual(target.counts, { ...none, resolved: 1, outside: 1 })
  assert.deepEqual(target.changed, { '/': 'resolved' })
  assert.deepEqual((await reread('http_4xx', '/cassee')).counts, { ...none, resolved: 1 })
  const { rows } = await call(client, 'audit_changes', { code: 'broken_link', change: 'outside' })
  assert.deepEqual(
    (rows as Row[]).map(({ page }) => page.url),
    [local + '/saine'],
  )

  // Le serveur se dit surchargé avant /saine, que l’agent avait demandée. Elle reste à vérifier.
  pages['/autre'] = 503
  const cut = await reread('broken_link', '/autre', '/saine')
  assert.deepEqual(
    [cut.changed['/saine'], cut.counts],
    ['unknown', { ...none, persistent: 1, unknown: 1 }],
  )
})

test('Une nouvelle session s’ouvre sur l’audit qui a exploré le site, pas sur une longue liste', async (t) => {
  const p = project(t)
  p.site(origin)
  const data = await demo()
  let day = 3
  const run: Run = async (seed, { scope }) => {
    const { list } = scope ?? {}
    const created = at(++day)
    if (!list) return { ...data, seed, created }
    return { ...data, seed, created, scope: { list: list.length }, pages: data.pages.slice(0, 20) }
  }
  const client = await memory(t, await p.start(run, 5000))
  await call(client, 'crawl_site')
  await call(client, 'crawl_site', { urls: data.pages.slice(1, 20).map(({ url }) => url) })
  const { rows } = await call(client, 'list_audits')
  assert.deepEqual(
    (rows as { id: string; list?: boolean }[]).map(({ id, list }) => [id, list]),
    [
      ['native-2', true],
      ['native-1', undefined],
    ],
  )
  const next = await memory(t, await p.start(run, 5000))
  assert.equal((await call(next, 'audit_summary')).audit, 'native-1')
})

test('Un site protégé se dit, sans que l’agent réclame le mot de passe', async (t) => {
  const p = project(t)
  p.site(origin)
  const run: Run = (url, options) => crawlWithTransport(url, async () => ({ status: 401 }), options)
  const client = await memory(t, await p.start(run, 5000))
  await reject(
    client,
    'crawl_site',
    {},
    /demande un mot de passe \(HTTP 401\)\. La personne peut l’explorer elle-même.*Ne le lui demande pas\. La capture précédente reste active/,
  )
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
})
