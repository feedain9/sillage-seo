import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { crawlWithTransport, type CrawlOptions } from '../src/crawler.ts'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import { localCall } from '../src/mcp-call.ts'
import { ideaCode } from '../src/linking.ts'
import { listenHttp } from '../src/mcp-http.ts'
import { triagePath, writeTriage } from '../src/triage-store.ts'
import { ignore, mark, untouched, withRule, type Triage } from '../src/triage.ts'
import { call, memory, project, reject, remote, type Run } from './mcp-client.ts'

const origin = demoSeed.slice(0, -1)
// Le crawl simulé avance à la demande du test et respecte les deux signaux.
function controlled() {
  const { promise, resolve } = Promise.withResolvers<void>()
  const calls: { url: string; options: CrawlOptions }[] = []
  const run: Run = async (url, options) => {
    calls.push({ url, options })
    const data = await demo()
    options.onPage?.(data.pages[0])
    const stopped = new Promise<void>((done) =>
      options.finish?.addEventListener('abort', () => done(), { once: true }),
    )
    const aborted = new Promise<never>((_, fail) =>
      options.signal?.addEventListener('abort', () => fail(new Error('secret réseau')), { once: true }),
    )
    await Promise.race([promise, stopped, aborted])
    if (!options.finish?.aborted) return data
    return { ...data, pages: data.pages.slice(0, 3), truncated: true, reasons: ['stopped'] }
  }
  return { run, calls, finish: resolve }
}

test('Sans site choisi, crawl_site demande l’accord de la personne et l’enregistre pour le projet', async (t) => {
  const p = project(t)
  const messages: string[] = []
  const answers = ['decline', 'cancel', 'accept'] as const
  let runs = 0
  const server = await p.start(async (url, options) => {
    runs++
    assert.equal(url, demoSeed)
    assert.equal(options.limit, 20)
    assert.equal(options.discoverSitemap, true)
    return demo()
  }, 5000)
  const client = await memory(t, server, (message) => answers[messages.push(message) - 1])
  const args = { url: demoSeed, limit: 20 }
  await reject(client, 'crawl_site', args, /refusée/)
  await reject(client, 'crawl_site', args, /site https:\/\/maison-orme\.test --max-pages 100/)
  assert.equal(p.read(), undefined)
  assert.equal(runs, 0)
  const done = await call(client, 'crawl_site', args)
  assert.equal(done.state, 'done')
  assert.equal(done.source, 'crawl')
  assert.equal(done.beforeAvailable, false)
  assert.deepEqual(p.read(), { origin, maxPages: 100, scripts: true, external: true })
  assert.equal(messages.length, 3)
  assert.match(messages[2], /https:\/\/maison-orme\.test pour le projet site, 100 URL/)
  // L’accord suffit pour la suite. Un plafond plus haut demande une nouvelle réponse.
  await call(client, 'crawl_site', { limit: 20 })
  assert.equal(messages.length, 3)
  await reject(client, 'crawl_site', { limit: 1001 })
  for (const url of [
    'http://169.254.169.254/',
    'http://[fe80::1]/',
    demoSeed + '?q=1',
    'file:///etc/hosts',
  ])
    await reject(client, 'crawl_site', { url })
  assert.equal(messages.length, 3)
})

test('En HTTP, la demande d’accord arrive à un client qui n’écoute que la réponse de son appel', async (t) => {
  const p = project(t)
  const token = 'jeton-de-test-'.repeat(3)
  const server = await listenHttp(0, token, () => p.start())
  t.after(() => server.close())
  const asked: string[] = []
  const client = await remote(t, server.address, token, (message) => {
    asked.push(message)
    return 'accept'
  })
  assert.equal((await call(client, 'crawl_site', { url: demoSeed })).source, 'crawl')
  assert.equal(asked.length, 1)
  assert.equal(p.read()?.origin, origin)
})

test('Un crawl long rend la main, se suit avec crawl_status et n’efface pas l’audit ouvert', async (t) => {
  const p = project(t)
  p.site(origin, 40)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  await reject(client, 'crawl_status', {}, /Aucun crawl/)
  const first = await call(client, 'crawl_site')
  assert.equal(first.state, 'running')
  assert.equal(first.pages, 1)
  assert.equal(first.limit, 40)
  assert.match(String(first.next), /crawl_status/)
  assert.match(String((await call(client, 'audit_summary')).next), /en cours/)
  assert.equal((await call(client, 'audit_overview')).source, 'demo')
  await reject(client, 'crawl_site', {}, /déjà en cours/)
  assert.equal((await call(client, 'crawl_status')).state, 'running')
  site.finish()
  const done = await call(client, 'crawl_status')
  assert.equal(done.state, 'done')
  assert.equal(done.source, 'crawl')
  assert.equal(done.pages, 24)
  assert.equal(site.calls.length, 1)
})

test('Changer de site attend la fin du crawl en cours et annonce le remplacement', async (t) => {
  const p = project(t)
  p.site(origin, 40)
  const site = controlled()
  const messages: string[] = []
  let answer: () => Promise<void> = async () => {}
  const client = await memory(t, await p.start(site.run), async (message) => {
    messages.push(message)
    await answer()
    return 'accept' as const
  })
  const other = { url: 'https://autre.test/' }
  await call(client, 'crawl_site')
  // La personne n’est pas dérangée pour une demande qui abandonnerait le crawl.
  await reject(client, 'crawl_site', other, /déjà en cours/)
  assert.deepEqual(messages, [])
  assert.equal(site.calls[0].options.signal?.aborted, false)
  await call(client, 'crawl_status', { stop: true })

  // Un second appel lance un crawl pendant que la personne lit la demande.
  answer = async () => {
    await call(client, 'crawl_site')
  }
  await reject(client, 'crawl_site', other, /déjà en cours/)
  assert.match(messages[0], /Ce site remplacera https:\/\/maison-orme\.test, qui ne sera plus autorisé/)
  assert.deepEqual(p.read(), { origin, maxPages: 40, scripts: true, external: true })
  assert.equal(site.calls[1].options.signal?.aborted, false)
  assert.equal((await call(client, 'crawl_status', { stop: true })).pages, 3)

  // Un agent d’un autre worktree obtient une réponse pendant ce temps. Son choix reste.
  answer = async () => {
    p.site(origin, 1000)
  }
  await reject(client, 'crawl_site', other, /a changé entre-temps/)
  assert.deepEqual(p.read(), { origin, maxPages: 1000, scripts: true, external: true })

  answer = async () => {}
  assert.equal((await call(client, 'crawl_site', other)).state, 'running')
  assert.equal(p.read()?.origin, 'https://autre.test')
})

test('L’arrêt garde les pages lues et une annulation du client arrête aussi la visite', async (t) => {
  const p = project(t)
  p.site(origin)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  await call(client, 'crawl_site')
  const stopped = await call(client, 'crawl_status', { stop: true })
  assert.equal(stopped.state, 'done')
  assert.equal(stopped.pages, 3)
  assert.equal(stopped.partial, true)
  assert.match(String(stopped.coverage), /arrêté/)

  // Même règle quand l’annulation arrive plus tard, pendant le suivi.
  await call(client, 'crawl_site')
  const slow = await memory(t, await p.start(site.run, 60_000))
  for (const [tool, agent] of [
    ['crawl_status', client],
    ['crawl_site', slow],
  ] as const) {
    const cancel = new AbortController()
    const pending = agent.callTool({ name: tool }, undefined, { signal: cancel.signal })
    const expected = tool === 'crawl_site' ? 3 : 2
    do await new Promise((done) => setImmediate(done))
    while (site.calls.length < expected)
    cancel.abort()
    await assert.rejects(pending)
    const { finish, signal } = site.calls[expected - 1].options
    assert.equal(finish?.aborted, true, tool)
    assert.equal(signal?.aborted, false)
    assert.equal((await call(agent, 'crawl_status')).pages, 3)
  }
})

test('Une visite sans page lue explique la cause sans remplacer l’audit ni citer l’erreur réseau', async (t) => {
  const p = project(t)
  p.site(origin)
  let error = 'robots'
  const client = await memory(
    t,
    await p.start(async () => {
      if (error === 'throw') throw new Error('connect 10.0.0.1 secret')
      const data = await demo()
      return { ...data, pages: [{ ...data.pages[0], status: null, error }] }
    }, 5000),
  )
  for (const [code, message] of [
    ['robots', /robots\.txt interdit/],
    ['robots-unavailable', /Le site ne répond pas, ou son robots\.txt est illisible/],
    ['tls', /certificat/],
    ['size', /dépasse 2 Mio/],
    ['fetch', /Impossible de lire la première page/],
    ['throw', /^(?!.*secret).*interrompu ou site inaccessible/],
  ] as const) {
    error = code
    await reject(client, 'crawl_site', {}, message)
  }
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
})

test('Le contrôle des fichiers se demande par crawl, s’annonce et se consulte par page ou par fichier', async (t) => {
  const p = project(t)
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/technical.json', import.meta.url), 'utf8'),
  )
  const { robots, pages, files } = fixture.resources
  const { promise, resolve } = Promise.withResolvers<void>()
  const server = await p.start((url, options) =>
    crawlWithTransport(
      url,
      async (href) => {
        const { pathname } = new URL(href)
        const key = pathname.slice(1)
        if (key === 'deux') await promise
        if (key === 'robots.txt') return { status: 200, body: robots }
        return key in pages ? { status: 200, body: pages[key] } : (files[key] ?? { status: 404 })
      },
      { ...options, resources: options.resources },
    ),
  )
  const messages: string[] = []
  const client = await memory(t, server, (message) => {
    messages.push(message)
    return 'accept'
  })
  const running = await call(client, 'crawl_site', { url: 'https://exemple.test/', resources: true })
  assert.match(messages[0], /100 URL au plus par crawl, plus 500 images, CSS et JavaScript/)
  assert.deepEqual([running.state, running.pages, running.resources], ['running', 1, 6])
  resolve()
  let summary = running
  while (summary.state === 'running') summary = await call(client, 'crawl_status')
  assert.deepEqual(summary.resources, {
    checked: 23,
    withProblems: 20,
    pagesWithUnchecked: 0,
    pagesWithExternal: 1,
  })
  const list = await call(client, 'site_insights', { section: 'resources', limit: 1 })
  assert.equal(list.total, 23)
  const [worst] = list.rows as { url: string; problems: string[]; pages: number; examples: string[] }[]
  assert.deepEqual(
    [worst.url, worst.problems, worst.pages, worst.examples],
    [
      'https://exemple.test/js/vieux.js',
      ['resource_blocked', 'asset_uncompressed', 'asset_uncached'],
      1,
      ['p2'],
    ],
  )
  const detail = await call(client, 'get_page', { page: '/deux' })
  const { problems, ...counts } = detail.resources as { problems: { url: string }[] }
  assert.deepEqual(counts, { checked: 16, unchecked: 0, external: 0, withProblems: 13 })
  // Dix au plus par fiche. site_insights les pagine tous.
  assert.equal(problems.length, 10)
  const broken = await call(client, 'audit_findings', { code: 'image_broken' })
  assert.deepEqual(
    (broken.rows as { target: { url: string }; evidence: string }[]).map((r) => [
      new URL(r.target.url).pathname,
      r.evidence,
    ]),
    [
      ['/img/un.png', 'Image · HTTP 404'],
      ['/boucle.png', 'Image · redirections en boucle'],
      ['/sans-adresse.png', 'Image · HTTP 301 sans destination exploitable'],
      ['/panne.png', 'Image · HTTP 500'],
      ['/muet.png', 'Image · HTTP 404'],
    ],
  )
  // Sans l’option, l’audit reste possible et ces contrôles restent inconnus.
  await call(client, 'crawl_site')
  while ((summary = await call(client, 'crawl_status')).state === 'running');
  assert.equal(summary.resources, null)
  await reject(client, 'site_insights', { section: 'resources' }, /non contrôlés/)
  const { counts: changes } = await call(client, 'audit_changes', { code: 'image_broken' })
  assert.deepEqual(changes, { new: 0, persistent: 0, resolved: 0, unknown: 2 })
})

test('Une visite finie entre dans l’historique de Sillage Native sous le nom de l’agent', async (t) => {
  const p = project(t)
  const path = join(p.home, 'Library/Application Support/org.sillage.native/sillage.sqlite')
  p.site(origin)
  const dates = ['2026-12-27T10:00:00.000Z', '2026-12-27T11:00:00.000Z', '2026-12-27T12:00:00.000Z']
  let visits = 0
  const run: Run = async (_, { finish }) => {
    const data = { ...(await demo()), created: dates[visits++] }
    if (visits < 3) return data
    // La troisième visite s’arrête d’elle-même au bout du temps permis.
    assert.equal(finish?.aborted, false)
    return { ...data, truncated: true, reasons: ['stopped'] }
  }
  const client = await memory(t, await p.start(run, 5000))
  const first = await call(client, 'crawl_site')
  // L’application n’a jamais servi. Son historique arrive avec cette visite, fermé aux autres comptes.
  assert.deepEqual(
    [first.audit, first.agent, first.savedAudits, first.notice, first.before],
    ['native-1', 'sillage-test', 1, undefined, null],
  )
  assert.deepEqual(
    [path, dirname(path)].map((place) => statSync(place).mode & 0o777),
    [0o600, 0o700],
  )
  // Une autre session la retrouve, puis s’y compare.
  const next = await memory(t, await p.start(run, 5000))
  assert.equal((await call(next, 'audit_summary')).audit, 'native-1')
  const second = await call(next, 'crawl_site')
  assert.deepEqual([second.audit, second.before], ['native-2', dates[0]])
  const third = await call(next, 'crawl_site')
  assert.deepEqual([third.audit, third.before, third.partial], ['native-3', dates[1], true])
  const { rows } = await call(next, 'list_audits')
  assert.deepEqual(
    (rows as { id: string; agent: string; app: string }[]).map((row) => [row.id, row.agent, row.app]),
    [3, 2, 1].map((id) => ['native-' + id, 'sillage-test', 'native']),
  )
  // Rouvrir la précédente garde la référence qu’elle avait.
  assert.equal((await call(next, 'open_audit', { id: 'native-2' })).before, dates[0])

  // Une source fixée au lancement n’écrit rien.
  const bytes = readFileSync(path)
  const { createMcpServer } = await import('../src/mcp.ts')
  const fixed = await createMcpServer(['--allow-origin', origin], () => demo(), 5000)
  const alone = await call(await memory(t, fixed), 'crawl_site')
  assert.deepEqual([alone.source, alone.audit, alone.agent], ['crawl', undefined, 'sillage-test'])
  assert.deepEqual(readFileSync(path), bytes)
})

test('Une visite arrêtée en route ou en échec n’entre pas dans l’historique', async (t) => {
  const p = project(t)
  p.site(origin)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  await call(client, 'crawl_site')
  const stopped = await call(client, 'crawl_status', { stop: true })
  assert.deepEqual([stopped.pages, stopped.audit, stopped.savedAudits], [3, undefined, 0])
  assert.match(String(stopped.notice), /arrêtée en route.*pas dans l’historique/)
  // Arrêtée trop tard, elle est complète.
  await call(client, 'crawl_site')
  site.finish()
  await new Promise((done) => setImmediate(done))
  const late = await call(client, 'crawl_status', { stop: true })
  assert.deepEqual([late.pages, late.audit, late.notice], [24, 'native-1', undefined])
  const failing = await memory(
    t,
    await p.start(async () => {
      throw new Error('ENOTFOUND')
    }, 5000),
  )
  await reject(failing, 'crawl_site', {}, /interrompu ou site inaccessible/)
  assert.equal((await call(failing, 'audit_summary')).savedAudits, 1)
  assert.ok(!existsSync(join(p.home, 'Library/Application Support/Sillage')))
})

test('La visite d’un site en panne reste hors de l’historique et sert de référence à défaut d’une autre', async (t) => {
  const data = await demo()
  const at = (day: number) => `2026-12-1${day}T10:00:00.000Z`
  const errors = data.pages.map((page) => ({ ...page, status: 502, links: [] }))
  // Un sitemap encore servi pendant la panne donne autant d’erreurs que de pages.
  for (const [pages, known] of [
    [1, true],
    [1, false],
    [24, true],
    [24, false],
  ] as const) {
    const p = project(t)
    p.site(origin, 40)
    if (known) p.save('org.sillage.native', { ...data, created: at(1) })
    const visits = [
      { ...data, created: at(2), pages: errors.slice(0, pages) },
      { ...data, created: at(3) },
    ]
    const client = await memory(t, await p.start(async () => visits.shift()!, 5000))
    const failed = await call(client, 'crawl_site')
    assert.deepEqual(
      [failed.pages, failed.audit, failed.savedAudits],
      [pages, undefined, Number(known)],
    )
    assert.match(String(failed.notice), /Aucune page n’a répondu HTTP 200.*pas dans l’historique/)
    // Le site revenu se compare au dernier audit complet, sinon à la panne.
    const back = await call(client, 'crawl_site')
    assert.deepEqual([back.pages, back.before, back.notice], [24, at(known ? 1 : 2), undefined])
  }
})

test('Un accord retiré avant la fin d’une visite empêche son enregistrement', async (t) => {
  const p = project(t)
  p.site(origin)
  // Le sitemap se lit après la dernière page, sans que la session en soit avertie.
  const run: Run = async () => {
    p.reset()
    return demo()
  }
  const client = await memory(t, await p.start(run, 5000))
  await reject(client, 'crawl_site', {}, /a changé entre-temps/)
  p.site(origin)
  const summary = await call(client, 'audit_summary')
  assert.deepEqual([summary.source, summary.savedAudits], ['demo', 0])
})

test('L’audit fait par un agent sur un serveur se lit avec l’accord de ce serveur', async (t) => {
  const p = project(t)
  const data = await demo()
  const server = { origin: 'https://preprod.test', network: 'public' } as const
  const at = (day: number) => `2026-12-1${day}T10:00:00.000Z`
  p.save(
    'org.sillage.native',
    { ...data, created: at(1), server },
    { ...data, created: at(2), server, agent: 'Codex' },
    { ...data, created: at(3), server },
  )
  p.site(origin)
  const client = await memory(t, await p.start())
  const listed = async () =>
    ((await call(client, 'list_audits')).rows as { id: string }[]).map((row) => row.id)
  // L’accord du site suffit pour les visites de la personne. La référence vient de celles-là.
  assert.deepEqual(await listed(), ['native-3', 'native-1'])
  assert.equal((await call(client, 'open_audit', { id: 'native-3' })).before, at(1))
  await reject(client, 'open_audit', { id: 'native-2' }, /introuvable/)
  await reject(client, 'open_audit', { id: 'native-3', before: 'native-2' }, /introuvable/)
  p.serve(server)
  assert.deepEqual(await listed(), ['native-3', 'native-2', 'native-1'])
  // Sans cet accord, il se ferme même si le site est de nouveau autorisé.
  const withdraw = () => {
    p.reset()
    p.site(origin)
  }
  assert.equal((await call(client, 'open_audit', { id: 'native-2' })).before, at(1))
  withdraw()
  assert.equal((await call(client, 'audit_summary')).audit, 'native-3')
  // Il ne sert plus de référence non plus.
  p.serve(server)
  assert.equal((await call(client, 'open_audit', { id: 'native-3' })).before, at(2))
  withdraw()
  await reject(client, 'compare_runs', {}, /Aucune référence/)
  assert.equal((await call(client, 'audit_summary')).audit, 'native-3')
})

test('La vérification d’un agent ne passe ni pour l’état du site, ni pour sa référence', async (t) => {
  const p = project(t)
  p.site(origin, 40)
  const data = await demo()
  const server = { origin: 'http://localhost:3000', network: 'local' } as const
  const at = (day: number) => `2026-12-1${day}T10:00:00.000Z`
  const short = { pages: data.pages.slice(0, 3), truncated: true }
  p.save(
    'org.sillage.native',
    { ...data, created: at(1) },
    { ...data, ...short, created: at(2), agent: 'Codex' },
    { ...data, created: at(3), agent: 'Codex', server },
  )
  const client = await memory(t, await p.start(async () => ({ ...data, created: at(9) }), 5000))
  assert.equal((await call(client, 'audit_summary')).audit, 'native-1')
  assert.equal((await call(client, 'crawl_site')).before, at(1))
  // La visite complète d’un agent vaut celle de la personne.
  const next = await memory(t, await p.start())
  assert.equal((await call(next, 'audit_summary')).audit, 'native-4')
  // Une vérification s’ouvre quand rien d’autre n’existe.
  const q = project(t)
  q.site(origin, 40)
  q.save('org.sillage.native', { ...data, ...short, created: at(2), agent: 'Codex' })
  const alone = await call(await memory(t, await q.start()), 'audit_summary')
  assert.deepEqual([alone.audit, alone.agent, alone.partial], ['native-1', 'Codex', true])
})

test('Seuls les audits enregistrés du site autorisé sont listés, ouverts et comparés', async (t) => {
  const p = project(t)
  const after = await demo()
  const before = await demoBefore()
  const other = structuredClone(after)
  other.seed = 'https://maison-orme.test.autre.test/'
  for (const page of other.pages) {
    page.url = page.url.replace(demoSeed, other.seed)
    page.links = page.links.map((url) => url.replace(demoSeed, other.seed))
    page.redirect = page.redirect.replace(demoSeed, other.seed)
    page.canonical = page.canonical.replace(demoSeed, other.seed)
  }
  delete other.sitemap
  const native = p.save('org.sillage.native', before, other, after)
  const classic = p.save('Sillage', before, { ...before, created: '2026-12-01T10:00:00.000Z' })
  const bytes = [native, classic].map(({ path }) => readFileSync(path))
  const client = await memory(t, await p.start())
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
  await reject(client, 'list_audits', {}, /Aucun site autorisé/)
  await reject(client, 'open_audit', { id: 'native-1' }, /Aucun site autorisé/)

  p.site(origin)
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.source, 'history')
  assert.equal(summary.audit, 'native-3')
  assert.equal(summary.created, after.created)
  assert.equal(summary.before, before.created)
  assert.equal(summary.savedAudits, 3)
  const list = await call(client, 'list_audits')
  assert.equal(list.active, 'native-3')
  assert.deepEqual(
    (list.rows as { id: string }[]).map((row) => row.id),
    ['native-3', 'native-1', 'classic-2'],
  )
  assert.doesNotMatch(JSON.stringify(list), /autre\.test/)
  assert.equal((await call(client, 'audit_changes', { code: 'http_4xx', change: 'new' })).total, 1)
  for (const id of ['native-2', 'native-99', 'classic-3', 'autre-1', '../1', '1'])
    await reject(client, 'open_audit', { id }, /introuvable/)
  assert.equal((await call(client, 'audit_summary')).audit, 'native-3')
  const oldest = await call(client, 'open_audit', { id: 'classic-2' })
  assert.equal(oldest.beforeAvailable, false)
  await reject(client, 'audit_changes', {}, /Aucune référence/)
  const pair = await call(client, 'open_audit', { id: 'native-3', before: 'classic-2' })
  assert.equal(pair.before, '2026-12-01T10:00:00.000Z')
  assert.deepEqual(
    [native, classic].map(({ path }) => readFileSync(path)),
    bytes,
  )

  // Le nouveau crawl se compare à l’audit ouvert. Le retrait du site ferme les deux.
  assert.equal((await call(client, 'crawl_site')).before, after.created)
  p.reset()
  const revoked = await call(client, 'audit_summary')
  assert.equal(revoked.source, 'demo')
  assert.equal(revoked.savedAudits, null)
  await reject(client, 'crawl_status', {}, /Aucun crawl/)
})

test('La santé de chaque audit se lit dans la liste, avec ceux qui se comparent à l’audit ouvert', async (t) => {
  const p = project(t)
  const [before, after] = [await demoBefore(), await demo()]
  const at = (day: number) => `2026-12-${20 + day}T10:00:00.000Z`
  // Sans contrôle des fichiers, l’image introuvable ne compte plus. La santé monte sans correction.
  const light = after.pages.map(({ resources: _, ...page }) => page)
  const { path } = p.save(
    'org.sillage.native',
    before,
    { ...after, created: at(1), mobile: true },
    { ...after, created: at(2), pages: light },
    { ...after, created: at(3), pages: after.pages.slice(0, 5), truncated: true },
    { ...after, created: at(4) },
    { ...after, created: at(5) },
  )
  const db = new DatabaseSync(path)
  db.exec("UPDATE audits SET snapshot = '{}' WHERE id = 5")
  db.close()
  p.site(origin)
  const client = await memory(t, await p.start())
  const list = await call(client, 'list_audits', { health: true })
  assert.equal(list.active, 'native-6')
  const rows = list.rows as { id: string; health: number | null; comparable: boolean }[]
  assert.deepEqual(
    rows.map(({ id, comparable }) => [id, comparable]),
    [
      ['native-6', true],
      // Illisible, puis arrêté trop tôt, moins contrôlé, et lu en version mobile.
      ['native-5', false],
      ['native-4', false],
      ['native-3', false],
      ['native-2', false],
      ['native-1', true],
    ],
  )
  const health = Object.fromEntries(rows.map((row) => [row.id, row.health]))
  assert.equal(health['native-6'], (await call(client, 'audit_overview')).health)
  assert.equal(health['native-5'], null)
  assert.ok(health['native-3']! > health['native-6']!)
  await call(client, 'open_audit', { id: 'native-1' })
  assert.equal(health['native-1'], (await call(client, 'audit_overview')).health)
  // Sans la demander, la liste reste légère.
  const plain = (await call(client, 'list_audits')).rows as object[]
  assert.ok(plain.every((row) => !('health' in row) && !('comparable' in row)))
})

test('Le tri de la personne s’applique aux audits d’un agent et suit ses changements', async (t) => {
  const p = project(t)
  const [before, after] = [await demoBefore(), await demo()]
  const native = p.save('org.sillage.native', before, after)
  const classic = p.save('Sillage', { ...before, created: '2026-12-01T10:00:00.000Z' })
  const sort = ({ path }: { path: string }, triage: Triage, seed = demoSeed) =>
    writeTriage(triagePath(path), seed, triage)
  const rule = { title: 'Titre maison', severity: 'error', field: 'title', test: 'lacks' } as const
  const own = withRule(untouched, { ...rule, code: 'own_1', value: 'Maison Orme' })
  // Dans Sillage classique, tous les liens cassés sont ignorés. Native ne connaît pas encore ce site.
  sort(classic, ignore(own, { code: 'broken_link' }))
  sort(native, ignore(untouched, { code: 'http_4xx' }), 'https://autre.test/')

  const client = await memory(t, await p.start())
  // La démonstration appartient à tout le monde. Aucun tri ne s’y applique.
  assert.equal((await call(client, 'audit_overview')).ignored, undefined)
  p.site(origin)
  const links = () => call(client, 'audit_findings', { code: 'broken_link' })
  const list = await call(client, 'audit_overview', { limit: 50 })
  assert.equal(list.source, 'history')
  assert.deepEqual(list.ignored, { rules: 1, findings: 4 })
  assert.equal((await links()).total, 0)
  assert.ok((await call(client, 'audit_findings', { code: 'own_1' })).total)
  const { health } = list
  const rows = (await call(client, 'list_audits', { health: true })).rows as { health: number }[]
  assert.equal(rows[0].health, health)

  // La personne trie dans Native, dont l’audit vient. Ce tri remplace celui de la classique.
  const [url, target] = [demoSeed + 'collection', demoSeed + 'lampe-iris']
  sort(native, mark(untouched, { code: 'broken_link', url, target }))
  const found = await links()
  assert.equal(found.total, 4)
  assert.equal(found.ignored, undefined)
  assert.equal((found.rows as { done?: string }[]).filter(({ done }) => done).length, 1)
  assert.deepEqual((await call(client, 'audit_overview')).corrections, { pending: 1 })
  await reject(client, 'audit_findings', { code: 'own_1' }, /Code inconnu/)
  // Un audit de la classique garde le sien. Une visite de l’agent entre dans Native.
  await call(client, 'open_audit', { id: 'classic-1' })
  assert.equal((await links()).total, 0)
  assert.equal((await call(client, 'crawl_site')).source, 'crawl')
  assert.equal((await links()).total, 4)

  // Abîmé, le tri est signalé. Il ne passe ni pour vide, ni pour celui de l’autre application.
  writeFileSync(triagePath(native.path), '{')
  assert.equal((await links()).total, 4)
  assert.match(
    String((await call(client, 'audit_summary')).notice),
    /tri\.json.*illisible.*sans ce tri/,
  )
  rmSync(triagePath(native.path))
  assert.equal((await links()).total, 0)
  assert.equal((await call(client, 'audit_summary')).notice, undefined)
  // Le tri du site part avec son accord.
  p.reset()
  assert.equal((await call(client, 'audit_overview')).ignored, undefined)
})

test('Les liens à ajouter suivent le tri de la personne et disent ce que l’audit ne sait pas', async (t) => {
  const p = project(t)
  const current = await demo()
  const pages = current.pages.map(({ prose: _, ...page }) => page)
  const old = { ...current, pages, created: '2026-12-01T10:00:00.000Z' }
  const { path } = p.save('org.sillage.native', old, current)
  p.site(origin)
  const client = await memory(t, await p.start())
  const ideas = (args = {}) => call(client, 'link_ideas', args)
  const count = ({ total, ignored }: Record<string, unknown>) => [total, ignored]
  assert.deepEqual(count(await ideas()), [2, undefined])
  const target = demoSeed + 'banc-aube'
  const sort = (triage: Triage) => writeTriage(triagePath(path), demoSeed, triage)
  sort(ignore(untouched, { code: ideaCode, url: demoSeed + 'entretien', target }))
  assert.deepEqual(count(await ideas({ page: '/banc-aube' })), [2, 1])
  sort(ignore(untouched, { code: ideaCode, target }))
  assert.deepEqual(count(await ideas()), [1, 3])
  assert.deepEqual(count(await ideas({ page: '/banc-aube' })), [0, 3])
  // Un audit d’avant ne garde pas les mots. Il ne dit pas qu’il n’y a rien à relier.
  await call(client, 'open_audit', { id: 'native-1' })
  const { total, notes } = await ideas()
  assert.equal(total, 0)
  assert.match(String(notes), /ne garde pas les mots des pages/)
})

test('Les audits d’un serveur sont signalés et prennent le site en ligne pour référence', async (t) => {
  const p = project(t)
  const online = await demoBefore()
  const later = '2026-12-24T10:00:00.000Z'
  const latest = '2026-12-25T10:00:00.000Z'
  const server = { origin: 'http://localhost:3000', network: 'local' } as const
  const preview = { origin: 'http://localhost:4000', network: 'local' } as const
  p.save('org.sillage.native', online)
  p.save(
    'Sillage',
    { ...(await demo()), server },
    { ...(await demo()), created: later, server: preview },
    { ...(await demo()), created: latest, server },
  )
  p.site(origin)
  const client = await memory(t, await p.start())
  const summary = await call(client, 'audit_summary')
  // Chaque application a son historique. Celui-ci ne contient que des serveurs.
  assert.deepEqual(
    [summary.audit, summary.server, summary.before, summary.beforeServer],
    ['classic-3', server.origin, (await demo()).created, server.origin],
  )
  const list = await call(client, 'list_audits')
  assert.deepEqual(
    (list.rows as { id: string; server?: string }[]).map((row) => [row.id, row.server]),
    [
      ['classic-3', server.origin],
      ['classic-2', preview.origin],
      ['classic-1', server.origin],
      ['native-1', undefined],
    ],
  )
  assert.equal((await call(client, 'open_audit', { id: 'classic-2' })).before, null)
  // Un nouveau crawl du site en ligne ignore les serveurs, dans les deux historiques.
  const crawled = await call(client, 'crawl_site')
  assert.deepEqual([crawled.server, crawled.before], [undefined, online.created])
})

test('Retirer le site abandonne le crawl en cours et son résultat', async (t) => {
  const p = project(t)
  p.site(origin)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  await call(client, 'crawl_site')
  p.site('https://autre.test')
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.allowedOrigin, 'https://autre.test')
  assert.equal(summary.source, 'demo')
  assert.equal(site.calls[0].options.signal?.aborted, true)
  site.finish()
  await new Promise((done) => setImmediate(done))
  assert.equal((await call(client, 'audit_summary')).source, 'demo')
})

test('Un retrait arrête la visite sans attendre un outil, et la démo ne passe pas pour son résultat', async (t) => {
  const p = project(t)
  p.site(origin)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  await call(client, 'crawl_site')
  const { onPage, signal } = site.calls[0].options
  const { pages } = await demo()
  onPage?.(pages[1])
  assert.equal(signal?.aborted, false)
  p.reset()
  // L’agent ne pose plus de question. La page suivante suffit.
  onPage?.(pages[2])
  assert.equal(signal?.aborted, true)
  await reject(client, 'crawl_status', {}, /Aucun crawl/)

  p.site(origin)
  const slow = await memory(t, await p.start(site.run, 60_000))
  const pending = slow.callTool({ name: 'crawl_site' })
  while (site.calls.length < 2) await new Promise((done) => setImmediate(done))
  p.reset()
  site.finish()
  const response = await pending
  assert.equal(response.isError, true)
  assert.match(JSON.stringify(response.content), /a changé entre-temps/)
})

test('Fermer la connexion abandonne le crawl. Un historique illisible n’empêche pas d’explorer.', async (t) => {
  const p = project(t)
  const { path } = p.save('org.sillage.native', await demo())
  writeFileSync(path, 'pas une base')
  p.site(origin)
  const site = controlled()
  const client = await memory(t, await p.start(site.run))
  const summary = await call(client, 'audit_summary')
  assert.equal(summary.source, 'demo')
  assert.match(String(summary.notice), /Historique/)
  assert.equal(summary.savedAudits, null)
  await reject(client, 'list_audits', {}, /Historique/)
  await call(client, 'crawl_site')
  await client.close()
  assert.equal(site.calls[0].options.signal?.aborted, true)
  // L’avertissement reste tant que l’historique est illisible, puis la visite suivante y entre.
  site.finish()
  const next = await memory(t, await p.start(site.run, 5000))
  const { notice, audit, pages } = await call(next, 'crawl_site')
  assert.match(String(notice), /n’a pas pu s’ajouter .* Il reste ouvert/)
  assert.deepEqual([audit, pages], [undefined, 24])
  assert.equal(readFileSync(path, 'utf8'), 'pas une base')
  rmSync(path)
  const { savedAudits, source } = await call(next, 'audit_summary')
  assert.deepEqual([savedAudits, source], [0, 'crawl'])
  const saved = await call(next, 'crawl_site')
  assert.deepEqual([saved.notice, saved.audit, saved.savedAudits], [undefined, 'native-1', 1])
})

test('Un seul historique illisible est signalé sans cacher les audits de l’autre', async (t) => {
  const p = project(t)
  const { path } = p.save('org.sillage.native', await demo())
  p.save('Sillage', await demoBefore())
  writeFileSync(path, 'pas une base')
  p.site(origin)
  const client = await memory(t, await p.start())
  const summary = await call(client, 'audit_summary')
  assert.deepEqual([summary.audit, summary.savedAudits], ['classic-1', 1])
  assert.match(String(summary.notice), /Sillage Native occupé ou illisible/)
  const list = await call(client, 'list_audits')
  assert.equal(list.total, 1)
  assert.match(String(list.notice), /Sillage Native occupé ou illisible/)
  // L’audit ouvert au départ n’est peut-être pas le dernier. Le dire jusqu’au choix suivant.
  rmSync(path)
  assert.equal((await call(client, 'list_audits')).notice, undefined)
  assert.match(String((await call(client, 'audit_summary')).notice), /Sillage Native/)
  assert.equal((await call(client, 'open_audit', { id: 'classic-1' })).notice, undefined)
})

test('Raccourcis et consignes · demande explicite avant tout crawl', async (t) => {
  const client = await memory(t, await project(t).start())
  assert.match(client.getInstructions() ?? '', /^Audit SEO technique/)
  assert.ok(client.getInstructions()!.length < 2000)
  const { prompts } = await client.listPrompts()
  assert.deepEqual(
    prompts.map((prompt) => prompt.name),
    ['audit', 'verifier'],
  )
  const { messages } = await client.getPrompt({ name: 'audit', arguments: { url: demoSeed } })
  assert.match(JSON.stringify(messages), /maison-orme\.test.*demande-moi l’accord/)
})

test('En ligne de commande, --crawl attend la fin de la visite avant de répondre', async (t) => {
  const p = project(t)
  p.site(origin)
  const asked: CrawlOptions[] = []
  let status = 200
  const run: Run = async (_, options) => {
    asked.push(options)
    await new Promise((done) => setTimeout(done, 60))
    const data = await demo()
    return status === 200 ? data : { ...data, pages: [{ ...data.pages[0], status, links: [] }] }
  }
  const lines = t.mock.method(console, 'error', () => {})
  const cli = async (...args: string[]) => localCall(await p.start(run), args)
  const findings = await cli('call', 'audit_findings', '{"code":"http_4xx"}', '--crawl')
  assert.equal((findings as { source: string }).source, 'crawl')
  assert.doesNotMatch(String(lines.mock.calls[0].arguments), /fichiers/)
  await cli('call', 'audit_overview', '--crawl', '--resources')
  assert.match(String(lines.mock.calls.at(-1)!.arguments), /0 fichiers ou liens contrôlés/)
  const crawled = await cli('call', 'crawl_site')
  assert.equal((crawled as { state: string }).state, 'done')
  assert.deepEqual(
    asked.map((options) => !!options.resources),
    [false, true, false],
  )
  await assert.rejects(cli('call', 'crawl_site', '--crawl'), /outil de consultation/)
  await assert.rejects(
    cli('call', 'audit_overview', '--resources'),
    /--crawl \[--server \S+\] \[--urls \S+\] .*\[--resources\] \[--external\]/,
  )
  assert.equal(asked.length, 3)
  const pages = ['--urls', '/guide', '--urls', '/contact', '--only', '/', '--exclude', '/prive/']
  await cli(
    'call',
    'audit_findings',
    '--crawl',
    ...pages,
    '--ignore',
    'utm_*',
    '--mobile',
    '--external',
  )
  const { scope, mobile, external } = asked[3]
  assert.deepEqual(scope, {
    list: ['/guide', '/contact'],
    only: ['/'],
    exclude: ['/prive/'],
    ignore: ['utm_*'],
  })
  assert.deepEqual([mobile, external], [true, true])
  assert.match(String(lines.mock.calls.at(-1)!.arguments), /0 fichiers ou liens contrôlés/)
  assert.doesNotMatch(JSON.stringify(lines.mock.calls.map((line) => line.arguments)), /historique/)
  // Absente de l’historique, une visite ne se retrouve plus après la commande.
  status = 502
  await cli('call', 'audit_overview', '--crawl')
  assert.match(String(lines.mock.calls.at(-1)!.arguments), /HTTP 200.*pas dans l’historique/)
})
