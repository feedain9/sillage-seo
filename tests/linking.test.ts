import assert from 'node:assert/strict'
import test from 'node:test'
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import type { GoogleQuery, GoogleReport } from '../src/google-types.ts'
import { ideaCode, linking, linkNotes, linkTable, linkTicket, sorted } from '../src/linking.ts'
import { ignore, untouched, type Target } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'

const origin = 'https://exemple.test'
type Reply = Awaited<ReturnType<Transport>>
type Site = Record<string, Reply | string>
type Text = {
  title?: string
  h1?: string
  links?: string[]
  lang?: string
  head?: string
  around?: string
}

/** Une page dont le texte ne lie rien. Son menu porte les liens. */
function page(h1: string, text: string, options: Text = {}) {
  const { title = `${h1} | Atelier fictif`, links = [], lang = 'fr', head = '', around = '' } = options
  const menu = links.map((path) => `<a href="${path}">${path}</a>`).join(' ')
  const body = text.split('\n').map((line) => `<p>${line}</p>`)
  return `<!doctype html><html lang="${lang}"><head><title>${title}</title>${head}</head><body><nav>${menu}</nav><main><h1>${h1}</h1>${body.join('')}</main>${around}</body></html>`
}
/** Lire un petit site fictif avec le vrai moteur. */
async function visit(site: Site, options: CrawlOptions = {}): Promise<Crawl> {
  const transport: Transport = async (url) => {
    const reply = site[url.slice(origin.length)] ?? { status: 404 }
    return typeof reply === 'string'
      ? { status: 200, headers: { 'content-type': 'text/html' }, body: reply }
      : reply
  }
  return crawlWithTransport(origin + '/', transport, { limit: 50, ...options })
}
/** Les idées sous une forme courte · « /source → /page : mots ×fois ». */
const brief = ({ targets }: ReturnType<typeof linking>) =>
  targets.flatMap(({ url, ideas }) =>
    ideas.map(
      (idea) =>
        `${idea.url.slice(origin.length)} → ${url.slice(origin.length)} : ${idea.words}` +
        (idea.times > 1 ? ` ×${idea.times}` : ''),
    ),
  )
const ideas = async (site: Site, options?: CrawlOptions) => brief(linking(await visit(site, options)))
/** Mesures inventées, une page par adresse. */
function google(
  { pages }: Crawl,
  impressions: Record<string, number>,
  queries: Record<string, [query: string, clicks: number, impressions?: number][]> = {},
): GoogleReport {
  const at = (path: string) => pages.findIndex(({ url }) => url === origin + path)
  const rows = pages.map(({ url, status }, page) => {
    const shown = impressions[url.slice(origin.length)]
    return { page, url, status, ...(shown && { impressions: shown, clicks: 1, position: 8 }) }
  })
  return {
    demo: false,
    rows,
    outside: [],
    queries: Object.entries(queries).flatMap(([path, list]) =>
      list.map(([query, clicks, impressions = 100]): GoogleQuery => ({
        page: at(path),
        query,
        clicks,
        impressions,
        position: 8,
      })),
    ),
    gsc: { matched: rows.length, received: rows.length } as GoogleReport['gsc'],
    errors: [],
  }
}

const all = ['/', '/lampes', '/papier', '/chaises', '/tables', '/atelier']
/** Tout le monde lie tout le monde, sauf /papier que seul l’accueil lie. */
const menu = all.filter((path) => path !== '/papier')
const shop: Site = {
  '/': page('Atelier fictif', 'Des meubles faits à la main.', { links: all }),
  '/lampes': page(
    'Lampes en papier japonais',
    'Chaque abat-jour part d’une feuille de papier japonais.',
    {
      links: menu,
    },
  ),
  '/papier': page('Le papier japonais', 'Notre papier japonais est solide et clair.', { links: menu }),
  '/chaises': page(
    'Chaises en frêne',
    'Le dossier reçoit un papier japonais tendu. Le papier japonais vieillit bien.',
    {
      links: menu,
    },
  ),
  '/tables': page('Tables basses', 'Un plateau en chêne massif, huilé deux fois.', { links: menu }),
  '/atelier': page('Notre atelier', 'Nous recevons sur rendez-vous.', { links: menu }),
}

test('Une page qui cite le sujet d’une autre sans la lier devient une idée de lien', async () => {
  const result = linking(await visit(shop))
  assert.deepEqual(brief(result), [
    '/chaises → /papier : papier japonais ×2',
    '/lampes → /papier : papier japonais',
  ])
  const [target] = result.targets
  assert.equal(target.incoming, 1)
  assert.equal(target.rank, 6, 'La moins bien reliée des six')
  assert.deepEqual([result.ranked, result.unread, result.unsure, result.measured], [6, 0, 0, false])
  assert.equal(target.priority, false, 'Sans Google, rien ne dit quelle page compte')
  assert.ok(!('impressions' in target))
})

test('Un lien déjà présent n’est jamais proposé, même par une redirection ou une canonique', async () => {
  const links = (...more: string[]) => ({ links: [...menu, ...more] })
  const text = 'Un abat-jour en papier japonais.'
  assert.deepEqual(
    await ideas({
      ...shop,
      '/chaises': page('Chaises en frêne', text, links('/papier')),
      '/tables': page('Tables basses', text, links('/ancien-papier')),
      '/atelier': page('Notre atelier', text, links('/papier?vue=liste')),
      '/ancien-papier': { status: 301, headers: { location: '/papier' } },
      '/papier?vue=liste': page('Le papier japonais', 'La même liste.', {
        head: `<link rel="canonical" href="${origin}/papier">`,
      }),
    }),
    ['/lampes → /papier : papier japonais'],
  )
})

test('Seul le texte courant compte, pas les titres, les liens, les boutons ni le gabarit', async () => {
  const quiet = {
    ...shop,
    '/lampes': page('Lampes en papier japonais', 'Une lumière douce.', { links: menu }),
    '/chaises': page('Chaises en frêne', '<a href="/tables">Papier japonais</a> ou frêne.', {
      links: menu,
    }),
    '/tables': page('Tables basses', '<button>Papier japonais</button>', { links: menu }),
  }
  assert.deepEqual(await ideas(quiet), [])
  // La même phrase au bas de quatre pages vient du gabarit.
  const around = '<p>Découvre notre papier japonais tendu.</p>'
  const repeated = Object.fromEntries(
    ['/lampes', '/chaises', '/tables', '/atelier'].map((path, i) => [
      path,
      page('Rubrique ' + 'abcd'[i], 'Un texte propre à la rubrique ' + 'abcd'[i], {
        links: menu,
        around,
      }),
    ]),
  )
  assert.deepEqual(await ideas({ ...shop, ...repeated }), [])
  assert.equal((await ideas({ ...shop, ...repeated, '/atelier': shop['/atelier'] })).length, 3)
})

test('Deux pages qui portent le même sujet n’en reçoivent aucune, une liste se relie par sa première page', async () => {
  const twin = page('Le papier japonais', 'Un autre texte.', { links: menu })
  assert.deepEqual(
    await ideas({
      ...shop,
      '/': page('Atelier fictif', 'Des meubles.', { links: [...all, '/washi'] }),
      '/washi': twin,
    }),
    [],
  )
  // La suite de la liste est trouvée avant son début.
  const list = { links: menu }
  assert.deepEqual(
    await ideas({
      ...shop,
      '/': page('Atelier fictif', 'Des meubles.', { links: ['/papier/page/2', ...all] }),
      '/papier': page('Le papier japonais', 'Une matière légère.', list),
      '/papier/page/2': page('Le papier japonais', 'La suite de la liste.', { links: menu }),
    }),
    ['/chaises → /papier : papier japonais ×2', '/lampes → /papier : papier japonais'],
  )
})

test('Des paramètres font une autre page seulement si ses titres changent', async () => {
  const lamp = page('Lampe Iris', 'Une lumière douce.')
  const post = page('Carnet', 'Pose la lampe Iris ici, dit l’Atelier fictif.')
  const site = (pages: Site): Site => ({
    '/': page('Atelier fictif', 'Des meubles.', { links: Object.keys(pages) }),
    '/tables': page('Tables basses', 'Un plateau en chêne.'),
    ...pages,
  })
  // Un site peut donner toutes ses pages par un paramètre, à la racine ou non.
  const table = page('Tables basses', 'Un plateau en chêne.')
  for (const start of ['/?p=', '/index.php?id=', '/?article', '/fiche?id='])
    assert.deepEqual(await ideas(site({ [start + 1]: lamp, [start + 2]: post, [start + 3]: table })), [
      `${start}2 → ${start}1 : Lampe Iris`,
    ])
  // Deux fiches au même nom laissent un doute. Un tri ou une suite n’en laisse aucun.
  assert.deepEqual(await ideas(site({ '/fiche?id=1': lamp, '/fiche?id=2': lamp, '/blog': post })), [])
  const paged = { title: 'Lampe Iris – Page 2 sur 3 | Atelier fictif' }
  const list = {
    '/fiche?id=1&page=2': page('Lampe Iris', 'La suite.', paged),
    '/fiche?id=1&tri=prix': lamp,
    '/fiche?id=1': lamp,
    '/iris/page/2': page('Lampe Jonc', 'La suite.', { title: 'Lampe Jonc (page 2) | Atelier fictif' }),
    '/iris/': page('Lampe Jonc', 'Une autre liste.'),
  }
  const pair = page('Carnet', 'La lampe Iris et la lampe Jonc.')
  assert.deepEqual((await ideas(site({ ...list, '/blog': pair }))).toSorted(), [
    '/blog → /fiche?id=1 : Lampe Iris',
    '/blog → /iris/ : Lampe Jonc',
  ])
  // Une liste filtrée peut avoir beaucoup de paramètres. Sa suite reste la même liste.
  for (const n of [6, 7, 10]) {
    const filtered = '/iris?' + Array.from({ length: n }, (_, i) => `f${i}=1`).join('&')
    const blog = page('Carnet', 'La lampe Iris.')
    assert.deepEqual(
      await ideas(site({ [filtered]: lamp, [filtered + '&page=2']: lamp, '/blog': blog })),
      [`/blog → ${filtered} : Lampe Iris`],
    )
    // Triée et parmi beaucoup d’autres, aussi. Une page qui la lie déjà n’a rien à ajouter.
    const others = Array.from({ length: 70 }, (_, i) => [
      `/iris?teinte=${i}`,
      page('Teinte ' + i, 'Un vernis.'),
    ])
    const next = filtered + '&page=2&tri=prix'
    const linked = page('Carnet', 'La lampe Iris.', { links: [next] })
    const all = { ...Object.fromEntries(others), [filtered]: lamp, [next]: lamp, '/blog': linked }
    assert.deepEqual(await ideas(site(all), { limit: 100 }), [])
  }
  // Un tri sous un titre à lui garde ses propres mots.
  const oak = page('Lampe Iris', 'En chêne.', { title: 'Lampe Iris en chêne | Atelier fictif' })
  const words = page('Carnet', 'La lampe Iris en chêne.\nLa lampe Iris.')
  assert.deepEqual(
    (await ideas(site({ '/iris': lamp, '/iris?bois=chene': oak, '/blog': words }))).toSorted(),
    ['/blog → /iris : Lampe Iris', '/blog → /iris?bois=chene : Lampe Iris en chêne'],
  )
  // Un lien vers un tri mène déjà à la liste.
  const linked = page('Carnet', 'La lampe Iris.', { links: ['/iris?tri=prix'] })
  assert.deepEqual(await ideas(site({ '/iris': lamp, '/iris?tri=prix': lamp, '/blog': linked })), [])
})

test('Les adresses d’une même page ne comptent que pour une, qu’elle reçoive ou donne un lien', async () => {
  const boots = page('Chaussures montagne', 'Des semelles.')
  const post = page('Carnet', 'Mes chaussures montagne.', {
    links: ['/liste?cat=1&amp;page=2&amp;tri=prix'],
  })
  const home = (pages: Site): Site => ({
    '/': page('Atelier fictif', 'Des meubles.', {
      links: Object.keys(pages).map((path) => path.replaceAll('&', '&amp;')),
    }),
    '/tables': page('Tables basses', 'Un plateau en chêne.'),
    ...pages,
  })
  // La suite d’un tri mène à la liste, que ce tri ait été lu ou non.
  const lists = { '/liste?cat=1': boots, '/liste?cat=1&page=2&tri=prix': boots, '/blog': post }
  assert.deepEqual(await ideas(home(lists)), [])
  assert.deepEqual(await ideas(home({ ...lists, '/liste?cat=1&tri=prix': boots })), [])
  // Une page lue sous quatre adresses ne devient pas un gabarit. Son idée n’est donnée qu’une fois.
  const guide = page('Entretien du bois', 'Huiler le banc Aube chaque année.')
  const copies = ['/guide?a=3', '/guide?a=2', '/guide?a=1', '/guide']
  const bench = { '/banc': page('Banc Aube', 'Un banc.') }
  for (const n of [2, 4])
    assert.deepEqual(
      await ideas(
        home({ ...bench, ...Object.fromEntries(copies.slice(-n).map((path) => [path, guide])) }),
      ),
      ['/guide → /banc : Banc Aube'],
    )
  // Seule la suite d’un article cite ce banc. L’idée part d’elle.
  const parts = { '/guide': page('Entretien du bois', 'Poncer.'), '/guide?page=2': guide }
  assert.deepEqual(await ideas(home({ ...bench, ...parts })), ['/guide?page=2 → /banc : Banc Aube'])
})

test('Un lien vers un tri hors de l’index, ou jamais lu, laisse un doute', async () => {
  const site = (sorted: Site): Site => ({
    '/': page('Atelier fictif', 'Des meubles.', {
      links: ['/papier', '/papier?tri=prix', '/tables', '/blog'],
    }),
    '/papier': page('Le papier japonais', 'Une matière claire.'),
    '/tables': page('Tables basses', 'Un plateau en chêne.'),
    '/blog': page('Carnet', 'Un papier japonais tendu.', { links: ['/papier?tri=prix'] }),
    ...sorted,
  })
  const head = '<meta name="robots" content="noindex">'
  const plain = { 'content-type': 'text/plain' }
  const unsure: Site[] = [
    { '/papier?tri=prix': page('Le papier japonais', 'Une matière claire.', { head }) },
    { '/robots.txt': { status: 200, headers: plain, body: 'User-agent: *\nDisallow: /papier?tri' } },
    { '/papier?tri=prix': { status: 503 } },
  ]
  for (const sorted of unsure) assert.deepEqual(await ideas(site(sorted)), [])
  // Une page disparue, un fichier ou une autre page ne valent pas ce lien.
  const useless: Site[] = [
    { '/papier?tri=prix': { status: 404 } },
    { '/papier?tri=prix': { status: 200, headers: { 'content-type': 'application/pdf' }, body: '' } },
    { '/papier?tri=prix': page('Le papier calque', 'Une autre matière.', { head }) },
  ]
  for (const sorted of useless)
    assert.deepEqual(await ideas(site(sorted)), ['/blog → /papier : papier japonais'])
})

test('Un accueil n’attend aucun lien, quelle que soit son adresse', async () => {
  const home = (options: Text) => page('Atelier fictif', 'Des meubles.', options)
  const post = page('Carnet', 'Une visite de l’Atelier fictif.')
  for (const path of ['/index.html', '/?utm_source=pied', '/page/2', '/?paged=2']) {
    const title = 'Atelier fictif' + (/2$/.test(path) ? ' – Page 2' : '')
    const site = {
      '/': home({ title: 'Atelier fictif', links: [path, '/blog', '/tables'] }),
      '/tables': page('Tables basses', 'Un plateau en chêne.'),
      '/blog': post,
      [path]: home({ title }),
    }
    assert.deepEqual(await ideas(site), [], path)
    // Google la montre peut-être beaucoup. Elle n’en attend pas davantage.
    const data = await visit(site)
    const report = google(data, { [path]: 900 }, { [path]: [['visite atelier', 9]] })
    assert.deepEqual(linking(data, report).targets, [], path)
  }
})

test('Sans Google, la moitié la moins bien reliée du site passe d’abord', async () => {
  const text = 'Pose une lampe de bureau, loin du papier japonais.'
  const data = await visit({
    ...shop,
    '/lampes': page('Lampe de bureau', 'Une lumière douce.', { links: menu }),
    '/papier': page('Le papier japonais', 'Une matière claire.', { links: ['/lampes'] }),
    '/tables': page('Tables basses', text, { links: ['/'] }),
    '/atelier': page('Notre atelier', 'Une lampe de bureau éclaire l’établi.', { links: ['/'] }),
    '/chaises': page('Chaises en frêne', 'Va avec une lampe de bureau.', { links: ['/'] }),
  })
  assert.deepEqual(
    linking(data).targets.map(({ url, rank, ideas }) => [url.slice(origin.length), rank, ideas.length]),
    [
      ['/papier', 6, 1],
      ['/lampes', 2, 3],
    ],
  )
})

test('Un titre plus précis l’emporte, un mot partagé par plusieurs sujets ne désigne personne', async () => {
  const links = [...all, '/lampe-de-bureau', '/lampe-de-chevet', '/lampe-de-bureau-articulee']
  const site: Site = {
    ...shop,
    '/': page('Atelier fictif', 'Des meubles.', { links }),
    '/lampe-de-bureau': page('Lampe de bureau', 'Un pied stable.'),
    '/lampe-de-chevet': page('Lampe de chevet', 'Un éclairage doux.'),
    '/lampe-de-bureau-articulee': page('Lampe de bureau articulée', 'Un bras à ressort.'),
    '/tables': page('Tables basses', 'Pose une lampe de bureau articulée à côté.'),
    '/atelier': page('Notre atelier', 'Chaque lampe de chevet sort d’ici.\nUne lampe de bureau aussi.'),
    '/chaises': page('Chaises en frêne', 'Une lampe suffit.'),
    '/lampes': page('Nos luminaires', 'Tout ce qui éclaire.'),
  }
  assert.deepEqual((await ideas(site)).toSorted(), [
    '/atelier → /lampe-de-bureau : Lampe de bureau',
    '/atelier → /lampe-de-chevet : Lampe de chevet',
    '/tables → /lampe-de-bureau-articulee : Lampe de bureau articulée',
  ])
  // Sans page « Lampe de bureau », ces deux mots iraient à toutes les lampes et à tous les bureaux.
  const { '/lampe-de-bureau': _, ...rest } = site
  const partial = { ...rest, '/chaises': page('Bureau en chêne', 'Une lampe suffit.') }
  assert.deepEqual((await ideas(partial)).toSorted(), [
    '/atelier → /lampe-de-chevet : Lampe de chevet',
    '/tables → /lampe-de-bureau-articulee : Lampe de bureau articulée',
  ])
})

test('Un titre incomplet suffit s’il garde le mot qui distingue la page', async () => {
  const site = {
    ...shop,
    '/papier': page('Notre papier japonais gaufré à la main', 'Une matière claire.', { links: menu }),
  }
  assert.deepEqual(await ideas(site), [])
  assert.deepEqual(
    await ideas({
      ...site,
      '/tables': page('Tables basses', 'Un plateau en papier japonais gaufré.', { links: menu }),
    }),
    ['/tables → /papier : papier japonais gaufré'],
  )
})

test('Le numéro d’un chapitre et le nom du site ne font pas partie du sujet', async () => {
  const site = {
    ...shop,
    '/papier': page('3.2. Le papier japonais', 'Une matière claire.', { links: menu }),
    '/atelier': page('Contact', 'Écris-nous.', { links: menu }),
    '/tables': page('Tables basses', 'L’Atelier fictif les fabrique.', { links: ['/'] }),
  }
  const both = ['/chaises → /papier : papier japonais ×2', '/lampes → /papier : papier japonais']
  assert.deepEqual(await ideas(site), both)
  const named = (h1: string) => ({ ...site, '/papier': page(h1, 'Une matière.', { links: menu }) })
  for (const start of ['F.12.', 'Annexe B.', 'ÉTAPE 2 –', 'Chapitre 3 :', 'Part II.'])
    assert.deepEqual(await ideas(named(start + ' Le papier japonais')), both, start)
  // Un nom de produit suivi d’un numéro fait partie du sujet.
  for (const start of ['Lampe 15:', 'Guide XV :', '1984:'])
    assert.deepEqual(await ideas(named(start + ' le papier japonais')), [], start)
})

test('Une adresse faite de mots présents partout ne désigne rien', async () => {
  const text = (end: string) => 'Des meubles en bois ' + end
  const named = (slug: string) => ({
    ...shop,
    '/': page('Atelier fictif', text('clair.'), { links: [...all, slug] }),
    '/lampes': page('Nos luminaires', text('courbé.'), { links: menu }),
    '/papier': page('Papeterie', text('et du papier.'), { links: menu }),
    '/chaises': page('Chaises en frêne', text('de frêne.'), { links: menu }),
    '/tables': page('Tables basses', text('ou un guéridon laqué.'), { links: menu }),
    '/atelier': page('Notre atelier', text('local.'), { links: menu }),
    [slug]: page('Collection', text('rare.'), { links: menu }),
  })
  assert.deepEqual(await ideas(named('/meubles-bois')), [])
  assert.deepEqual(await ideas(named('/gueridon-laque.html')), [
    '/tables → /gueridon-laque.html : gueridon laque',
  ])
})

test('Un nombre du titre doit se retrouver dans le texte', async () => {
  const site: Site = {
    ...shop,
    '/': page('Atelier fictif', 'Des meubles.', { links: [...all, '/serie-15', '/serie-16'] }),
    '/serie-15': page('Tabouret série 15', 'Trois pieds.'),
    '/serie-16': page('Tabouret série 16', 'Quatre pieds.'),
    '/tables': page('Tables basses', 'Va avec le tabouret série 16, lancé en 15 jours.'),
    '/atelier': page('Notre atelier', 'Un tabouret de série demande du temps.'),
    '/lampes': page('Nos luminaires', 'Des ampoules de 16 volts.'),
    '/chaises': page('Chaises en frêne', 'Un dossier droit.'),
  }
  assert.deepEqual(await ideas(site), ['/tables → /serie-16 : Tabouret série 16'])
  // Même sans autre série, « un tabouret de série » ne parle pas forcément de la 16.
  const { '/serie-15': _, ...one } = site
  assert.deepEqual(await ideas(one), ['/tables → /serie-16 : Tabouret série 16'])
  // Deux années de suite sont une date, pas le sujet d’un bilan.
  const report = {
    ...one,
    '/serie-16': page('Bilan 2024-2025', 'Des chiffres.'),
    '/tables': page('Tables basses', 'La collection 2024-2025 est en vente.'),
    '/atelier': page('Notre atelier', 'Lis notre bilan 2024-2025.'),
    '/lampes': page('Nos luminaires', 'Un bilan de tout ce qui éclaire.'),
  }
  assert.deepEqual(await ideas(report), ['/atelier → /serie-16 : Bilan 2024-2025'])
})

test('Les versions d’un site en plusieurs langues ne se citent pas entre elles', async () => {
  const links = [...all, '/en/', '/en/paper', '/en/chairs']
  const english = { links, lang: 'en' }
  assert.deepEqual(
    await ideas({
      ...shop,
      '/': page('Atelier fictif', 'Des meubles.', { links }),
      '/en/': page('Fictional workshop', 'Handmade furniture.', english),
      '/en/paper': page('Origami washi', 'Light and strong.', { lang: 'en', links: menu }),
      '/en/chairs': page('Ash chairs', 'The back is covered with origami washi.', { lang: 'en' }),
      '/tables': page('Tables basses', 'Un plateau en origami washi.', { links: menu }),
    }),
    [
      '/chaises → /papier : papier japonais ×2',
      '/lampes → /papier : papier japonais',
      '/en/chairs → /en/paper : Origami washi',
    ],
  )
})

test('Un accueil, une page en erreur, en noindex ou qui cède sa place n’attendent aucun lien', async () => {
  const cited = (options: Text) => ({
    ...shop,
    '/papier': page('Le papier japonais', 'Une matière légère.', { links: menu, ...options }),
  })
  assert.deepEqual(await ideas(cited({ head: '<meta name="robots" content="noindex">' })), [])
  assert.deepEqual(await ideas(cited({ head: `<link rel="canonical" href="${origin}/lampes">` })), [])
  assert.deepEqual(await ideas({ ...shop, '/papier': { status: 404 } }), [])
  assert.deepEqual(
    await ideas({
      ...shop,
      '/': page('Papier japonais', 'L’accueil.', { links: all }),
      '/papier': { status: 404 },
    }),
    [],
  )
})

test('Ce que l’audit ne sait pas reste inconnu, jamais « aucune idée »', async () => {
  const data = await visit(shop)
  const old = { ...data, pages: data.pages.map(({ prose: _, ...page }) => page) }
  const before = linking(old)
  assert.deepEqual([before.targets, before.ranked, before.unread], [[], 6, 6])
  // Une page dont le relevé manque ne peut rien citer, elle peut encore recevoir un lien.
  const partial = {
    ...data,
    pages: data.pages.map((page) =>
      page.url.endsWith('/chaises') ? { ...page, prose: undefined } : page,
    ),
  }
  assert.equal(linking(partial).unread, 1)
  assert.deepEqual(brief(linking(partial)), ['/lampes → /papier : papier japonais'])
  // Une page qui a trop de liens en a peut-être déjà un.
  const truncated = {
    ...data,
    pages: data.pages.map((page) =>
      page.url.endsWith('/chaises') ? { ...page, linksTruncated: true } : page,
    ),
  }
  assert.equal(linking(truncated).unsure, 1)
  assert.deepEqual(brief(linking(truncated)), ['/lampes → /papier : papier japonais'])
})

test('Une page en nofollow ne transmet rien, elle n’est donc pas proposée comme source', async () => {
  const site = {
    ...shop,
    '/chaises': page('Chaises en frêne', 'Un papier japonais tendu.', {
      links: menu,
      head: '<meta name="robots" content="nofollow">',
    }),
  }
  assert.deepEqual(await ideas(site), ['/lampes → /papier : papier japonais'])
})

test('Google met en tête les pages très vues et peu reliées, même sans idée', async () => {
  const data = await visit(shop)
  const report = google(data, { '/papier': 900, '/lampes': 20, '/tables': 10, '/chaises': 5 })
  const [first] = linking(data, report).targets
  assert.deepEqual(
    [first.url, first.priority, first.impressions, first.clicks, first.position],
    [origin + '/papier', true, 900, 1, 8],
  )
  // Très vue mais déjà bien reliée, la page n’est pas prioritaire.
  const known = linking(data, google(data, { '/lampes': 900, '/papier': 20 }))
  assert.deepEqual(
    known.targets.map(({ url, priority }) => [url, priority]),
    [[origin + '/papier', false]],
  )
  const quiet = await visit({
    ...shop,
    '/lampes': page('Nos luminaires', 'Une lumière douce.', { links: menu }),
    '/chaises': page('Chaises en frêne', 'Un dossier droit.', { links: menu }),
  })
  const alone = linking(quiet, google(quiet, { '/papier': 900 }))
  assert.deepEqual(
    alone.targets.map(({ url, priority, ideas }) => [url, priority, ideas.length]),
    [[origin + '/papier', true, 0]],
  )
  assert.equal(alone.measured, true)
})

test('Des pages reliées pareil partagent leur place, du bon côté du classement', async () => {
  // Un sitemap fait connaître sept pages que rien ne lie. Quatre autres se lient entre elles.
  const linked = ['/a0', '/a1', '/a2', '/a3']
  const alone = Array.from({ length: 7 }, (_, i) => '/o' + i)
  const data = await visit({
    '/': page('Atelier fictif', 'Des meubles.', { links: [...linked, ...alone] }),
    ...Object.fromEntries(
      linked.map((path) => [path, page('Fiche ' + path, 'Rien.', { links: linked })]),
    ),
    ...Object.fromEntries(alone.map((path) => [path, page('Seule ' + path, 'Rien.')])),
  })
  data.pages[0].links = linked.map((path) => origin + path)
  const flagged = (impressions: Record<string, number>, audit = data) =>
    linking(audit, google(audit, impressions)).targets.filter(({ priority }) => priority)
  const few = Object.fromEntries([...linked, ...alone].map((path) => [path, 1]))
  const views = { ...few, '/o3': 900, '/o1': 800, '/a0': 700 }
  assert.deepEqual(
    flagged(views).map(({ url, rank, tied }) => [url, rank, tied]),
    [
      [origin + '/o3', 5, 7],
      [origin + '/o1', 5, 7],
    ],
  )
  // Une impression chacune ne fait d’aucune page une page très vue. Deux premières à égalité le sont.
  assert.deepEqual(flagged(few), [])
  assert.deepEqual(
    flagged({ '/o3': 900, '/o1': 900, '/a0': 1, '/a1': 1 }).map(({ url }) => url),
    [origin + '/o1', origin + '/o3'],
  )
  // Tout le menu est à la dernière place, mais chaque page le porte. Rien n’y est peu relié.
  const menu = Array.from({ length: 9 }, (_, i) => '/m' + i)
  const everywhere = { links: ['/', ...menu, '/offre'] }
  const full = await visit({
    '/': page('Atelier fictif', 'Des meubles.', everywhere),
    ...Object.fromEntries(menu.map((path) => [path, page('Rubrique ' + path, 'Rien.', everywhere)])),
    '/offre': page('Offre', 'Rien.', { links: ['/'] }),
  })
  assert.deepEqual(flagged({ '/m0': 900 }, full), [])
})

test('Une recherche Google donne à une page les mots de ses visiteurs', async () => {
  const data = await visit({
    ...shop,
    '/atelier': page('Notre atelier', 'Un abat-jour en washi pour chaque salon.', {
      links: ['/chaises'],
    }),
  })
  const words = (queries: Parameters<typeof google>[2]) =>
    brief(linking(data, google(data, {}, queries))).filter((idea) => idea.startsWith('/atelier'))
  assert.deepEqual(words({ '/papier': [['abat-jour en washi', 4]] }), [
    '/atelier → /papier : abat-jour en washi',
  ])
  // Celle que Google envoie le plus vers cette recherche, pas la première de la liste.
  assert.deepEqual(
    words({ '/lampes': [['abat jour washi', 1]], '/papier': [['abat jour washi', 9]] }),
    ['/atelier → /papier : abat jour washi'],
  )
  assert.deepEqual(words({ '/papier': [['abat-jour en washi', 0, 9]] }), [], 'Trop rare pour compter')
  assert.deepEqual(words({ '/papier': [['washi', 40]] }), [], 'Un mot seul est trop vague')
  // Une recherche qui montre un tri vaut pour sa liste.
  const sorted = await visit({
    ...shop,
    '/': page('Atelier fictif', 'Des meubles.', { links: ['/papier?tri=prix', ...all] }),
    '/papier?tri=prix': shop['/papier'],
    '/tables': page('Tables basses', 'Un abat-jour en washi.', { links: ['/chaises'] }),
  })
  const shown = google(
    sorted,
    { '/papier?tri=prix': 900 },
    { '/papier?tri=prix': [['abat-jour en washi', 4]] },
  )
  assert.ok(brief(linking(sorted, shown)).includes('/tables → /papier : abat-jour en washi'))
  // Très vu, ce tri n’attend pas de lien pour autant.
  assert.deepEqual(
    linking(sorted, shown).targets.map(({ url, priority }) => [url, priority]),
    [[origin + '/papier', false]],
  )
  // Une recherche qui mène à l’accueil n’appelle aucun lien.
  assert.deepEqual(words({ '/': [['abat-jour en washi', 80]] }), [])
  // Une recherche ne prend pas à une autre page son titre exact.
  const chairs = linking(data, google(data, {}, { '/chaises': [['papier japonais', 50]] }))
  assert.deepEqual(brief(chairs), brief(linking(data)))
})

test('Les idées ignorées partent, une page prioritaire reste tant qu’elle n’est pas ignorée elle-même', async () => {
  const data = await visit(shop)
  const found = linking(data, google(data, { '/papier': 900 }))
  const after = (...targets: Target[]) =>
    sorted(found, targets.reduce(ignore, untouched).ignored, origin)
  const target = origin + '/papier'
  const chairs = { code: ideaCode, url: origin + '/chaises', target }
  assert.deepEqual(brief(after()), brief(found))
  assert.deepEqual(brief(after(chairs)), ['/lampes → /papier : papier japonais'])
  const none = after(chairs, { code: ideaCode, url: origin + '/lampes', target })
  assert.deepEqual([none.targets.length, none.targets[0].ideas], [1, []])
  assert.deepEqual(after({ code: ideaCode, target }).targets, [])
  // Une page ou un dossier ignoré en entier ne donne ni ne reçoit d’idée.
  assert.deepEqual(after({ url: target }).targets, [])
  assert.deepEqual(after({ path: '/pap*' }).targets, [])
  assert.deepEqual(brief(after({ path: '/chaises' })), ['/lampes → /papier : papier japonais'])
  // Un contrôle de l’audit ignoré ne touche pas aux idées, et l’inverse.
  assert.deepEqual(brief(after({ code: 'broken_link', target })), brief(found))
  // Ne plus relier une page ne l’empêche pas d’en citer une autre.
  assert.deepEqual(brief(after({ code: ideaCode, target: origin + '/chaises' })), brief(found))
  assert.equal(linking(data).targets.length, 1, 'L’audit ne change pas')
})

test('Aucune ponctuation d’un titre hostile ne sort de l’analyse', async () => {
  const h1 = '=SUM+papier) &lt;img onerror="japonais&gt; [tendu](javascript:clair) `main` *or*'
  const data = await visit({
    ...shop,
    '/papier': page(h1, 'Une matière.', { links: menu, title: 'Papier' }),
    '/chaises': page(
      'Chaises en frêne',
      'Sum papier img onerror japonais tendu javascript clair main.',
    ),
    '/tables': page('Tables basses', 'Un papier img onerror japonais tendu javascript.'),
  })
  assert.deepEqual(brief(linking(data)), [
    '/chaises → /papier : SUM papier img onerror japonais tendu javascript clair main',
  ])
})

test('La place d’une page suit les liens qu’elle reçoit, à égalité quand rien ne les distingue', async () => {
  const site: Site = {
    '/': page('Atelier fictif', 'Rien.', { links: ['/a', '/b', '/c'] }),
    '/a': page('Rubrique alpha', 'Rien à voir avec la rubrique beta ni la rubrique gamma.', {
      links: ['/'],
    }),
    '/b': page('Rubrique beta', 'Rien à voir avec la rubrique gamma.', { links: ['/', '/a'] }),
    '/c': page('Rubrique gamma', 'Rien à voir avec la rubrique beta.', { links: ['/', '/a'] }),
  }
  const { targets } = linking(await visit(site))
  assert.deepEqual(
    targets.map(({ url, rank, incoming }) => [url.slice(origin.length), rank, incoming]),
    [
      ['/b', 3, 1],
      ['/c', 3, 1],
    ],
  )
})

test('Un ticket et un tableau donnent les mots à relier, sans aucun paramètre d’adresse', async () => {
  const data = await visit({
    ...shop,
    '/': page('Atelier fictif', 'Des meubles.', { links: [...all, '/papier?jeton=SECRET-FICTIF'] }),
    '/papier': { status: 404 },
    '/papier?jeton=SECRET-FICTIF': page('Le papier japonais', 'Une matière claire.', { links: menu }),
  })
  const created = '2026-12-29T12:00:00.000Z'
  const { targets } = linking(data)
  assert.equal(
    linkTicket(targets[0], { ...data, created }),
    `# Liens internes à ajouter

- Site · https://exemple.test/
- Audit · 29 décembre 2026
- Gravité · Information, 2 pages

## À faire

Dans chaque page ci-dessous, faire un lien vers https://exemple.test/papier?… depuis les mots cités.

## Pages concernées

- https://exemple.test/chaises → https://exemple.test/papier?… · « papier japonais », cité 2 fois
- https://exemple.test/lampes → https://exemple.test/papier?… · « papier japonais »

Les paramètres de ces adresses sont masqués.

## Vérifier

Relancer le crawl. Ces liens ne doivent plus figurer dans « Liens à ajouter ».
`,
  )
  const cells = linkTable(targets)
    .split('\n')
    .map((line) => line.split('\t'))
  assert.deepEqual(cells, [
    ['Page à relier', 'Page qui la cite', 'Mots', 'Fois', 'Liens entrants', 'Impressions Google'],
    [origin + '/papier?…', origin + '/chaises', 'papier japonais', '2', '1', ''],
    [origin + '/papier?…', origin + '/lampes', 'papier japonais', '1', '1', ''],
  ])
  // Une page prioritaire sans idée n’a rien à copier.
  assert.equal(linkTable([{ ...targets[0], ideas: [] }]).split('\n').length, 1)
})

test('Ce qui manque à l’analyse se dit en une phrase, au singulier comme au pluriel', () => {
  const notes = (ranked: number, unread: number, unsure: number, truncated = false) =>
    linkNotes({ ranked, unread, unsure }, { truncated }).map((note) => note.replace(/\s/g, ' '))
  assert.deepEqual(notes(12, 0, 0), [])
  assert.deepEqual(notes(0, 0, 0), [], 'Un site sans page à classer n’est pas un audit ancien')
  assert.deepEqual(notes(12, 12, 0, true), [
    'Crawl partiel. Les pages qui n’ont pas été lues ne comptent pas.',
    'Cet audit ne garde pas les mots des pages. Relance un crawl pour savoir lesquelles se citent.',
  ])
  assert.deepEqual(notes(12, 1, 1), [
    'Une page n’a pas gardé ses mots. Ce qu’on y cite reste inconnu.',
    'Une page a trop de liens pour que Sillage les connaisse tous. Rien n’y est proposé.',
  ])
  assert.deepEqual(notes(9000, 1200, 2), [
    '1 200 pages n’ont pas gardé leurs mots. Ce qu’on y cite reste inconnu.',
    '2 pages ont trop de liens pour que Sillage les connaisse tous. Rien n’y est proposé.',
  ])
})
