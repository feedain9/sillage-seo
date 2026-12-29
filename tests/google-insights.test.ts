import assert from 'node:assert/strict'
import test from 'node:test'
import { demo } from '../src/demo.ts'
import { describeGoogle, googleLocalAnswer } from '../src/google-chat.ts'
import { demoGoogleReport } from '../src/google-demo.ts'
import { googleCsv, googleJson } from '../src/google-export.ts'
import { googleFacts, googleNeeds, googleTable } from '../src/google-insights.ts'
import { emptyGoogleReport, googlePeriod, googleViews } from '../src/google.ts'
import type {
  GoogleAudit,
  GoogleIndex,
  GoogleLab,
  GoogleReport,
  GoogleRow,
  GoogleView,
} from '../src/google-types.ts'

const seed = 'https://atelier.example.org/'
type Page = GoogleAudit['pages'][number]
const page = (path: string, more: Partial<Page> = {}): Page => ({
  url: URL.parse(path, seed)!.href,
  status: 200,
  error: '',
  contentType: 'text/html',
  title: '',
  h1: [],
  noindex: false,
  canonical: '',
  redirect: '',
  ...more,
})
const site = (pages: Page[], more: Partial<GoogleAudit> = {}): GoogleAudit => ({
  seed,
  truncated: false,
  pages,
  ...more,
})

const period = { start: '2026-11-01', end: '2026-11-28', limited: false }
const search = { ...period, property: seed, received: 0, matched: 0 }
const whole = { ...search, before: period, ai: period, queries: { limited: false } }
const stats = (clicks: number, impressions: number, position: number) => ({
  clicks,
  impressions,
  position,
})
type Asked = [page: number, query: string, impressions: number, position: number, clicks?: number]
type Measures = {
  rows?: Partial<GoogleRow>[]
  outside?: ({ url: string } & Partial<GoogleRow>)[]
  queries?: Asked[]
} & Partial<Pick<GoogleReport, 'gsc' | 'ga4'>>
function measured(data: GoogleAudit, measures: Measures): GoogleReport {
  const { rows = [], outside = [], queries = [], gsc = whole, ga4 } = measures
  const report = emptyGoogleReport(data)
  return {
    ...report,
    rows: report.rows.map((row, i) => ({ ...row, ...rows[i] })),
    outside: outside.map((row, i) => ({ page: -1 - i, status: null, ...row })),
    queries: queries.map(([page, query, impressions, position, clicks = 0]) => ({
      ...{ page, query, impressions, position, clicks },
    })),
    gsc,
    ga4,
  }
}
/** Tableau d’une vue, avec une ligne par objet et ses colonnes par leur nom. */
function read(data: GoogleAudit, measures: Measures, view: GoogleView) {
  const table = googleTable(data, measured(data, measures), view)
  if (!table) return
  const lines = table.lines.map(({ row, cells }) => ({
    path: row.url.replace(seed, '/'),
    ...Object.fromEntries(table.columns.map(({ label }, i) => [label, cells[i]])),
  }))
  return { value: table.value, note: table.note, lines: lines as Record<string, unknown>[] }
}

test('une vue sans ses mesures est inconnue et dit quoi demander', () => {
  const data = site([page('')])
  const { gsc: _, ...empty } = measured(data, {})
  for (const view of Object.keys(googleViews) as GoogleView[]) {
    const { value, note } = googleTable(data, empty, view) ?? {}
    // Les pages du crawl s’affichent toujours. Sans clics, la vue compte les pages.
    assert.deepEqual([value, note], view === 'pages' ? [1, 'page'] : [undefined, undefined], view)
    assert.match(googleNeeds(view, empty), /Demande Search Console|Coche des pages/, view)
  }
  // Search Console seule, sans la période d’avant, les réponses des IA ni les requêtes.
  const partial = measured(data, { gsc: search })
  for (const view of ['ai', 'almost', 'ctr', 'rivals', 'lost'] as const)
    assert.equal(googleTable(data, partial, view), undefined, view)
  assert.equal(googleTable(data, partial, 'gaps')?.value, 0)
})

test('l’évolution compare deux périodes entières et ne devine pas une page absente', () => {
  const data = site([page(''), page('gagne'), page('nouvelle'), page('partie'), page('jamais')])
  const rows = [
    { ...stats(50, 500, 3), before: stats(100, 600, 3) },
    { ...stats(30, 300, 5), before: stats(20, 300, 5) },
    stats(20, 200, 6),
    { before: stats(80, 900, 2) },
  ]
  const table = read(data, { rows }, 'pages')!
  assert.deepEqual([table.value, table.note], [100, 'clics · −50 %'])
  assert.deepEqual(
    table.lines.map((line) => [line.path, line['Évolution']]),
    [
      ['/', -50],
      ['/gagne', 10],
      ['/nouvelle', 20],
      ['/partie', -80],
      ['/jamais', undefined],
    ],
  )
  // Une réponse coupée tait les pages les moins vues. Leur absence ne vaut plus zéro.
  const limited = (part: 'now' | 'before') => ({
    ...whole,
    limited: part === 'now',
    before: { ...period, limited: part === 'before' },
  })
  const change = (gsc: GoogleReport['gsc']) =>
    read(data, { rows, gsc }, 'pages')!.lines.map((line) => line['Évolution'])
  assert.deepEqual(change(limited('before')), [-50, 10, undefined, -80, undefined])
  assert.deepEqual(change(limited('now')), [-50, 10, 20, undefined, undefined])
})

test('les réponses des IA additionnent Google et les assistants sans mélanger deux périodes', () => {
  const data = site([page(''), page('guide'), page('autre')])
  const chat = [{ source: 'ChatGPT', sessions: 6 }]
  const rows = [
    { ...stats(10, 200, 4), ai: { clicks: 1, impressions: 50 } },
    { ...stats(9, 100, 4), ai: { clicks: 0, impressions: 80 }, assistants: chat },
  ]
  const ga4 = { ...search, assistants: { visits: chat, limited: false } }
  const table = read(data, { rows, ga4 }, 'ai')!
  assert.deepEqual([table.value, table.note], [130, 'impressions · 6 sessions'])
  assert.deepEqual(
    table.lines.map((line) => [line.path, line['Part des impressions'], line.Assistants]),
    [
      ['/guide', 0.8, 'ChatGPT 6'],
      ['/', 0.25, undefined],
    ],
  )
  // Google mesure ses réponses depuis le 18 mai 2026. Une période plus longue ne se compare pas.
  const short = { ...whole, ai: { ...period, start: '2026-11-10' } }
  const shares = read(data, { rows, gsc: short }, 'ai')!.lines
  assert.ok(shares.every((line) => line['Part des impressions'] === undefined))
  // GA4 seul suffit, et un zéro reçu reste un zéro.
  const alone = measured(data, { rows: [{}, { assistants: chat }], ga4 })
  delete alone.gsc
  assert.equal(googleTable(data, alone, 'ai')?.note, 'sessions d’assistants')
  const none = read(data, {}, 'ai')!
  assert.deepEqual([none.value, none.lines.length], [0, 0])
})

test('presque en première page garde la meilleure page et cite les mots absents', () => {
  const data = site([
    page('tables', { title: 'Tables en chêne', h1: ['Nos tables'] }),
    page('bancs', { title: 'Bancs' }),
    page('perdue', { status: 404, title: 'Introuvable' }),
  ])
  const queries: Asked[] = [
    [0, 'table chene massif', 90, 12.4],
    [0, 'tables', 80, 11],
    // Première page, au-delà de la deuxième, et trop peu montrée.
    [0, 'table basse', 300, 10],
    [0, 'table ronde', 300, 20.1],
    [0, 'table pliante', 9, 14],
    // Une autre page fait mieux.
    [0, 'banc long', 200, 15],
    [1, 'banc long', 60, 6.2],
    // Une seule impression bien placée ne prouve rien.
    [0, 'banc rond', 70, 13],
    [1, 'banc rond', 1, 2],
    [2, 'table perdue', 40, 18],
    [1, '木のベンチ', 30, 17],
  ]
  const { value, lines } = read(data, { queries }, 'almost')!
  assert.equal(value, 5)
  assert.deepEqual(
    lines.map((line) => [line['Requête'], line['Absents du titre et du H1']]),
    [
      ['table chene massif', 'massif'],
      ['tables', 'Aucun'],
      ['banc rond', 'banc, rond'],
      // Une page non lue ou une langue sans espaces ne permettent pas de le dire.
      ['table perdue', undefined],
      ['木のベンチ', undefined],
    ],
  )
})

test('peu cliquées compare au taux habituel du site, sans se laisser fausser par la marque', () => {
  const names = ['', 'a', 'b', 'c', 'd', 'e', 'terne']
  const data = site(names.map((name) => page(name)))
  // Cinq pages ordinaires à 10 %, une page d’accueil cherchée par son nom, une page que personne n’ouvre.
  const queries: Asked[] = [
    [0, 'atelier', 1000, 1.4, 600],
    ...[1, 2, 3, 4, 5].map((n): Asked => [n, 'sujet ' + n, 400, 4.2, 40]),
    [6, 'sujet terne', 500, 4.8, 8],
  ]
  const { value, lines } = read(data, { queries }, 'ctr')!
  assert.equal(value, 1)
  assert.equal(lines[0].path, '/terne')
  assert.equal(lines[0]['Clics en moins'], 42)
  assert.equal(lines[0]['Taux habituel'], 0.1)
  // La moitié des clics attendus, ou moins de dix clics d’écart, ne suffit pas.
  const almost = queries.with(6, [6, 'sujet terne', 500, 4.8, 25])
  assert.equal(read(data, { queries: almost }, 'ctr')!.value, 0)
  const small = queries.with(6, [6, 'sujet terne', 90, 4.8, 0])
  assert.equal(read(data, { queries: small }, 'ctr')!.value, 0)
  // Avec quatre pages à ces positions, le taux habituel reste inconnu.
  assert.equal(read(data, { queries: queries.slice(3) }, 'ctr'), undefined)
  const report = measured(data, { queries: queries.slice(3) })
  assert.match(googleNeeds('ctr', report), /cinq pages/)
})

test('en concurrence écarte les langues, la page déjà première et les miettes', () => {
  const data = site(['guide', 'conseils', 'en/guide', 'blog', 'fr-be/guide'].map((path) => page(path)))
  const queries: Asked[] = [
    [0, 'choisir un bois', 60, 8],
    [1, 'choisir un bois', 40, 9],
    // La même page dans une autre langue n’est pas une rivale.
    [0, 'atelier oak', 50, 5],
    [2, 'atelier oak', 50, 6],
    [4, 'atelier oak', 50, 6],
    // Google montre souvent d’autres pages sous la première.
    [0, 'atelier', 500, 1.1],
    [1, 'atelier', 400, 3],
    // Moins d’un cinquième des impressions, ou moins de dix.
    [0, 'bois clair', 90, 5],
    [3, 'bois clair', 10, 9],
    [0, 'bois brut', 9, 5],
    [1, 'bois brut', 9, 9],
  ]
  const { value, note, lines } = read(data, { queries }, 'rivals')!
  assert.deepEqual([value, note], [1, 'requête'])
  assert.deepEqual(
    lines.map((line) => [line['Requête'], line.path, line['Part des impressions']]),
    [
      ['choisir un bois', '/guide', 0.6],
      ['choisir un bois', '/conseils', 0.4],
    ],
  )
})

test('en perte donne d’abord la raison lue dans le crawl, puis celle de Google', () => {
  const before = stats(100, 1000, 4)
  const cases: [string, Partial<Page>, Partial<GoogleRow>, string | undefined][] = [
    ['morte', { status: 404 }, stats(5, 90, 9), 'Répond HTTP 404'],
    ['deplacee', { status: 301 }, stats(5, 90, 9), 'Redirigée'],
    ['fermee', { status: null, error: 'robots' }, stats(5, 90, 9), 'Refusée par robots.txt'],
    ['lente', { status: null, error: 'délai dépassé' }, stats(5, 90, 9), 'Non lue par le crawl'],
    ['noindex', { noindex: true }, stats(5, 90, 9), 'En noindex'],
    ['copie', { canonical: seed }, stats(5, 90, 9), 'Canonique vers une autre page'],
    ['absente', {}, {}, 'N’apparaît plus'],
    ['recule', {}, stats(40, 800, 5), 'Position en recul'],
    ['rare', {}, stats(40, 700, 4.9), 'Moins d’affichages'],
    ['terne', {}, stats(40, 950, 4), 'Moins de clics par affichage'],
    // Neuf clics, ou moins de trois sur dix, restent dans le bruit.
    ['stable', {}, stats(71, 900, 4), undefined],
  ]
  const data = site(cases.map(([path, more]) => page(path, more)))
  const rows: Partial<GoogleRow>[] = cases.map(([, , row]) => ({ ...row, before }))
  const outside = [{ url: seed + 'oubliee', before: stats(12, 90, 7) }]
  const { value, lines } = read(data, { rows, outside }, 'lost')!
  assert.equal(value, 11)
  const reasons = new Map(lines.map((line) => [line.path, line['Ce qui a changé']]))
  for (const [path, , , reason] of cases) assert.equal(reasons.get('/' + path), reason, path)
  assert.equal(reasons.get('/oubliee'), 'N’apparaît plus')
  // Neuf clics perdus sur neuf : trop peu pour conclure.
  assert.equal(read(site([page('')]), { rows: [{ before: stats(9, 90, 4) }] }, 'lost')!.value, 0)
  // Une réponse coupée ne permet pas de dire qu’une page a disparu.
  const cut = { ...whole, limited: true }
  assert.equal(read(site([page('')]), { rows: [{ before }], gsc: cut }, 'lost')!.value, 0)
})

test('les écarts disent pourquoi une page manque au crawl ou ne devrait plus se voir', () => {
  const data = site([
    page('', { title: 'Accueil' }),
    page('guide/'),
    page('morte', { status: 410 }),
    page('muette'),
    page('muette-noindex', { noindex: true }),
    page('plan.pdf', { contentType: 'application/pdf' }),
  ])
  const shown = stats(3, 60, 8)
  const rows = [shown, shown, shown]
  const strangers: [string, string][] = [
    [seed + 'jamais', 'Jamais trouvée par le crawl'],
    [seed + 'guide/?tri=prix', 'Variante avec paramètres'],
    [seed + 'Guide', 'Autre forme de l’adresse'],
    ['http://atelier.example.org/guide/', 'Autre forme de l’adresse'],
    [seed + 'index.html', 'Autre forme de l’adresse'],
    ['https://blog.atelier.example.org/', 'Autre sous-domaine'],
  ]
  const outside = strangers.map(([url]) => ({ url, ...shown }))
  const { value, note, lines } = read(data, { rows, outside }, 'gaps')!
  assert.deepEqual([value, note], [7, 'pages · 1 sans impression'])
  const reasons = new Map(lines.map((line) => [line.path, line['Écart']]))
  for (const [url, reason] of strangers) assert.equal(reasons.get(url.replace(seed, '/')), reason, url)
  assert.equal(reasons.get('/morte'), 'Répond HTTP 410')
  assert.equal(lines.at(-1)!.path, '/muette')
  assert.equal(reasons.size, 8)
  // Un crawl partiel a pu manquer le lien.
  const partial = read({ ...data, truncated: true }, { rows, outside }, 'gaps')!
  assert.ok(partial.lines.some((line) => line['Écart'] === 'Absente de ce crawl partiel'))
  // Celle que la personne a écartée ne manque pas au crawl. Une autre forme se reconnaît toujours.
  const scope = { exclude: ['/jamais', '/guide'] }
  const chosen = read({ ...data, scope }, { rows, outside }, 'gaps')!.lines
  assert.deepEqual(
    chosen.filter((line) => line['Écart'] === 'Laissée de côté par ce crawl').map((line) => line.path),
    ['/jamais'],
  )
  // Le crawl s’est arrêté avant la fin de sa liste. Elle contenait peut-être cette page.
  const away = (list: number) =>
    read({ ...data, scope: { list } }, { rows, outside }, 'gaps')!.lines.find(
      (line) => line.path === '/jamais',
    )?.['Écart']
  assert.equal(away(data.pages.length - 1), 'Laissée de côté par ce crawl')
  assert.equal(away(data.pages.length), 'Jamais trouvée par le crawl')
  // Une réponse coupée, ou une propriété plus étroite que le site, ne dit rien des autres pages.
  for (const gsc of [
    { ...whole, limited: true },
    { ...whole, property: seed + 'guide/' },
  ])
    assert.equal(read(data, { rows, gsc }, 'gaps')!.note, 'page')
  // Le noindex d’une préproduction entière ne vaut pas pour le site en ligne.
  const closed = data.pages.map((item) => ({ ...item, noindex: true }))
  const server = { origin: 'http://localhost:3000', network: 'local' } as const
  const local = read(site(closed, { server }), { rows }, 'gaps')!
  assert.ok(local.lines.every((line) => line['Écart'] !== 'En noindex'))
})

test('vitesse et indexation comptent les pages indexées et gardent le détail pour la ligne', () => {
  const data = site([page(''), page('guide'), page('autre')])
  const at = '2026-12-01T09:00:00.000Z'
  const inspected = (verdict: GoogleIndex['verdict'], more: Partial<GoogleIndex> = {}) => ({
    ...{ verdict, coverage: 'Phrase de Google', at },
    ...more,
  })
  const field = { category: 'SLOW', lcpMs: 4200, inpMs: null, cls: 0.05, origin: true } as const
  const lab: GoogleLab = {
    ...{ score: 48, lcpMs: 3900, cls: 0.2, tbtMs: 400, at, redirected: true },
    field,
  }
  const rows = [
    { index: inspected('PASS', { crawledAt: at }) },
    { index: inspected('FAIL', { fetch: 'SOFT_404' }), mobile: lab },
  ]
  const { value, note, lines } = read(data, { rows }, 'health')!
  assert.deepEqual([value, note, lines.length], ['1 / 2', 'pages indexées', 2])
  assert.equal(lines[0].Indexation, 'Indexée · Phrase de Google')
  assert.equal(lines[1].Visiteurs, 'Lente · tout le site')
  assert.equal(lines[1]['Redirection mobile'], 'Oui')
  const facts = googleFacts(measured(data, { rows }).rows[1])
  assert.deepEqual(
    facts.slice(0, 2).map(({ label, value }) => [label, value]),
    [
      ['Lecture par Google', 'Page vide ou introuvable, sans code d’erreur'],
      ['Indexation vérifiée le', at],
    ],
  )
  assert.ok(!facts.some(({ label }) => label.startsWith('INP') || label.endsWith('bureau')))
  // Sans indexation demandée, la vue compte les pages mesurées.
  const speed = read(data, { rows: [{ mobile: lab }] }, 'health')!
  assert.deepEqual([speed.value, speed.note], [1, 'page mesurée'])
})

test('un export garde son tableau, sans paramètre d’URL ni formule', () => {
  const data = site([page(''), page('compte?jeton=prive')])
  const queries: Asked[] = [
    [0, '=HYPERLINK("https://pirate.example")', 60, 12],
    [1, 'table "ronde"', 50, 14.123456],
  ]
  const outside = [{ url: seed + 'liste?session=prive', ...stats(1, 20, 9) }]
  const report = measured(data, { queries, outside, gsc: { ...whole, limited: true } })
  const csv = googleCsv(data, report, 'almost')
  const [header, first, second] = csv.split('\r\n')
  const dates = '"Search Console · début","Search Console · fin"'
  assert.ok(header.startsWith(`"demo",${dates},"Requête","Page","Position",`), header)
  assert.ok(header.endsWith(',"partiel"') && first.includes(`"${period.start}","${period.end}"`))
  assert.ok(first.includes(`"'=HYPERLINK(""https://pirate.example"")"`))
  assert.ok(second.includes('"table ""ronde""","https://atelier.example.org/compte","14.1235"'))
  assert.ok(second.endsWith('"true"'))
  for (const text of [csv, googleCsv(data, report, 'gaps'), googleJson(report)])
    assert.doesNotMatch(text, /prive|"property"/)
  const json = JSON.parse(googleJson(report))
  assert.deepEqual([json.redacted, json.outside.length, json.queries.length], [true, 1, 2])
  assert.throws(() => googleCsv(data, report, 'rivals'), /Ce tableau est vide/)
  assert.throws(() => googleCsv(data, report, 'health'), /Ce tableau est vide/)
})

test('un export donne à chaque source ses propres dates', () => {
  const data = site([page('')])
  const october = { start: '2026-10-01', end: '2026-10-31' }
  const visits = [{ source: 'ChatGPT', sessions: 4 }]
  const report = measured(data, {
    rows: [{ ...stats(3, 90, 8), ai: { clicks: 0, impressions: 9 }, sessions: 40, assistants: visits }],
    gsc: {
      ...{ ...whole, start: '2026-05-01', end: '2026-05-31' },
      before: { start: '2026-03-31', end: '2026-04-30', limited: false },
      ai: { start: '2026-05-18', end: '2026-05-31', limited: false },
    },
    ga4: { ...search, ...october, assistants: { visits, limited: false } },
  })
  const dates = (view: GoogleView) => {
    const [names, values] = googleCsv(data, report, view)
      .split('\r\n')
      .map((line) => line.slice(1, -1).split('","'))
    return names.flatMap((name, i) => (/ · (?:début|fin)$/.test(name) ? [name, values[i]] : []))
  }
  const from = (name: string, start: string, end: string) => [
    ...[name + ' · début', start],
    ...[name + ' · fin', end],
  ]
  const ga4 = from('GA4', october.start, october.end)
  assert.deepEqual(dates('pages'), [
    ...from('Search Console', '2026-05-01', '2026-05-31'),
    ...from('Période d’avant', '2026-03-31', '2026-04-30'),
    ...ga4,
  ])
  assert.deepEqual(dates('ai'), [...from('Réponses des IA', '2026-05-18', '2026-05-31'), ...ga4])
})

test('le chat répond avec le tableau demandé et n’envoie que des comptes à un assistant', async () => {
  const data = await demo()
  const report = demoGoogleReport(data, googlePeriod())
  const questions: [string, GoogleView | undefined][] = [
    ['Quelles pages apparaissent dans les AI Overviews ?', 'ai'],
    ['Combien de visites viennent de ChatGPT ?', 'ai'],
    ['Quelles pages se font concurrence ?', 'rivals'],
    ['Y a-t-il de la cannibalisation ?', 'rivals'],
    ['Quelles requêtes sont presque en première page ?', 'almost'],
    ['Quelles pages ont un mauvais taux de clic ?', 'ctr'],
    ['Quelles pages ont perdu des clics ?', 'lost'],
    ['Pourquoi le trafic baisse-t-il ?', 'lost'],
    ['Quelles pages sont connues de Google mais pas du crawl ?', 'gaps'],
    ['Quelles pages ne sont pas indexées ?', 'health'],
    // Ces questions regardent l’audit, pas Google.
    ['Quelles pages sont en noindex ?', undefined],
    ['Quelles pages sont à 3 clics de profondeur ?', undefined],
    ['Quels liens sont cassés ?', undefined],
    // L’accès d’un robot se lit dans l’audit GEO.
    ['Quelles pages refusent les visites de Claude-User ?', undefined],
    ['Quelles visites de ChatGPT-User robots.txt bloque-t-il ?', undefined],
    ['Combien de visiteurs viennent de Claude ?', 'ai'],
  ]
  for (const [question, view] of questions) {
    const answer = googleLocalAnswer(data, report, question)
    assert.equal(answer?.label, view && googleViews[view], question)
    if (answer) assert.match(answer.text, /^Données fictives\. /)
  }
  // « Vues par Google » cherche ce que le crawl ignore. « Les plus vues » demande un classement.
  const views = (url: string) => report.rows.find((row) => row.url === url)?.impressions ?? 0
  for (const [question, sign] of [
    ['Quelles pages sont les plus vues par Google ?', -1],
    ['Quelles pages sont les plus vues dans Google avec une position faible ?', -1],
    ['Quelles pages ne sont pas rapides mais très vues par Google ?', -1],
    ['Parmi les pages connues de Google, lesquelles sont les plus vues ?', -1],
    ['Quelles pages sont peu vues par Google ?', 1],
    ['Quelles pages sont peu vues dans Search Console ?', 1],
    ['Quelles pages ne sont pas très vues par Google ?', 1],
  ] as const) {
    const { label, urls } = googleLocalAnswer(data, report, question)!
    assert.equal(label, 'Search Console', question)
    const shown = urls.map(views)
    assert.ok(shown.length > 1)
    assert.deepEqual(
      shown,
      shown.toSorted((a, b) => sign * (a - b)),
    )
  }
  const quiet = 'Quelles pages très vues dans Google ont le moins de sessions ?'
  assert.match(googleLocalAnswer(data, report, quiet)!.text, /par ordre croissant.* sessions\./)
  const rivals = googleLocalAnswer(data, report, 'Quelles pages se font concurrence ?')!
  assert.match(rivals.text, /D’abord « .+ »/)
  // Une page hors du crawl s’annonce, mais ne sert pas de preuve dans la fiche.
  const gaps = googleLocalAnswer(data, report, 'Quelles pages Google connaît hors du crawl ?')!
  assert.match(gaps.text, /Hors du crawl, 2 pages/)
  const outside = 'Quelles pages hors du crawl sont les plus vues par Google ?'
  assert.deepEqual(googleLocalAnswer(data, report, outside), gaps)
  const known = new Set(data.pages.map(({ url }) => url))
  assert.ok(gaps.urls.length && gaps.urls.every((url) => known.has(url)))
  // Un assistant reçoit des nombres. Ni adresse, ni requête, ni propriété.
  const summary = describeGoogle(data, report)
  assert.match(summary, /Presque en première page · \d+ requêtes\./)
  assert.match(summary, /Vitesse et indexation · \d+ \/ \d+ pages indexées\./)
  assert.doesNotMatch(summary, /https?:|maison-orme|«/)
  for (const { query } of report.queries) assert.ok(!summary.includes(query), query)
  // Rien n’a été demandé : le chat dit quoi faire.
  const unopened = googleLocalAnswer(data, undefined, 'Quelles pages ont perdu des clics ?')!
  assert.match(unopened.text, /^Ouvre les mesures Google/)
  const real = site([page('')])
  const nothing = googleLocalAnswer(
    real,
    emptyGoogleReport(real),
    'Quelles pages ont perdu des clics ?',
  )
  assert.match(nothing!.text, /^Demande Search Console/)
})
