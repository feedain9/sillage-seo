import assert from 'node:assert/strict'
import test from 'node:test'
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import { demo, demoBefore, demoSeed } from '../src/demo.ts'
import { evolution, evolve, maxProofs, type Group, type RuleChange } from '../src/evolution.ts'
import type { Crawl } from '../src/types.ts'

const origin = 'https://exemple.test'
type Reply = Awaited<ReturnType<Transport>>
type Site = Record<string, Reply | string>
let day = 0

/** Une page saine, avec ces liens. head remplace ou complète son en-tête. */
function page(name: string, links: string[] = [], head: Record<string, string> = {}) {
  const tags: Record<string, string> = {
    title: `<title>Atelier ${name}</title>`,
    description: `<meta name="description" content="Tout savoir sur ${name}">`,
    h1: `<h1>${name}</h1>`,
    ...head,
  }
  const body = links.map((path) => `<a href="${path}">Voir ${path}</a>`).join(' ')
  return `<!doctype html><html lang="fr"><head>${tags.title}${tags.description}${tags.canonical ?? ''}</head><body>${tags.h1}${body}${tags.text ?? ''}</body></html>`
}
/** Lire un petit site fictif avec le vrai moteur. Chaque visite a lieu un jour plus tard. */
async function visit(site: Site, options: CrawlOptions = {}): Promise<Crawl> {
  const transport: Transport = async (url) => {
    const reply = site[url.slice(origin.length)] ?? { status: 404 }
    return typeof reply === 'string'
      ? { status: 200, headers: { 'content-type': 'text/html' }, body: reply }
      : reply
  }
  const data = await crawlWithTransport(origin + '/', transport, { limit: 50, ...options })
  return { ...data, created: new Date(Date.UTC(2026, 10, ++day)).toISOString() }
}
const moved = (location: string): Reply => ({ status: 301, headers: { location } })
const xml = (...paths: string[]) =>
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((path) => `<url><loc>${origin}${path}</loc></url>`).join('')}</urlset>`

/** Ce que la fenêtre reçoit pour deux audits. */
const shown = (before: Crawl, after: Crawl) => evolution(evolve(before, after))
/** Changements de pages, par chemin. */
function pages(before: Crawl, after: Crawl) {
  const found: Record<string, string[]> = {}
  for (const { change, url } of evolve(before, after).pages())
    (found[new URL(url).pathname + new URL(url).search] ??= []).push(change)
  return found
}
/** Changements d’un contrôle, par chemin. */
function rules(before: Crawl, after: Crawl, code: string) {
  const rows = evolve(before, after)
    .rules()
    .filter((row) => row.code === code)
  return Object.fromEntries(
    rows.map(({ url, change }) => [url.slice(origin.length), change]),
  ) as Record<string, RuleChange>
}

test('names every page that came, left or changed', async () => {
  const paths = ['/a', '/b', '/c', '/d', '/e', '/f']
  const before = await visit({
    '/': page('accueil', paths),
    '/a': page('a'),
    '/b': page('b'),
    '/c': page('c'),
    '/d': page('d', [], { canonical: '<link rel="canonical" href="/d">' }),
    '/e': { status: 410 },
    '/f': page('f', ['/g']),
    '/g': page('g'),
  })
  const after = await visit({
    '/': page('accueil', ['/a', '/b', '/c', '/d', '/e', '/neuve']),
    '/a': { status: 404 },
    '/b': moved('/c'),
    '/c': page('c', [], { title: '<title>Nouveau  titre </title>', h1: '' }),
    '/d': page('d', [], { description: '', canonical: '<meta name="robots" content="noindex">' }),
    '/e': page('e'),
    '/neuve': page('neuve'),
  })
  assert.deepEqual(pages(before, after), {
    '/a': ['deleted'],
    '/b': ['redirected'],
    '/c': ['title', 'h1'],
    '/d': ['noindexed', 'description', 'canonical'],
    '/e': ['restored'],
    // Plus rien ne mène à /f, donc à /g non plus.
    '/f': ['unlinked'],
    '/g': ['unlinked'],
    '/neuve': ['added'],
  })
  const rows = evolve(before, after).pages()
  const row = (change: string) => rows.find((row) => row.change === change)
  assert.deepEqual(row('title'), {
    change: 'title',
    url: origin + '/c',
    before: 'Atelier c',
    after: 'Nouveau titre',
    evidence: 'Titre modifié',
  })
  assert.equal(row('redirected')?.target, origin + '/c')
  assert.equal(row('deleted')?.evidence, 'HTTP 200 → 404')
  assert.equal(row('restored')?.evidence, 'HTTP 410 → 200')
  assert.equal(row('canonical')?.evidence, 'Canonique retirée')
  assert.equal(row('noindexed')?.evidence, 'Directive noindex ajoutée')
  // La preuve ne cite jamais le site. Son texte reste dans before et after.
  assert.ok(rows.every(({ evidence }) => !/Atelier|Nouveau titre/.test(evidence)))
  assert.deepEqual(pages(before, { ...before, created: after.created }), {})
})

test('a page that the visit may have missed is not called new nor removed', async () => {
  const site = {
    '/': page('accueil', ['/a', '/b']),
    '/a': page('a', ['/a/1']),
    '/b': page('b', ['/b/1']),
    '/a/1': page('a1', ['/a/2']),
    '/a/2': page('a2'),
    '/b/1': page('b1'),
  }
  const full = await visit(site)
  const short = await visit(site, { limit: 3 })
  assert.deepEqual(short.reasons, ['limit'])
  const missing = { '/a/1': ['unread'], '/a/2': ['unread'], '/b/1': ['unread'] }
  assert.deepEqual(pages(full, short), missing)
  const later = { ...full, created: new Date(Date.UTC(2026, 11, 1)).toISOString() }
  assert.deepEqual(pages(short, later), {
    '/a/1': ['unseen'],
    '/a/2': ['unseen'],
    '/b/1': ['unseen'],
  })

  // /a est en panne. Ses liens manquent, pas ceux de /b, relue et vidée des siens.
  const down = await visit({ ...site, '/a': { status: 500 }, '/b': page('b') })
  assert.deepEqual(pages(full, down), {
    '/a': ['unread'],
    '/a/1': ['unread'],
    '/a/2': ['unread'],
    '/b/1': ['unlinked'],
  })
  // Un arrêt sans motif connu, comme dans les tout premiers audits.
  const old = await visit({ ...site, '/b': page('b') })
  assert.deepEqual(pages(full, { ...old, truncated: true }), { '/b/1': ['unread'] })
  // La personne n’a demandé que /a. Le reste n’est ni retiré, ni à vérifier.
  assert.deepEqual(pages(full, await visit(site, { scope: { list: ['/a'] } })), {})
  // /b/1 venait d’une liste. Aucun lien n’a jamais prouvé sa place.
  const listed = await visit(site, { scope: { list: ['/b/1'] } })
  assert.deepEqual(pages(listed, await visit({ '/': page('accueil') })), { '/b/1': ['unread'] })
})

test('the sitemap and ignored parameters can hide a page that still exists', async () => {
  const sitemap = origin + '/plan.xml'
  const site = {
    '/': page('accueil'),
    '/seule': page('seule'),
    '/plan.xml': { status: 200, body: xml('/', '/seule') },
  }
  const before = await visit(site, { sitemap })
  assert.deepEqual(pages(before, await visit(site)), { '/seule': ['unread'] })
  const shorter = { ...site, '/plan.xml': { status: 200, body: xml('/') } }
  assert.deepEqual(pages(before, await visit(shorter, { sitemap })), { '/seule': ['unlinked'] })
  const broken = { ...site, '/plan.xml': { status: 500 } }
  assert.deepEqual(pages(before, await visit(broken, { sitemap })), { '/seule': ['unread'] })

  const shop = {
    '/': page('accueil', ['/a?ref=menu', '/b']),
    '/a?ref=menu': page('a'),
    '/a': page('a'),
    '/b': page('b'),
  }
  const raw = await visit(shop)
  const clean = await visit(shop, { scope: { ignore: ['ref'] } })
  assert.deepEqual(pages(raw, clean), { '/a?ref=menu': ['unread'], '/a': ['unseen'] })
})

test('a defect leaves with its page, or because its rule stopped to apply', async () => {
  const canonical = (path: string) => ({ canonical: `<link rel="canonical" href="${path}">` })
  const none = { title: '' }
  const before = await visit({
    '/': page('accueil', ['/a', '/b', '/c', '/d', '/e', '/saine', '/morte']),
    '/a': page('a', [], none),
    '/b': page('b', [], none),
    '/c': page('c', [], canonical('/morte')),
    '/d': page('d', [], none),
    '/e': page('e', [], none),
    '/saine': page('saine'),
    '/morte': { status: 404 },
  })
  const after = await visit({
    '/': page('accueil', ['/a', '/b', '/c', '/d', '/saine', '/morte', '/neuve']),
    '/a': { status: 404 },
    '/b': moved('/saine'),
    '/c': page('c'),
    '/d': { status: 503 },
    '/saine': moved('/saine'),
    '/morte': { status: 404 },
    '/neuve': page('neuve', [], { ...none, ...canonical('/morte') }),
  })
  // /d refuse de répondre et arrête la visite. Rien ne prouve que /e ait disparu, ni que /neuve soit neuve.
  assert.deepEqual(after.reasons, ['unavailable'])
  const read = await visit({
    '/': page('accueil', ['/a', '/b', '/c', '/d', '/saine', '/morte', '/neuve']),
    '/a': { status: 404 },
    '/b': moved('/saine'),
    '/c': page('c'),
    '/d': { status: 500 },
    '/saine': moved('/saine'),
    '/morte': { status: 404 },
    '/neuve': page('neuve', [], { ...none, ...canonical('/morte') }),
  })
  assert.deepEqual(rules(before, read, 'title_missing'), {
    '/neuve': 'new',
    '/a': 'removed',
    '/b': 'removed',
    '/d': 'unknown',
    '/e': 'removed',
  })
  // Sa canonique est retirée, donc son erreur aussi. La page neuve apporte la sienne.
  assert.deepEqual(rules(before, read, 'canonical_target_error'), { '/neuve': 'new', '/c': 'resolved' })
  // Hier deux pages, aujourd’hui une boucle et une adresse qui y mène.
  assert.deepEqual(rules(before, read, 'redirect_loop'), { '/saine': 'new', '/b': 'new' })
  assert.deepEqual(rules(before, read, 'http_4xx'), { '/a': 'new', '/morte': 'persistent' })
  assert.deepEqual(rules(before, read, 'http_5xx'), { '/d': 'new' })
  const reread = await visit({ '/': page('accueil', ['/saine']), '/saine': page('saine') })
  assert.deepEqual(rules(read, reread, 'redirect_loop'), { '/saine': 'resolved', '/b': 'removed' })
})

test('the first audit must have been able to see the defect', async () => {
  const site = {
    '/': page('accueil', ['/a']),
    '/a': page('a', ['/b']),
    '/b': page('b', [], { title: '' }),
  }
  const short = await visit(site, { limit: 2 })
  assert.deepEqual(rules(short, await visit(site), 'title_missing'), { '/b': 'unknown' })
  const down = await visit({ ...site, '/b': { status: 500 } })
  assert.deepEqual(rules(down, await visit(site), 'title_missing'), { '/b': 'unknown' })
  // Sans contrôle des fichiers, une image cassée était déjà là, ou pas.
  const image = { ...site, '/a': page('a', ['/b'], { text: '<img src="/x.png" alt="">' }) }
  const unchecked = await visit(image)
  const checked = await visit(image, { resources: true })
  assert.deepEqual(rules(unchecked, checked, 'image_broken'), { '/a': 'unknown' })
  const clean = await visit(site, { resources: true })
  const again = await visit(image, { resources: true })
  assert.deepEqual(rules(clean, again, 'image_broken'), { '/a': 'new' })
})

test('groups defects for the window, worst first, with a new target on a page already faulty', async () => {
  const before = await visit({
    '/': page('accueil', ['/a', '/b', '/morte']),
    '/a': page('a', ['/morte']),
    '/b': page('b', [], { title: '' }),
    '/morte': { status: 404 },
  })
  const after = await visit({
    '/': page('accueil', ['/a', '/b', '/morte', '/tombee']),
    '/a': page('a'),
    '/b': page('b', [], { h1: '' }),
    '/morte': { status: 404 },
    '/tombee': { status: 404 },
  })
  const { parts, persistent, notes } = shown(before, after)
  assert.deepEqual(notes, [])
  assert.deepEqual(
    parts.edited.groups.map(({ change, urls }) => [change, urls]),
    [
      ['title', 1],
      ['h1', 1],
    ],
  )
  // Deux changements, sur une seule et même page.
  assert.equal(parts.edited.urls, 1)
  const main = ({ groups }: { groups: Group[] }) =>
    groups.filter(({ code = '' }) => /link$|http|_missing$/.test(code) && !/og_|canon/.test(code))
  assert.deepEqual(
    main(parts.new).map(({ code, urls, total }) => [code, urls, total]),
    [
      ['broken_link', 1, 1],
      ['http_4xx', 1, 1],
      ['h1_missing', 1, 1],
    ],
  )
  // L’accueil avait déjà un lien cassé. Celui-ci est nouveau, et seul cité.
  const [link] = parts.new.groups
  assert.deepEqual([link.code, link.rows[0].target], ['broken_link', origin + '/tombee'])
  assert.deepEqual(
    main(parts.resolved).map(({ code, rows }) => [code, rows[0].url]),
    [
      ['broken_link', origin + '/a'],
      ['title_missing', origin + '/b'],
    ],
  )
  assert.ok(persistent.rules > 1 && persistent.urls >= 2)
  const same = shown(after, { ...after, created: undefined }).parts
  assert.ok(Object.values(same).every(({ urls, groups }) => !urls && !groups.length))
})

test('a target that the first audit never checked is not a new one', async () => {
  const png: Reply = { status: 200, headers: { 'content-type': 'image/png' }, body: '' }
  const site = (more: Site, images = '<img src="/x.png" alt=""><img src="/y.png" alt="">'): Site => ({
    '/': page('accueil', ['/a']),
    '/a': page('a', [], { text: images }),
    ...more,
  })
  const added = (before: Crawl, after: Crawl, code: string) =>
    shown(before, after)
      .parts.new.groups.filter((group) => group.code === code)
      .flatMap(({ rows }) => rows.map(({ target }) => target?.slice(origin.length)))
  const fine = await visit(site({ '/y.png': png }), { resources: true })
  const alone = await visit(site({}, '<img src="/x.png" alt="">'), { resources: true })
  const both = await visit(site({}), { resources: true })
  assert.deepEqual(added(fine, both, 'image_broken'), ['/y.png'])
  assert.deepEqual(added(alone, both, 'image_broken'), ['/y.png'])
  // Le plafond de fichiers était atteint. La seconde image était peut-être déjà cassée.
  const capped = (data: Crawl): Crawl => ({
    ...data,
    pages: data.pages.map((page) =>
      page.resources?.used.length ? { ...page, resources: { ...page.resources, unchecked: 1 } } : page,
    ),
  })
  assert.deepEqual(added(capped(alone), both, 'image_broken'), [])
  // Une image vue en bon état s’est bien cassée depuis, même si une autre restait à contrôler.
  assert.deepEqual(added(capped(fine), both, 'image_broken'), ['/y.png'])

  const linked = { '/a': page('a', ['/morte', '/loin']), '/morte': { status: 404 } }
  const short = await visit(site(linked), { limit: 3 })
  assert.equal(short.truncated, true)
  const before = await visit(site({ ...linked, '/loin': page('loin') }))
  const whole = await visit(site(linked))
  assert.deepEqual(rules(short, whole, 'broken_link'), { '/a': 'persistent' })
  assert.deepEqual(added(short, whole, 'broken_link'), [])
  assert.deepEqual(added(before, whole, 'broken_link'), ['/loin'])
})

test('a page that fell did not repair its own faults', async () => {
  const before = await visit({
    '/': page('accueil', ['/a', '/b']),
    '/a': page('a', [], { title: '' }),
    '/b': { status: 404 },
  })
  const after = await visit({ '/': page('accueil', ['/a']), '/a': { status: 404 } })
  const { parts, lost } = shown(before, after)
  const repaired = parts.resolved.groups.map(({ change, code, rows }) => [change, code, rows[0].url])
  // Plus rien ne mène à /b. C’est ainsi qu’une erreur 404 se corrige.
  assert.ok(repaired.some((row) => row.join(' ') === `removed http_4xx ${origin}/b`))
  assert.ok(!repaired.some(([, , url]) => url === origin + '/a'))
  assert.equal(lost.urls, 1)
  assert.ok(lost.rules >= 1)
})

test('reports a rewritten text, not a corrected word', async () => {
  const words = (from: number, n: number) =>
    '<p>' + Array.from({ length: n }, (_, i) => `mot${(from + i * 7) % 997}x`).join(' ') + '</p>'
  const site = (text: string) => ({ '/': page('accueil', [], { text }) })
  const before = await visit(site(words(1, 300)))
  assert.deepEqual(pages(before, await visit(site(words(1, 300).replace('mot8x', 'motif')))), {})
  const after = await visit(site(words(1, 150) + words(500, 150)))
  assert.deepEqual(pages(before, after), { '/': ['content'] })
  assert.match(
    evolve(before, after).pages()[0].evidence,
    /^Mots · 30\d → 30\d, empreintes · \d+ bits d’écart sur 64$/,
  )
  assert.deepEqual(pages(before, await visit(site(words(1, 480)))), { '/': ['content'] })
})

test('a sealed preview does not look like pages turned to noindex', async () => {
  const site = { '/': page('accueil', ['/a']), '/a': page('a') }
  const online = await visit(site)
  const local = await visit(site)
  const server = { origin: 'http://localhost:3000', network: 'local' as const }
  const sealed = { ...local, server, pages: local.pages.map((p) => ({ ...p, noindex: true })) }
  assert.deepEqual(pages(online, sealed), {})
  assert.deepEqual(rules(online, sealed, 'noindex'), {})
  const [home, other] = local.pages
  const one = { ...local, server, pages: [home, { ...other, noindex: true }] }
  assert.deepEqual(pages(online, one), { '/a': ['noindexed'] })
  assert.deepEqual(pages(one, { ...online, created: undefined }), { '/a': ['indexable'] })
})

test('the demo tells its own story', async () => {
  const { parts } = shown(await demoBefore(), await demo())
  const named = ({ groups }: { groups: Group[] }) => groups.map(({ code, urls }) => code + ' ' + urls)
  assert.deepEqual(named(parts.new).slice(0, 4), [
    'broken_link 2',
    'http_4xx 1',
    'image_broken 1',
    'sitemap_http_error 1',
  ])
  assert.ok(named(parts.resolved).includes('broken_link 2'))
  const events = [parts.added, parts.gone, parts.edited].flatMap(({ groups }) => groups)
  assert.deepEqual(
    events.map(({ change, rows }) => [
      change,
      ...rows.map(({ url }) => url.slice(demoSeed.length - 1)),
    ]),
    [
      ['restored', '/entretien'],
      ['deleted', '/lampe-iris'],
      ['noindexed', '/mentions'],
      ['title', '/nuancier'],
    ],
  )
})

test('keeps the count of a change found on thousands of pages, not all its proofs', async () => {
  const count = maxProofs + 5
  const before = await visit({ '/': page('accueil') })
  const [home] = before.pages
  const pagesOf = (title: string) =>
    Array.from({ length: count }, (_, i) => ({
      ...home,
      url: `${origin}/${i}`,
      title: title && title + i,
    }))
  const wide = (title: string) => ({ ...before, pages: [home, ...pagesOf(title)] })
  const { parts } = shown(wide('Page '), wide(''))
  const missing = parts.new.groups.find(({ code }) => code === 'title_missing')!
  assert.deepEqual([missing.urls, missing.total, missing.rows.length], [count, count, maxProofs])
  const [title] = parts.edited.groups
  assert.deepEqual([title.urls, title.rows.length, parts.edited.urls], [count, maxProofs, count])
})
