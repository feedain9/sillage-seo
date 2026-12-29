// Rendu JavaScript demandé par un agent. WebKit est remplacé ici. tests/webkit.test.ts essaie son
// dialogue, tooling/native-render-smoke.mjs le vrai programme.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { demo, demoSeed } from '../src/demo.ts'
import { localCall } from '../src/mcp-call.ts'
import { createMcpServer } from '../src/mcp.ts'
import type { Server } from '../src/types.ts'
import { RenderError, type withWebKit } from '../src/webkit.ts'
import { call, memory, names, project, reject, type Run } from './mcp-client.ts'

const origin = demoSeed.slice(0, -1)
const at = (day: number) => `2026-12-1${day}T10:00:00.000Z`

/** Projet dont les visites notent si elles ont reçu le rendu. */
function fixture(t: TestContext) {
  const p = project(t)
  const visits: boolean[] = []
  const run: Run = async (seed, { server, render }) => {
    visits.push(!!render)
    const data = await demo()
    return { ...data, created: at(visits.length + 3), server, javascript: !!render }
  }
  const engine: typeof withWebKit = async (_, visit) => visit(async (_, html) => html)
  const start = (system = {}) => p.start(run, 5000, { withWebKit: engine, ...system })
  const choices = join(p.home, '.config/sillage/projects')
  /** Accord tel que les versions précédentes l’écrivaient. */
  function older() {
    const path = join(choices, readdirSync(choices)[0])
    const before = ({ scripts, external, ...accord }: Record<string, unknown>) => accord
    const { servers, ...site } = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...before(site), servers: servers?.map(before) }))
  }
  return { ...p, visits, start, older }
}

test('Un ancien accord n’annonçait pas les scripts. Il est redemandé une fois, sans se réduire', async (t) => {
  const p = fixture(t)
  p.site(origin, 400)
  p.older()
  assert.deepEqual(p.read(), { origin, maxPages: 400 })
  const messages: string[] = []
  const answers = ['decline', 'accept'] as const
  const client = await memory(t, await p.start(), (message) => answers[messages.push(message) - 1])
  // Sans les scripts, il suffit toujours.
  await call(client, 'crawl_site', { limit: 20 })
  assert.deepEqual([messages.length, p.visits], [0, [false]])
  const args = { limit: 20, javascript: true }
  await reject(client, 'crawl_site', args, /refusée/)
  assert.deepEqual([p.read()?.scripts, p.visits.length], [undefined, 1])
  await call(client, 'crawl_site', args)
  assert.match(messages[1], /^L’accord actuel ne couvre pas l’exécution des scripts\. Autoriser/)
  assert.match(messages[1], /400 URL au plus par crawl, .* et 12 fichiers par page si ses scripts/)
  assert.deepEqual(p.read(), { origin, maxPages: 400, scripts: true, external: true })
  await call(client, 'crawl_site', args)
  assert.deepEqual([messages.length, p.visits], [2, [false, true, true]])
})

test('Les serveurs ont la même règle, avec leur propre nombre de fichiers', async (t) => {
  const local = 'http://localhost:3000'
  const network = 'http://10.0.0.5:8080'
  for (const [server, place, maxPages] of [
    [local, 'les serveurs web de ce Mac', undefined],
    [network, network, 300],
  ] as const) {
    const p = fixture(t)
    p.site(origin)
    p.serve({ origin: server, network: maxPages ? 'private' : 'local' }, maxPages)
    p.older()
    const messages: string[] = []
    const open = async () => ({ seed: demoSeed, server: undefined })
    const client = await memory(t, await p.start({ open, locate: names() }), (message) => {
      messages.push(message)
      return 'accept'
    })
    await call(client, 'crawl_site', { server, limit: 20 })
    assert.equal(messages.length, 0)
    for (const _ of [1, 2]) await call(client, 'crawl_site', { server, limit: 20, javascript: true })
    assert.equal(messages.length, 1)
    assert.match(messages[0], /^L’accord actuel ne couvre pas l’exécution des scripts\. Autoriser/)
    assert.ok(messages[0].includes(place), messages[0])
    assert.match(messages[0], /et 2000 fichiers par page si ses scripts sont exécutés/)
    const [accord] = p.access().servers
    assert.deepEqual(
      [accord.scripts, 'maxPages' in accord && accord.maxPages],
      [true, maxPages ?? false],
    )
    assert.deepEqual(p.visits, [false, true, true])
  }
})

test('Sans formulaire, l’agent transmet la commande qui couvre aussi les scripts', async (t) => {
  const p = fixture(t)
  p.site(origin, 400)
  p.serve({ origin: 'http://localhost:3000', network: 'local' })
  p.older()
  const client = await memory(t, await p.start())
  const args = { limit: 20, javascript: true }
  for (const [input, message] of [
    [args, /l’exécution des scripts pour https:\/\/maison-orme\.test\..* site \S+ --max-pages 400/],
    [
      { ...args, server: 'http://localhost:3000' },
      /l’exécution des scripts avec les serveurs de ce Mac\..* server localhost/,
    ],
  ] as const)
    await reject(client, 'crawl_site', input, message)
  assert.deepEqual(p.visits, [])
})

test('Sans précision, une visite garde le mode de l’audit ouvert et se compare à lui', async (t) => {
  const p = fixture(t)
  const data = await demo()
  p.save(
    'org.sillage.native',
    { ...data, created: at(1) },
    { ...data, created: at(2), javascript: true },
  )
  p.site(origin)
  p.serve({ origin: 'http://localhost:3000', network: 'local' })
  const open = async () => ({ seed: 'http://localhost:3000/', server: undefined })
  const client = await memory(t, await p.start({ open, locate: names() }))
  assert.equal((await call(client, 'audit_summary')).audit, 'native-2')
  assert.equal((await call(client, 'crawl_site')).before, at(2))
  // L’autre mode a sa propre référence, puis devient celui des visites suivantes.
  const html = await call(client, 'crawl_site', { javascript: false })
  assert.equal(html.before, at(1))
  assert.equal((await call(client, 'crawl_site')).before, html.created)
  assert.deepEqual(p.visits, [true, false, false])
  // Un serveur exploré seul ne se compare pas à ce site. Il ne suit pas son mode non plus.
  await call(client, 'crawl_site', { javascript: true })
  await call(client, 'crawl_site', { url: 'http://localhost:3000/' })
  assert.deepEqual(p.visits.slice(3), [true, false])
})

test('Des pages presque vides sans leurs scripts sont annoncées avec l’option qui les lit', async (t) => {
  const p = project(t)
  p.site(origin)
  const data = await demo()
  const [first, ...others] = data.pages
  const technical = { ...first.technical!, emptyApp: true }
  const pages = [{ ...first, wordCount: 3, technical }, ...others]
  const engine: typeof withWebKit = async (_, visit) => visit(async (_, html) => html)
  const asked: [string, string | undefined][] = []
  const run: Run = async (seed, { render, server }) => {
    asked.push([seed, server?.origin])
    return { ...data, seed, server, pages, javascript: !!render }
  }
  const server = 'http://localhost:3000'
  p.serve({ origin: server, network: 'local' })
  const open = async (server: Server, url: string) => ({ seed: url, server })
  const system = { withWebKit: engine, open, locate: names() }
  const client = await memory(t, await p.start(run, 5000, system))
  for (const [args, again] of [
    [{}, { url: demoSeed }],
    // Le même appel sans ces adresses porterait sur le site en ligne.
    [{ server }, { url: demoSeed, server }],
    [{ url: server + '/' }, { url: server + '/', server }],
  ] as const) {
    const { next } = await call(client, 'crawl_site', { ...args, javascript: false })
    const listed = Object.entries(again).map(([name, value]) => name + ' ' + value)
    assert.ok(
      String(next).startsWith(
        'Pages presque vides sans leurs scripts · 1 sur 24. Relance crawl_site avec ',
      ),
    )
    for (const name of ['javascript', ...listed]) assert.ok(String(next).includes(name), String(next))
    // Avec les scripts, une page vide l’est vraiment.
    const rendered = await call(client, 'crawl_site', { ...again, javascript: true })
    assert.match(String(rendered.next), /^audit_overview/)
    assert.deepEqual(asked.at(-1), asked.at(-2))
  }
})

test('Un rendu qui ne démarre pas s’explique, sans demande au site ni perte de l’audit ouvert', async (t) => {
  const p = fixture(t)
  p.save('org.sillage.native', { ...(await demo()), created: at(1), javascript: true })
  p.site(origin)
  const missing = async () => {
    throw new RenderError('Le rendu JavaScript ne démarre pas sur ce Mac.')
  }
  const client = await memory(t, await p.start({ withWebKit: missing }))
  const message = /Le rendu JavaScript ne démarre pas sur ce Mac\. La capture précédente reste active/
  await reject(client, 'crawl_site', {}, message)
  assert.equal((await call(client, 'audit_summary')).audit, 'native-1')
  assert.deepEqual(p.visits, [])
  await call(client, 'crawl_site', { javascript: false })
  assert.deepEqual(p.visits, [false])
})

test('Sans programme de rendu, l’agent sait quoi faire et la personne n’est pas dérangée', async (t) => {
  const p = fixture(t)
  p.save('org.sillage.native', { ...(await demo()), created: at(1), javascript: true })
  p.site(origin)
  p.older()
  const findRenderer = () => {
    throw new RenderError('Cette version de Sillage ne sait pas exécuter les scripts d’une page.')
  }
  const client = await memory(t, await p.start({ findRenderer }), () => assert.fail('Accord demandé.'))
  // L’audit ouvert a exécuté les scripts. Sans précision, cette visite suivrait son mode.
  for (const args of [{}, { javascript: true }])
    await reject(client, 'crawl_site', args, /ne sait pas exécuter .* passe javascript: false/)
  await call(client, 'crawl_site', { javascript: false })
  await call(client, 'crawl_site')
  assert.deepEqual(p.visits, [false, false])
})

test('En ligne de commande, --javascript lit les pages après leurs scripts', async (t) => {
  const p = fixture(t)
  p.site(origin)
  t.mock.method(console, 'error', () => {})
  await localCall(await p.start(), ['call', 'audit_overview', '--crawl', '--javascript'])
  assert.deepEqual(p.visits, [true])
  await assert.rejects(localCall(await p.start(), ['call', 'audit_overview', '--javascript']), /Usage/)
})

test('Un accès fixé au lancement ne propose pas le rendu', async (t) => {
  const visits: boolean[] = []
  const run: Run = async (_, { render }) => {
    visits.push(!!render)
    return demo()
  }
  const server = await createMcpServer(
    ['--allow-origin', origin],
    (url, options = {}) => run(url, options),
    5000,
  )
  const client = await memory(t, server)
  await reject(client, 'crawl_site', { javascript: true }, /javascript/)
  await call(client, 'crawl_site')
  assert.deepEqual(visits, [false])
})
