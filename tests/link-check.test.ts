import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import { isCrawl } from '../src/snapshot.ts'
import { technicalAudit } from '../src/technical-audit.ts'

const start = 'https://exemple.test/'
type Reply = Awaited<ReturnType<Transport>>
const links = (...urls: string[]) => urls.map((url) => `<a href="${url}">Lien</a>`).join('')
const failure = (code: string) => Object.assign(new Error('panne'), { code })

/** Un site absent de routes n’existe pas. Une adresse absente d’un site connu répond 404. */
function web(routes: Record<string, Reply | string | Error>) {
  const calls: string[] = []
  const origins = new Set(Object.keys(routes).map((url) => new URL(url).origin))
  const transport: Transport = async (url, _signal, kind) => {
    calls.push(url)
    if (!origins.has(new URL(url).origin)) throw failure('ENOTFOUND')
    const reply = routes[url] ?? { status: 404 }
    if (reply instanceof Error) throw reply
    if (kind === 'link' && typeof reply !== 'string') return { ...reply, body: '' }
    return typeof reply === 'string' ? { status: 200, body: reply } : reply
  }
  const visit = (options: CrawlOptions = {}) =>
    crawlWithTransport(start, transport, { external: true, ...options })
  return { calls, visit, elsewhere: () => calls.filter((url) => !url.startsWith(start)) }
}
const findings = (crawl: Awaited<ReturnType<typeof crawlWithTransport>>) =>
  technicalAudit(crawl).findings.filter((finding) => finding.code === 'broken_external')
const coverage = (crawl: Awaited<ReturnType<typeof crawlWithTransport>>) => {
  const { checked, affected, unknown } = technicalAudit(crawl).stats.find(
    ({ code }) => code === 'broken_external',
  )!
  return { checked, affected, unknown }
}

test('checks each external link once, after the robots.txt of its site', async () => {
  const { visit, elsewhere } = web({
    [start]: links(
      '/b',
      'https://a.example/ok',
      'https://a.example/perdu#x',
      'https://b.example/prive',
    ),
    [start + 'b']: links('https://a.example/perdu', 'https://c.example/vieux', 'https://a.example/ok'),
    'https://a.example/ok': '',
    'https://b.example/robots.txt': 'User-agent: SillageBot\nDisallow: /prive',
    'https://c.example/vieux': { status: 301, headers: { location: 'https://a.example/ok' } },
  })
  const crawl = await visit()
  assert.deepEqual(elsewhere().toSorted(), [
    'https://a.example/ok',
    'https://a.example/ok',
    'https://a.example/perdu',
    'https://a.example/robots.txt',
    'https://b.example/robots.txt',
    'https://c.example/robots.txt',
    'https://c.example/vieux',
  ])
  assert.deepEqual(crawl.pages[0].outbound, {
    checked: [
      { url: 'https://a.example/ok', status: 200, error: '' },
      { url: 'https://a.example/perdu', status: 404, error: '' },
      { url: 'https://b.example/prive', status: null, error: 'robots' },
    ],
    used: [0, 1, 2],
    unchecked: 0,
  })
  assert.deepEqual(crawl.pages[1].outbound, {
    checked: [{ url: 'https://c.example/vieux', status: 200, error: '' }],
    used: [0, 1, 3],
    unchecked: 0,
  })
  assert.ok(isCrawl(JSON.parse(JSON.stringify(crawl))))
  // Aucune page d’un autre site n’entre dans l’audit.
  assert.equal(crawl.pages.length, 2)
  assert.deepEqual(crawl.reasons, [])
})

test('leaves out sharing buttons, private names and other ports', async () => {
  const { visit, elsewhere } = web({
    [start]: links(
      'https://reseau.example/partage?u=https%3A%2F%2Fexemple.test%2Fpage',
      'https://reseau.example/?text=Lire+https://exemple.test/+maintenant',
      'http://localhost:3000/',
      'http://192.168.1.1/',
      'http://intranet/',
      'https://a.example:8443/',
      'https://a.example/?ref=exemple.test',
      'mailto:nom@a.example',
      'https://nom:mdp@a.example/',
    ),
    'https://a.example/?ref=exemple.test': '',
  })
  const crawl = await visit()
  assert.deepEqual(elsewhere(), ['https://a.example/robots.txt', 'https://a.example/?ref=exemple.test'])
  assert.equal(crawl.pages[0].outbound?.unchecked, 1)
})

test('never follows a redirect to a private address or to another port', async () => {
  const { visit, elsewhere } = web({
    [start]: links(
      'https://a.example/1',
      'https://a.example/2',
      'https://a.example/3',
      'https://a.example/4',
    ),
    'https://a.example/1': { status: 302, headers: { location: 'http://169.254.169.254/latest' } },
    'https://a.example/2': { status: 302, headers: { location: 'http://localhost/' } },
    'https://a.example/3': { status: 302, headers: { location: 'https://a.example:22/' } },
    'https://a.example/4': { status: 302, headers: { location: '/4' } },
  })
  const crawl = await visit()
  assert.ok(elsewhere().every((url) => url.startsWith('https://a.example/')))
  assert.deepEqual(
    crawl.pages[0].outbound?.checked.map(({ status, error }) => [status, error]),
    Array.from({ length: 4 }, () => [null, 'fetch']),
  )
  assert.deepEqual(coverage(crawl), { checked: 0, affected: 0, unknown: 1 })
})

test('asks a silent or overloaded site only once', async () => {
  const { visit, elsewhere } = web({
    [start]: links(
      'https://muet.example/1',
      'https://muet.example/2',
      'https://plein.example/1',
      'https://plein.example/2',
      'https://panne.example/1',
    ),
    'https://muet.example/robots.txt': '',
    'https://muet.example/1': failure('ETIMEDOUT'),
    'https://muet.example/2': '',
    'https://plein.example/1': { status: 429 },
    'https://plein.example/2': '',
    'https://panne.example/robots.txt': { status: 503 },
    'https://panne.example/1': '',
  })
  const crawl = await visit()
  assert.deepEqual(
    crawl.pages[0].outbound?.checked.map(({ status, error }) => status ?? error),
    ['fetch', 'fetch', 429, 'fetch', 'robots'],
  )
  assert.equal(elsewhere().filter((url) => /\/[12]$/.test(url)).length, 2)
  // La panne d’un autre site n’arrête pas la visite et ne rend pas l’audit partiel.
  assert.equal(crawl.truncated, false)
  assert.deepEqual(findings(crawl), [])
  assert.deepEqual(coverage(crawl), { checked: 0, affected: 0, unknown: 1 })
})

test('reads the robots.txt that another address of the site serves', async () => {
  const { visit, calls } = web({
    [start]: links('http://a.example/x', 'http://a.example/ferme'),
    'http://a.example/robots.txt': {
      status: 301,
      headers: { location: 'https://a.example/robots.txt' },
    },
    'https://a.example/robots.txt': 'User-agent: *\nDisallow: /ferme',
    'http://a.example/x': { status: 301, headers: { location: 'https://a.example/x' } },
    'https://a.example/x': { status: 410 },
  })
  const crawl = await visit()
  assert.deepEqual(crawl.pages[0].outbound?.checked, [
    { url: 'http://a.example/x', status: 410, error: '' },
    { url: 'http://a.example/ferme', status: null, error: 'robots' },
  ])
  assert.ok(!calls.includes('http://a.example/ferme'))
})

test('reports 404, 410 and missing domains, and nothing it could not establish', async () => {
  const page = links('https://perdu.example/', 'https://a.example/404', 'https://a.example/410')
  const { visit } = web({
    [start]: links('/b', '/c', '/d') + page,
    [start + 'b']: links('https://a.example/403', 'https://a.example/500', 'https://a.example/ok'),
    [start + 'c']: links('https://a.example/ok'),
    [start + 'd']: '',
    'https://a.example/410': { status: 410 },
    'https://a.example/403': { status: 403 },
    'https://a.example/500': { status: 500 },
    'https://a.example/ok': '',
  })
  const crawl = await visit()
  assert.deepEqual(
    findings(crawl).map(({ url, target, evidence }) => [url, target, evidence]),
    [
      [start, 'https://perdu.example/', 'Domaine introuvable'],
      [start, 'https://a.example/404', 'HTTP 404'],
      [start, 'https://a.example/410', 'HTTP 410'],
    ],
  )
  assert.deepEqual(coverage(crawl), { checked: 3, affected: 1, unknown: 1 })
  assert.deepEqual(coverage(await visit({ external: false })), { checked: 0, affected: 0, unknown: 4 })
})

test('does not call a domain missing when the connection may be down', async () => {
  const body = links('https://perdu.example/')
  // Le site exploré répond juste après. La connexion marche donc, et ce domaine manque vraiment.
  const alone = web({ [start]: links('/b') + body, [start + 'b']: links('https://perdu.example/2') })
  const robots = start + 'robots.txt'
  const twice = findings(await alone.visit())
  assert.deepEqual(
    twice.map(({ url, evidence }) => [url, evidence]),
    [
      [start, 'Domaine introuvable'],
      [start + 'b', 'Domaine introuvable'],
    ],
  )
  // Un site qui manque n’est demandé, et sa disparition confirmée, qu’une fois.
  assert.deepEqual(alone.calls, [
    robots,
    start,
    'https://perdu.example/robots.txt',
    robots,
    start + 'b',
  ])

  // La connexion tombe après la première page et revient pour la seconde.
  const calls: string[] = []
  const lost = await crawlWithTransport(
    start,
    async (url) => {
      calls.push(url)
      const down = calls.includes(start) && !calls.includes(start + 'b')
      if (url === start) return { status: 200, body: links('/b', 'https://a.example/1') + body }
      if (down) throw failure('ENOTFOUND')
      if (url === start + 'b')
        return { status: 200, body: links('https://a.example/2', 'https://perdu.example/2') }
      if (url.includes('perdu.example')) throw failure('ENOTFOUND')
      return { status: 200 }
    },
    { external: true },
  )
  const answers = lost.pages.map((page) =>
    page.outbound?.checked.map((link) => link.status ?? link.error),
  )
  assert.deepEqual(answers, [
    ['fetch', 'fetch'],
    [200, 'dns'],
  ])
  assert.deepEqual(
    findings(lost).map(({ target }) => target),
    ['https://perdu.example/2'],
  )
  assert.deepEqual(coverage(lost), { checked: 1, affected: 1, unknown: 1 })

  // Un serveur local répond même sans Internet. Il faut qu’un autre site ait répondu ensuite.
  const server = { origin: 'http://localhost:3000', network: 'local' as const }
  const local = (extra: string) =>
    crawlWithTransport(
      start,
      async (url) => {
        if (url.startsWith('http://localhost:3000/')) return { status: 200, body: body + extra }
        if (url.startsWith('https://a.example/')) return { status: 200 }
        throw failure('ENOTFOUND')
      },
      { external: true, server },
    )
  assert.deepEqual(findings(await local('')), [])
  assert.equal(findings(await local(links('https://a.example/'))).length, 1)
})

test('stops on demand and resumes without asking a site again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-liens-'))
  try {
    const checkpoint = join(dir, 'reprise.sqlite')
    const { calls, visit, elsewhere } = web({
      [start]: links('/b', 'https://a.example/1', 'https://a.example/2'),
      [start + 'b']: links('https://a.example/2', 'https://a.example/3'),
      'https://a.example/robots.txt': '',
    })
    const pause = new AbortController()
    await assert.rejects(visit({ checkpoint, signal: pause.signal, onPage: () => pause.abort() }))
    assert.equal(elsewhere().length, 3)
    await assert.rejects(visit({ checkpoint, external: false }), /doivent correspondre/)
    calls.length = 0
    const crawl = await visit({ checkpoint })
    assert.deepEqual(elsewhere(), ['https://a.example/robots.txt', 'https://a.example/3'])
    assert.deepEqual(crawl.pages[1].outbound?.used, [1, 2])

    const finish = new AbortController()
    const short = await visit({ finish: finish.signal, onResource: () => finish.abort() })
    assert.equal(short.pages[0].outbound?.checked.length, 1)
    assert.equal(short.pages[0].outbound?.unchecked, 1)
    assert.deepEqual(short.reasons, ['stopped'])
    // Une visite qui se termine ne fait plus de demande, même pour confirmer un domaine introuvable.
    const end = new AbortController()
    const alone = web({ [start]: links('https://perdu.example/') })
    const doubt = await alone.visit({ finish: end.signal, onResource: () => end.abort() })
    assert.equal(doubt.pages[0].outbound?.checked[0].error, 'fetch')
    assert.equal(alone.calls.length, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checks 500 links at most and counts the others', async () => {
  const urls = Array.from({ length: 510 }, (_, i) => `https://a.example/${i}`)
  const { visit } = web({ [start]: links('/b', ...urls), [start + 'b']: links(urls[0], urls[509]) })
  const { pages } = await visit()
  assert.equal(pages[0].outbound?.checked.length, 500)
  assert.equal(pages[0].outbound?.unchecked, 10)
  assert.deepEqual(pages[1].outbound, { checked: [], used: [0], unchecked: 1 })
})
