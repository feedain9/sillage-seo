import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import test from 'node:test'
import { crawlWithTransport, type CrawlOptions } from '../src/crawler.ts'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import { localCall } from '../src/mcp-call.ts'
import { listenHttp } from '../src/mcp-http.ts'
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
  assert.deepEqual(p.read(), { origin, maxPages: 100 })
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
  assert.deepEqual(p.read(), { origin, maxPages: 40 })
  assert.equal(site.calls[1].options.signal?.aborted, false)
  assert.equal((await call(client, 'crawl_status', { stop: true })).pages, 3)

  // Un agent d’un autre worktree obtient une réponse pendant ce temps. Son choix reste.
  answer = async () => {
    p.site(origin, 1000)
  }
  await reject(client, 'crawl_site', other, /a changé entre-temps/)
  assert.deepEqual(p.read(), { origin, maxPages: 1000 })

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
    ['robots-unavailable', /robots\.txt est inaccessible/],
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
  // L’avertissement reste tant que l’historique est illisible, puis disparaît avec la cause.
  site.finish()
  const next = await memory(t, await p.start(site.run, 5000))
  assert.match(String((await call(next, 'crawl_site')).notice), /Historique/)
  rmSync(path)
  const { notice, savedAudits, source } = await call(next, 'audit_summary')
  assert.deepEqual([notice, savedAudits, source], [undefined, 0, 'crawl'])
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
  const asked: (boolean | undefined)[] = []
  const run: Run = async (_, options) => {
    asked.push(options.resources)
    await new Promise((done) => setTimeout(done, 60))
    return demo()
  }
  const lines = t.mock.method(console, 'error', () => {})
  const cli = async (...args: string[]) => localCall(await p.start(run), args)
  const findings = await cli('call', 'audit_findings', '{"code":"http_4xx"}', '--crawl')
  assert.equal((findings as { source: string }).source, 'crawl')
  assert.doesNotMatch(String(lines.mock.calls[0].arguments), /fichiers/)
  await cli('call', 'audit_overview', '--crawl', '--resources')
  assert.match(String(lines.mock.calls.at(-1)!.arguments), /0 fichiers contrôlés/)
  const crawled = await cli('call', 'crawl_site')
  assert.equal((crawled as { state: string }).state, 'done')
  assert.deepEqual(asked, [false, true, false])
  await assert.rejects(cli('call', 'crawl_site', '--crawl'), /outil de consultation/)
  await assert.rejects(
    cli('call', 'audit_overview', '--resources'),
    /--crawl \[--server \S+\] \[--resources\]/,
  )
  assert.equal(asked.length, 3)
})
