// Exécuter après cargo build --manifest-path native/Cargo.toml --release --features simulation --bin parity.
// Les durées Rust incluent le coût de la sérialisation JSON et du transport par tubes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pending } from '../src/checkpoint.ts'
import { failure } from '../src/coverage.ts'
import { crawlWithTransport } from '../src/crawler.ts'
import { demo, demoBefore, fixture, previousFixture } from '../src/demo.ts'
import { nativeFrontier } from '../src/frontier.ts'
import { History } from '../src/history.ts'
import { insights } from '../src/insights.ts'
import { lines } from '../src/lines.ts'
import { buildRenderer } from './build-render.mjs'
import { nativeRenderer } from './native-render.ts'

const binary = resolve(import.meta.dirname, '../native/target/release/parity')
const seed = 'https://parite.test/'
const limit = 10_000
const timings = {}
const insideRust = {}
let rustNanos = 0
async function measure(name, task) {
  const before = rustNanos
  const start = performance.now()
  const result = await task()
  timings[name] = Number((performance.now() - start).toFixed(2))
  // La file hybride fait un appel par page. Le moteur Rust actuel exécute tout le crawl en un appel.
  if (rustNanos !== before) insideRust[name] = Number(((rustNanos - before) / 1e6).toFixed(2))
  return result
}

// Une file de crawl par processus. Les appels sont séquentiels, sans multiplexage.
async function withRust(path, task) {
  const child = spawn(binary, [path], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 180_000 })
  await once(child, 'spawn')
  const done = once(child, 'close')
  const replies = lines(child.stdout)
  async function send(op, args = {}) {
    const line = JSON.stringify({ op, ...args }) + '\n'
    if (!child.stdin.write(line)) await once(child.stdin, 'drain')
    const reply = await replies.next()
    assert.ok(!reply.done, 'Le moteur Rust a fermé sa sortie pendant ' + op)
    const result = JSON.parse(reply.value)
    if (result.error) throw new Error(op + ' · ' + result.error)
    assert.ok(Object.hasOwn(result, 'ok'))
    assert.ok(Number.isSafeInteger(result.nanos) && result.nanos >= 0)
    rustNanos += result.nanos
    return result.ok
  }
  try {
    return await task(send)
  } finally {
    child.stdin.end()
    const [code] = await done
    assert.equal(code, 0)
  }
}

function withHistory(file, task) {
  const history = new History(file)
  try {
    return task(history)
  } finally {
    history.close()
  }
}

function linkCounts(file, id) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return Object.fromEntries(
      db
        .prepare('SELECT kind, COUNT(*) AS n FROM audit_links WHERE audit_id=? GROUP BY kind')
        .all(id)
        .map(({ kind, n }) => [kind, n]),
    )
  } finally {
    db.close()
  }
}

// Même site simulé pour les deux moteurs. Seule la date du crawl peut différer.
async function same(send, args, get) {
  const site = {}
  const [seed, limit, { sitemap, resources, server }] = args
  const expected = await crawlWithTransport(
    seed,
    // Une page peut aussi être appelée comme fichier. Elle garde alors la même réponse.
    async (url, signal) => (site[url] ??= await get(url, signal)),
    { limit, sitemap, resources, server },
  ).catch((error) => error.message)
  const actual = await send('scan', { args, site }).catch((error) => error.message)
  // Le moteur Rust n’archive pas une visite vide, sauf quand robots.txt l’interdit.
  const refused = typeof expected === 'string' || expected.pages[0].error !== 'robots'
  const problem = typeof expected === 'string' ? expected : refused && failure(expected)
  if (problem) assert.equal(actual, 'scan · ' + problem)
  else assert.deepEqual({ ...actual, created: expected.created }, expected)
  return expected
}

const shared = JSON.parse(
  await readFile(new URL('../tests/fixtures/technical.json', import.meta.url), 'utf8'),
)

// Chaque document du jeu commun est une page du même site, avec ses propres en-têtes.
async function signals(send) {
  const { markup, cases, robots, similarity } = shared
  const bodies = [
    markup.join(''),
    ...cases.map(({ html }) => html),
    ...Object.values(similarity).map((text) => '<main>' + text + '</main>'),
  ]
  const headers = [
    {},
    { 'X-Robots-Tag': 'Googlebot: nofollow', 'X-Frame-Options': 'DENY' },
    { 'Strict-Transport-Security': 'max-age=0', 'X-Content-Type-Options': 'nosniff' },
    { 'Content-Security-Policy': "frame-ancestors 'self'", 'Content-Type': 'text/html; charset=utf-8' },
  ]
  // Ces réponses servent aussi de pages, qui n’acceptent que gzip.
  const files = Object.values(shared.resources.files).filter(
    ({ headers }) => headers['content-encoding'] !== 'br',
  )
  const home = bodies.map((_, i) => '<a href="/' + i + '">Cas</a>').join('')
  for (const { text } of robots) {
    const args = [seed, 200, { javascript: false, resources: true }]
    let served = 0
    const { pages } = await same(send, args, async (url) => {
      if (url === seed + 'robots.txt') return { status: 200, body: text }
      const i = Number(url.slice(seed.length) || -1)
      if (Number.isNaN(i)) return files[served++ % files.length]
      if (i >= bodies.length) return { status: 404 }
      return { status: 200, headers: headers[(i + 1) % 4], body: bodies[i] ?? home }
    })
    assert.ok(pages.length >= bodies.length || pages[0].error === 'robots')
  }
  return bodies.length
}

// Un même site lu sur un serveur, sous son adresse publique ou sous celle du serveur.
const home = 'https://exemple.test/'
const places = [
  { origin: 'http://localhost:3000', network: 'local', declared: true },
  { origin: 'http://10.0.0.5:8080', network: 'private' },
  { origin: 'https://preprod.exemple.test', network: 'public' },
]
const closed = 'User-agent: *\nDisallow: /\n'

async function servers(send) {
  let visits = 0
  let refusals = 0
  for (const server of places) {
    const { origin, network } = server
    const documents = {
      ...shared.resources.pages,
      ...Object.fromEntries(shared.served.map(({ html }, i) => ['servi-' + i, html])),
    }
    const links = Object.keys(documents).map((path) => `<a href="${origin}/${path}">Suite</a>`)
    const sitemap = `<urlset>${[home + 'deux', origin + '/seule', 'http://localhost:4999/autre'].map((loc) => `<url><loc>${loc}</loc></url>`).join('')}</urlset>`
    const visit = (seed, start, robots, headers = {}) =>
      same(
        send,
        [seed, 40, { javascript: false, resources: true, server, sitemap: origin + '/plan.xml' }],
        async (url) => {
          assert.ok(url.startsWith(origin + '/'), url)
          const path = url.slice(origin.length + 1)
          const reply = { '': start, 'robots.txt': robots, 'plan.xml': { status: 200, body: sitemap } }[
            path
          ]
          if (reply === null) throw new Error('Aucune réponse')
          if (reply) return { ...reply, headers: { ...headers, ...reply.headers } }
          const html = documents[path]?.replaceAll('http://localhost:3000', origin)
          return html
            ? { status: 200, headers, body: html }
            : (shared.resources.files[path] ?? { status: 404 })
        },
      )
    const page = { status: 200, body: links.join('') }
    const moved = (location) => ({ status: 302, headers: { location } })
    const cases = [
      [page, { status: 200, body: shared.resources.robots + '\nSitemap: ' + origin + '/plan.xml' }],
      [page, { status: 404 }, { 'X-Robots-Tag': 'noindex' }],
      [page, { status: 200, body: closed }],
      [page, { status: 200, body: closed + 'User-agent: SillageBot\nAllow: /' }],
      [page, { status: 200, body: 'User-agent: *\nCrawl-delay: 31' }],
      ...[401, 429, 503].map((status) => [page, { status }]),
      [page, moved(origin + '/plan.xml')],
      [page, moved('https://ailleurs.test/robots.txt')],
      [page, null],
      ...[401, 503].map((status) => [{ status }, { status: 404 }]),
      [{ status: 200, body: '#'.repeat(2 ** 21 + 1) }, { status: 404 }],
      [moved(origin + '/deux'), { status: 404 }],
      [moved(origin.replace(/^https?/, 'https')), { status: 404 }],
      [moved(home), { status: 404 }],
      [null, { status: 404 }],
    ]
    // Une préproduction en ligne n’est jamais explorée sous sa propre adresse.
    for (const seed of network === 'public' ? [home] : [home, origin + '/'])
      for (const args of cases) {
        const result = await visit(seed, ...args)
        if (typeof result === 'string' || failure(result)) refusals++
        else assert.deepEqual(await send('insights', { data: result }), insights(result))
        visits++
      }
  }
  assert.equal(visits, 5 * 18)
  assert.ok(refusals > 20 && refusals < 50, 'refus · ' + refusals)
  return visits
}

// Le premier audit d’un serveur, puis celui d’un agent, ajoutent une colonne à l’historique. Chaque
// moteur relit l’autre. L’application ne lit que des visites d’agents écrites par Node.
async function servedHistory(dir, send, file) {
  const [local, other] = places
  const get = async (url) =>
    url.endsWith('/robots.txt')
      ? { status: 404 }
      : { status: 200, body: '<title>Page</title><a href="/suite">Suite</a>' }
  const node = join(dir, 'serveurs-node.sqlite')
  const rows = (path) => withHistory(path, (h) => h.list().map((row) => ({ ...row })))
  const audits = []
  const visits = [
    [undefined],
    [local],
    [other],
    [undefined],
    [local],
    [undefined, 'Claude Code'],
    [local, 'Codex'],
  ]
  for (const [minute, [server, agent]] of visits.entries()) {
    // Celles des agents s’arrêtent à une page sur deux.
    const data = await crawlWithTransport(home, get, { server, limit: agent ? 1 : 20 })
    const created = `2026-12-26T10:0${minute}:00.000Z`
    audits.push({ ...data, created, ...(agent ? { agent } : {}) })
  }
  for (const data of audits) {
    const id = await send('archive', { data })
    assert.equal(
      withHistory(node, (h) => h.archive(data)),
      id,
    )
    assert.deepEqual(
      withHistory(file, (h) => h.read(id)),
      data,
    )
    const links = linkCounts(node, id)
    assert.deepEqual(links, data.agent ? {} : { navigation: 2 })
    assert.deepEqual(linkCounts(file, id), links)
  }
  const late = { ...audits.at(-1), created: '2026-12-26T10:07:00.000Z' }
  audits.push(late)
  for (const path of [node, file])
    assert.equal(
      withHistory(path, (h) => h.save(late)),
      audits.length,
    )
  assert.deepEqual(await send('read', { id: audits.length }), late)
  const expected = rows(node)
  assert.deepEqual(
    expected.map((row) => row.server),
    audits.map((data) => data.server?.origin).reverse(),
  )
  assert.deepEqual(
    expected.map(({ agent, partial }) => [agent, partial]),
    audits.map(({ agent }) => [agent, agent && true]).reverse(),
  )
  assert.deepEqual(rows(file), expected)
  assert.deepEqual(await send('list'), expected)
  assert.deepEqual(await send('importList'), expected)
  for (const server of [undefined, local.origin, other.origin, 'http://localhost:4000'])
    for (const before of [1, 2, 3, 4, 5, 6, 7, 8, 9])
      for (const total of [2, 3])
        assert.equal(
          await send('baseline', { seed: home, before, server, total }),
          withHistory(node, (h) => h.baseline(home, false, before, server, total)) ?? null,
        )
}

async function sample(file, send) {
  const data = await demo()
  const previous = await demoBefore()
  const { seed, pages } = data
  assert.equal(pages.length, 24)
  // Compare the entire document, including robots, GEO and XML, on the same input bytes.
  for (const [expected, get] of [
    [data, fixture],
    [previous, previousFixture],
  ]) {
    const options = { javascript: false, sitemap: expected.sitemap.url, resources: true }
    const args = [seed, expected.limit, options]
    const result = await same(send, args, get)
    assert.deepEqual({ ...result, created: expected.created }, expected)
  }
  const queue = await nativeFrontier(
    (data) => send('frontier', { data }),
    { seed, limit: data.limit, queue: [{ url: seed, depth: 0 }], done: 0, spent: 0, sitemap: true },
    new Set([seed]),
    (url) => new URL(url).origin === new URL(seed).origin,
  )
  // Rejouer les liens et redirections de la démo avant les URL du sitemap.
  for (const page of pages) {
    if (!queue.next) await queue.sitemap(data.sitemap.urls)
    assert.deepEqual(queue.next, { url: page.url, depth: page.depth })
    const { keep, limited } = await queue.page(page, Infinity)
    assert.equal(keep, page.links.length)
    assert.equal(limited, false)
  }
  assert.equal(queue.next, null)
  for (const crawl of [previous, data]) {
    assert.deepEqual(await send('insights', { data: crawl }), insights(crawl))
  }

  // Lecture seule d'une base créée par Node. Aucun octet de la base ne change.
  const first = withHistory(file, (h) => h.archive(previous))
  const bytes = await readFile(file)
  const entries = withHistory(file, (h) => h.list().map((row) => ({ ...row })))
  assert.deepEqual(await send('importList'), entries)
  assert.deepEqual(await send('importRead', { id: first }), previous)
  assert.ok(bytes.equals(await readFile(file)))
  assert.equal(await send('archive', { data: previous }), first)
  const id = await send('archive', { data })
  assert.notEqual(id, first)
  assert.deepEqual(
    withHistory(file, (h) => h.read(id)),
    data,
  )
  assert.equal(
    withHistory(file, (h) => h.archive(data)),
    id,
  )
  assert.deepEqual(linkCounts(file, id), {
    navigation: pages.reduce((n, page) => n + page.links.length, 0),
    redirect: pages.filter((page) => page.redirect).length,
  })
  assert.equal(await send('baseline', { seed, before: id }), first)
  assert.equal(await send('baseline', { seed, before: id, javascript: true }), null)
  await send('remove', { id: first })
  assert.deepEqual(
    await send('list'),
    withHistory(file, (h) => h.list().map((row) => ({ ...row }))),
  )
  assert.deepEqual(linkCounts(file, first), {})
  assert.equal(await send('baseline', { seed, before: id }), null)
}

// Arbre binaire de 10 000 pages HTML, sans HTTP, DNS ni accès aux profils.
async function transport(url) {
  if (url === seed + 'robots.txt') return { status: 404 }
  const i = Number(url.slice(seed.length) || 1)
  const links = [2 * i, 2 * i + 1]
    .filter((n) => n <= limit)
    .map((n) => '<a href="/' + n + '">Suite</a>')
    .join('')
  return {
    status: 200,
    body: '<title>Page ' + i + '</title><h1>Article ' + i + '</h1><a href="/">Accueil</a>' + links,
  }
}

async function resume(file, checkpoint, send) {
  const controller = new AbortController()
  let count = 0
  await assert.rejects(
    crawlWithTransport(seed, transport, {
      limit: 20,
      checkpoint,
      signal: controller.signal,
      onPage: () => {
        if (++count === 7) controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(pending(checkpoint).total, 7)
  const result = await send('scan', { checkpoint: true })
  const reference = await crawlWithTransport(seed, transport, { limit: 20 })
  assert.deepEqual({ ...result, created: reference.created }, reference)
  assert.deepEqual(result.reasons, ['limit'])
  // The same checkpoint can also be started in Rust and resumed in Node.
  await rm(checkpoint)
  const partial = await send('scan', {
    args: [seed, 20, { javascript: false }],
    checkpoint: true,
    pause: 7,
  })
  assert.equal(partial.total, 7)
  assert.deepEqual(pending(checkpoint), partial)
  const finished = await crawlWithTransport(seed, transport, { limit: 20, checkpoint })
  assert.deepEqual({ ...finished, created: reference.created }, reference)
  // Ici Rust crée le schéma SQLite de zéro, puis Node rouvre l’audit partiel.
  const id = await send('archive', { data: result })
  assert.deepEqual(
    withHistory(file, (h) => h.read(id)),
    result,
  )
}

// Une visite avec contrôle des fichiers, suspendue par un moteur et terminée par l’autre.
async function resumeResources(checkpoint, send, server) {
  const { robots, pages, files, expected } = shared.resources
  const seed = home
  const from = server ? server.origin + '/' : seed
  const site = { [from + 'robots.txt']: { status: 200, body: robots } }
  for (const [path, body] of Object.entries(pages)) site[from + path] = { status: 200, body }
  for (const [path, reply] of Object.entries(files)) site[from + path] = reply
  const get = async (url) => {
    if (!site[url]) throw new Error('Aucune réponse')
    return site[url]
  }
  const args = [seed, 20, { javascript: false, resources: true, server }]
  const reference = await same(send, args, get)
  if (!server)
    assert.deepEqual(
      reference.pages.map((page) => page.resources),
      expected,
    )
  const partial = await send('scan', { args, site, checkpoint: true, pause: 1 })
  assert.deepEqual([partial.total, partial.resources, partial.server], [1, true, server])
  assert.deepEqual(pending(checkpoint), partial)
  const node = await crawlWithTransport(seed, get, { checkpoint, resources: true, server })
  assert.deepEqual({ ...node, created: reference.created }, reference)
  for (const suffix of ['', '-wal', '-shm']) await rm(checkpoint + suffix, { force: true })
  const controller = new AbortController()
  const { signal } = controller
  await assert.rejects(
    crawlWithTransport(seed, get, {
      checkpoint,
      resources: true,
      server,
      signal,
      onPage: () => controller.abort(),
    }),
  )
  const rust = await send('scan', { site, checkpoint: true })
  assert.deepEqual({ ...rust, created: reference.created }, reference)
}

// Un site dont le contenu vient de ses scripts. Chaque moteur confie ses pages à son propre programme
// WebKit et lui fournit les scripts. Les pages refusées diffèrent selon le serveur.
const program = buildRenderer()
const scripted = {
  '': '<script type="module" src="/app.js"></script>',
  ancre: "<script>location.hash = '/accueil'; document.title = location.hash</script>",
  noindex:
    '<script>document.head.insertAdjacentHTML("beforeend", "<meta name=robots content=noindex>")</script>',
  lourde: '<script src="/lourd.js"></script>',
  gourmande: Array.from({ length: 13 }, (_, i) => `<script src="/petit.js?${i}"></script>`).join(''),
  interdite: '<script src="/prive/app.js"></script>',
  'sans-script': '<script src="/absent.js"></script>',
  ailleurs: '<script>location.href = "/connexion"</script>',
}
const plain = '<title>Sans rendu</title><script>document.title = "Rendu"</script>'
const js = (body) => ({ status: 200, headers: { 'content-type': 'text/javascript' }, body })
const menu = [...Object.keys(scripted), 'relais', 'supprimee', 'notice.pdf']
  .map((path) => `<a href="/${path}">Suite</a>`)
  .join('')
const answers = {
  'robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /prive/' },
  'app.js': js(`import { menu } from './menu.js'
    const { titre } = await (await fetch('/produits.json?page=1')).json()
    document.title = titre
    document.body.innerHTML = '<h1>' + titre + '</h1><img src="/absente.png">' + menu`),
  'menu.js': js('\ufeffexport const menu = ' + JSON.stringify(menu)),
  'produits.json?page=1': {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ titre: 'Été 🌊 « à "bord" » \\ \u2028 fin' }),
  },
  'lourd.js': js('document.title = "Lourde"//' + '.'.repeat(3 * 2 ** 20)),
  ...Object.fromEntries(scripted.gourmande.match(/petit[^"]+/g).map((path) => [path, js('')])),
  'absent.js': { status: 404 },
  relais: { status: 203, body: plain },
  supprimee: { status: 404, body: plain },
  'notice.pdf': { status: 200, headers: { 'content-type': 'application/pdf' }, body: plain },
}

async function rendering(dir, server, i) {
  const from = server ? server.origin + '/' : home
  const site = {}
  for (const [path, html] of Object.entries(scripted))
    site[from + path] = { status: 200, body: '<title>Vide</title>' + html }
  for (const [path, reply] of Object.entries(answers)) site[from + path] = reply
  const get = async (url) => {
    if (!site[url]) throw new Error('Aucune réponse')
    return site[url]
  }
  const engine = nativeRenderer(program)
  const node = (options) =>
    crawlWithTransport(home, get, { resources: true, server, render: engine.render, ...options })
  const args = [home, 20, { javascript: true, resources: true, server }]
  const file = join(dir, `rendu-${i}.sqlite`)
  const checkpoint = join(dir, `rendu-${i}.pending.sqlite`)
  try {
    await withRust(file, async (send) => {
      const [expected, actual] = await Promise.all([node(), send('scan', { args, site, program })])
      assert.deepEqual({ ...actual, created: expected.created }, expected)
      const own = server && server.network !== 'public'
      assert.deepEqual(
        Object.fromEntries(expected.pages.map((page) => [page.url.slice(home.length), page.error])),
        {
          ...Object.fromEntries(menu.match(/(?<=href="\/)[^"]*/g).map((path) => [path, ''])),
          ...(own ? {} : { lourde: 'render', gourmande: 'render' }),
          interdite: 'render',
          'sans-script': 'render',
          ailleurs: 'render',
        },
      )
      const [first] = expected.pages
      assert.equal(first.h1[0], 'Été 🌊 « à "bord" » \\ fin')
      assert.equal(first.resources.checked.length, 2)
      assert.deepEqual(
        expected.pages.filter((page) => page.title === 'Rendu'),
        [],
      )
      // Suspendue par un moteur, la visite est finie par l’autre, avec le même rendu. La quatrième page,
      // trop lourde pour un site en ligne, n’est pas rendue.
      if (i) return
      const limit = 4
      const same = (data) => {
        assert.deepEqual(data.pages, expected.pages.slice(0, limit))
        assert.deepEqual([data.javascript, data.reasons], [true, ['limit', 'render']])
      }
      const partial = await send('scan', {
        args: [home, limit, args[2]],
        site,
        program,
        checkpoint: true,
        pause: 2,
      })
      assert.deepEqual([partial.total, partial.javascript], [2, true])
      assert.deepEqual(pending(checkpoint), partial)
      same(await node({ checkpoint, limit }))
      for (const suffix of ['', '-wal', '-shm']) await rm(checkpoint + suffix, { force: true })
      const controller = new AbortController()
      const { signal } = controller
      await assert.rejects(node({ checkpoint, limit, signal, onPage: () => controller.abort() }))
      assert.equal(pending(checkpoint).total, 1)
      const finished = await send('scan', { site, program, checkpoint: true })
      same(finished)
      const id = await send('archive', { data: finished })
      assert.deepEqual(
        withHistory(file, (h) => h.read(id)),
        finished,
      )
      assert.equal(await send('baseline', { seed: home, before: id + 1, javascript: true }), id)
      assert.equal(await send('baseline', { seed: home, before: id + 1 }), null)
    })
  } finally {
    await engine.close()
  }
}

async function volume(file, send) {
  const node = await measure('crawlNode', () => crawlWithTransport(seed, transport, { limit }))
  const rust = await measure('crawlRustFrontier', () =>
    crawlWithTransport(seed, transport, {
      limit,
      frontier: (data) => send('frontier', { data }),
    }),
  )
  assert.equal(node.pages.length, limit)
  assert.equal(node.truncated, false)
  assert.deepEqual({ ...rust, created: node.created }, node)
  const current = await measure('crawlRust', () =>
    send('scan', { args: [seed, limit, { javascript: false }] }),
  )
  assert.equal(current.pages.length, limit)
  for (const [index, page] of current.pages.entries()) assert.deepEqual(page, node.pages[index])
  assert.deepEqual({ ...current, pages: [], created: node.created }, { ...node, pages: [] })
  const report = await measure('insightsNode', () => insights(node))
  assert.equal(report.links, 2 * limit - 1)
  assert.equal(report.hashed, limit)
  const native = await measure('insightsRust', () => send('insights', { data: node }))
  assert.deepEqual(native, report)

  // Alterner les lecteurs et les rédacteurs sur une même base.
  const first = await measure('archiveNode', () => withHistory(file, (h) => h.archive(node)))
  const read = await measure('readRust', () => send('read', { id: first }))
  assert.deepEqual(read, node)
  const data = { ...rust, created: new Date(Date.parse(node.created) + 1000).toISOString() }
  const second = await measure('archiveRust', () => send('archive', { data }))
  assert.notEqual(second, first)
  const restored = await measure('readNode', () => withHistory(file, (h) => h.read(second)))
  assert.deepEqual(restored, data)
  assert.deepEqual(linkCounts(file, first), linkCounts(file, second))
  assert.deepEqual(linkCounts(file, second), { navigation: report.links })
  assert.deepEqual(await send('read', { id: second }), restored)
  return { pages: node.pages.length, links: report.links }
}

const dir = await mkdtemp(join(tmpdir(), 'sillage-parity-'))
try {
  const sampleFile = join(dir, 'demo.sqlite')
  const resumeFile = join(dir, 'resume.sqlite')
  const volumeFile = join(dir, 'volume.sqlite')
  const documents = await withRust(sampleFile, async (send) => {
    await sample(sampleFile, send)
    return signals(send)
  })
  await withRust(resumeFile, (send) => resume(resumeFile, join(dir, 'resume.pending.sqlite'), send))
  for (const [i, server] of [undefined, ...places].entries())
    await withRust(join(dir, `files-${i}.sqlite`), (send) =>
      resumeResources(join(dir, `files-${i}.pending.sqlite`), send, server),
    )
  const served = join(dir, 'serveurs.sqlite')
  const servedVisits = await withRust(served, async (send) => {
    await servedHistory(dir, send, served)
    return servers(send)
  })
  // Avant les mesures. WebKit attend surtout que les pages se calment.
  await Promise.all([undefined, ...places].map((server, i) => rendering(dir, server, i)))
  const totals = await withRust(volumeFile, (send) => volume(volumeFile, send))
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        transport: 'offline',
        demoPages: 24,
        sharedDocuments: documents,
        servedVisits,
        renderedPages: Object.keys(scripted).length,
        resumedAt: 7,
        ...totals,
        millisecondsIncludingIPC: timings,
        millisecondsInsideRust: insideRust,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
