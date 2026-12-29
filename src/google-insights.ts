// Ce que disent les mesures Google une fois croisées avec l’audit. Chaque vue est un tableau, le même
// dans la fenêtre, dans un export et dans le chat. Sans ses mesures, une vue manque : une absence n’est
// pas un zéro.
import { covers, rowAt } from './google.ts'
import { outside } from './scope.ts'
import { canonicalElsewhere, sealed } from './technical-server.ts'
import type {
  GoogleAudit,
  GoogleDevice,
  GoogleIndex,
  GooglePeriod,
  GoogleQuery,
  GoogleReport,
  GoogleRow,
  GoogleView,
} from './google-types.ts'

export type GoogleKind =
  'page' | 'text' | 'count' | 'change' | 'rank' | 'share' | 'score' | 'ms' | 'cls' | 'date'
export type GoogleCell = string | number | undefined
/** Une colonne extra ne sort que dans l’export. À l’écran, le détail d’une ligne la remplace. */
export type GoogleColumn = { label: string; kind: GoogleKind; extra?: boolean }
export type GoogleLine = { id: number; row: GoogleRow; cells: GoogleCell[] }
/** Réponse de Google dont vient un tableau. Coupée, elle tait des lignes. */
export type GooglePart = GooglePeriod & { name: string; limited: boolean }
export type GoogleTable = {
  /** Chiffre de la vue, avec ce qu’il compte. */
  value: number | string
  note: string
  parts: GooglePart[]
  columns: GoogleColumn[]
  lines: GoogleLine[]
}
type Draft = Omit<GoogleTable, 'parts'>

export const googleHelp: Record<GoogleView, string> = {
  pages:
    'Les pages de l’audit avec leurs mesures. L’évolution compare les clics à ceux de la période d’avant, de même durée.',
  ai: 'Pages montrées dans les AI Overviews et le Mode IA de Google, puis sessions venues de ChatGPT, Gemini, Copilot ou d’un autre assistant. Google ne donne ni la position ni la question posée.',
  almost:
    'Requêtes de la 11e à la 20e position, avec au moins 10 impressions et aucune page du site mieux placée. Ajoute les mots absents s’ils décrivent la page.',
  ctr: 'Pages en première page de Google qui reçoivent moins de la moitié des clics habituels du site à ces positions. Relis leur titre et leur description.',
  rivals:
    'Requêtes que plusieurs pages du site se partagent. Choisis celle qui doit répondre, puis lie ou fusionne les autres. Les versions de langue sont écartées.',
  lost: 'Pages qui ont perdu au moins 10 clics et 30 % par rapport à la période d’avant.',
  gaps: 'Pages que Google montre et que le crawl n’a pas trouvées, ou avec un problème. Puis pages indexables sans impression connue.',
  health:
    'Pages mesurées à ta demande. L’indexation vient de Search Console, les scores d’un test en laboratoire et le dernier avis des vrais visiteurs de Chrome.',
}

const askSearch = 'Demande Search Console pour connaître les requêtes du site.'
/** Ce qu’il faut demander pour remplir une vue vide. */
export function googleNeeds(view: GoogleView, { gsc }: GoogleReport) {
  switch (view) {
    case 'ai':
      return 'Demande Search Console ou GA4 pour voir ce que les assistants apportent au site. Google mesure ses réponses des IA depuis le 18 mai 2026.'
    case 'lost':
      return 'Demande Search Console sur une période récente. Google garde seize mois, et la comparaison en demande deux fois la durée.'
    case 'gaps':
      return 'Demande Search Console pour comparer les pages de Google à celles du crawl.'
    case 'health':
      return 'Coche des pages dans un tableau, puis demande leur vitesse ou leur indexation.'
    case 'ctr':
      return gsc?.queries
        ? 'Il faut cinq pages avec 50 impressions à des positions proches pour connaître le taux de clic habituel du site.'
        : askSearch
    default:
      return askSearch
  }
}

export const verdicts: Record<GoogleIndex['verdict'], string> = {
  PASS: 'Indexée',
  PARTIAL: 'Indexée avec réserve',
  NEUTRAL: 'Non indexée',
  FAIL: 'Erreur',
  VERDICT_UNSPECIFIED: 'Inconnue',
}
/** Autres codes de l’inspection d’URL. */
export const inspectionStates: Record<string, string> = {
  ALLOWED: 'Autorisée',
  DISALLOWED: 'Refusée',
  INDEXING_ALLOWED: 'Autorisée',
  BLOCKED_BY_META_TAG: 'Refusée par une balise noindex',
  BLOCKED_BY_HTTP_HEADER: 'Refusée par l’en-tête X-Robots-Tag',
  SUCCESSFUL: 'Réussie',
  SOFT_404: 'Page vide ou introuvable, sans code d’erreur',
  BLOCKED_ROBOTS_TXT: 'Refusée par robots.txt',
  NOT_FOUND: 'HTTP 404',
  ACCESS_DENIED: 'HTTP 401',
  ACCESS_FORBIDDEN: 'HTTP 403',
  BLOCKED_4XX: 'Autre erreur HTTP 4xx',
  SERVER_ERROR: 'Erreur HTTP 5xx',
  REDIRECT_ERROR: 'Erreur de redirection',
  INTERNAL_CRAWL_ERROR: 'Erreur interne de Google',
  INVALID_URL: 'Adresse invalide',
}

type Audited = GoogleAudit['pages'][number]
type Item = { row: GoogleRow }
type Read<T> = (item: T) => GoogleCell | null
type Column<T> = [label: string, kind: GoogleKind, read: Read<T>, extra?: true]
type Search = GoogleReport['gsc']

function table<T extends Item>(
  items: T[],
  note: string,
  columns: Column<T>[],
  value: GoogleTable['value'] = items.length,
): Draft {
  return {
    value,
    note,
    columns: columns.map(([label, kind, , extra]) => ({ label, kind, extra })),
    lines: items.map((item, id) => ({
      id,
      row: item.row,
      cells: columns.map(([, , read]) => read(item) ?? undefined),
    })),
  }
}
const address: Column<Item> = ['Page', 'page', ({ row }) => row.url]

const sum = <T>(items: T[], read: (item: T) => number | undefined) =>
  items.reduce((total, item) => total + (read(item) ?? 0), 0)

/** Du plus grand au plus petit, les absents à la fin. */
function largest<T>(...reads: ((item: T) => number | undefined)[]) {
  return (a: T, b: T) => {
    for (const read of reads) {
      const gap = (read(b) ?? -1) - (read(a) ?? -1)
      if (gap) return gap
    }
    return 0
  }
}
const nouns = (n: number, word: string) => word + (n > 1 ? 's' : '')
const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n)

/** Clics d’avant, puis de maintenant. Une page absente d’une réponse entière n’en a reçu aucun. */
function clicksOf({ clicks, before }: GoogleRow, gsc: Search) {
  if (!gsc?.before || (clicks === undefined && !before)) return
  const then = before?.clicks ?? (gsc.before.limited ? undefined : 0)
  const now = clicks ?? (gsc.limited ? undefined : 0)
  return then === undefined || now === undefined ? undefined : ([then, now] as const)
}

function pages(_: GoogleAudit, { rows, gsc }: GoogleReport) {
  const change = (row: GoogleRow) => {
    const pair = clicksOf(row, gsc)
    return pair && pair[1] - pair[0]
  }
  const pairs = rows.map((row) => clicksOf(row, gsc)).filter((pair) => pair !== undefined)
  const then = sum(pairs, ([before]) => before)
  const percent = then ? Math.round((100 * (sum(pairs, ([, now]) => now) - then)) / then) : undefined
  const clicks = sum(rows, (row) => row.clicks)
  return table(
    rows
      .map((row) => ({ row }))
      .sort(
        largest(
          ({ row }) => row.clicks,
          ({ row }) => row.impressions,
          ({ row }) => row.sessions,
        ),
      ),
    gsc
      ? nouns(clicks, 'clic') + (percent === undefined ? '' : ` · ${signed(percent)} %`)
      : nouns(rows.length, 'page'),
    [
      address,
      ['HTTP', 'count', ({ row }) => row.status],
      ['Clics', 'count', ({ row }) => row.clicks],
      ['Évolution', 'change', ({ row }) => change(row)],
      ['Impressions', 'count', ({ row }) => row.impressions],
      ['Position', 'rank', ({ row }) => row.position],
      ['Sessions', 'count', ({ row }) => row.sessions],
    ],
    gsc ? clicks : rows.length,
  )
}

function ai(_: GoogleAudit, { rows, outside, gsc, ga4 }: GoogleReport) {
  if (!gsc?.ai && !ga4?.assistants) return
  const visits = (row: GoogleRow) => row.assistants && sum(row.assistants, (visit) => visit.sessions)
  const items = [...rows, ...outside]
    .filter((row) => row.ai || row.assistants)
    .map((row) => ({ row }))
    .sort(
      largest(
        ({ row }) => row.ai?.impressions,
        ({ row }) => visits(row),
      ),
    )
  const sessions = ga4?.assistants && sum(ga4.assistants.visits, (visit) => visit.sessions)
  const shown = gsc?.ai && sum(items, ({ row }) => row.ai?.impressions)
  // Les deux mesures ne se divisent que sur la même période.
  const comparable = gsc?.ai?.start === gsc?.start
  return table(
    items,
    shown === undefined
      ? nouns(sessions ?? 0, 'session') + ' d’assistants'
      : nouns(shown, 'impression') +
          (sessions === undefined ? '' : ` · ${sessions} ${nouns(sessions, 'session')}`),
    [
      address,
      ['Impressions', 'count', ({ row }) => row.ai?.impressions],
      ['Clics', 'count', ({ row }) => row.ai?.clicks],
      [
        'Part des impressions',
        'share',
        ({ row }) =>
          comparable && row.ai && row.impressions ? row.ai.impressions / row.impressions : undefined,
      ],
      ['Sessions d’assistants', 'count', ({ row }) => visits(row)],
      [
        'Assistants',
        'text',
        ({ row }) => row.assistants?.map((v) => `${v.source} ${v.sessions}`).join(' · '),
      ],
    ],
    shown ?? sessions,
  )
}

// Mots trop courants pour manquer à un titre.
const common = new Set(
  'aux avec comment dans des elle est les leur mais nos notre par pas plus pour que quel quelle quels quelles qui quoi sans ses son sont sur une vos votre and are can does for from how the what where which with you your'.split(
    ' ',
  ),
)
const wordsOf = (text: string) => text.match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []
/** Sans accent ni marque de pluriel. */
const stem = (word: string) =>
  word
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/(?<=.{3})[sx]$/, '')

/** Mots de la requête absents du titre et du H1. Inconnus sans page lue ou sans espace entre les mots. */
function missingWords(query: string, page?: Audited) {
  if (page?.status !== 200 || page.error) return
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(query)) return
  const present = new Set(wordsOf([page.title, ...page.h1].join(' ')).map(stem))
  const missing = wordsOf(query).filter(
    (word) => !common.has(word.toLowerCase()) && !present.has(stem(word)),
  )
  return [...new Set(missing)].join(', ') || 'Aucun'
}

const queryStats: Column<GoogleQuery & Item>[] = [
  ['Position', 'rank', (item) => item.position],
  ['Impressions', 'count', (item) => item.impressions],
  ['Clics', 'count', (item) => item.clicks],
]

function almost(data: GoogleAudit, report: GoogleReport) {
  if (!report.gsc?.queries) return
  // La page la mieux placée décide. Une seule impression à un bon rang ne compte pas.
  const best = new Map<string, GoogleQuery>()
  for (const item of report.queries) {
    const other = best.get(item.query)
    if (item.impressions >= 10 && !(other && other.position <= item.position))
      best.set(item.query, item)
  }
  const items = [...best.values()]
    .filter(({ position }) => position > 10 && position <= 20)
    .map((item) => ({ ...item, row: rowAt(report, item.page) }))
    .sort(largest((item) => item.impressions))
  return table(items, nouns(items.length, 'requête'), [
    ['Requête', 'text', (item) => item.query],
    address,
    ...queryStats,
    ['Absents du titre et du H1', 'text', (item) => missingWords(item.query, data.pages[item.page])],
  ])
}

// Dernière position de chaque groupe. Une position seule réunit rarement assez de pages.
const bands = [1, 2, 3, 5, 10]

function ctr(_: GoogleAudit, report: GoogleReport) {
  if (!report.gsc?.queries) return
  type Band = { clicks: number; impressions: number; places: number }
  const found = new Map<number, Band[]>()
  for (const { page, clicks, impressions, position } of report.queries) {
    const band = bands.findIndex((last) => Math.round(position) <= last)
    if (band < 0) continue
    let list = found.get(page)
    if (!list) found.set(page, (list = bands.map(() => ({ clicks: 0, impressions: 0, places: 0 }))))
    list[band].clicks += clicks
    list[band].impressions += impressions
    list[band].places += impressions * position
  }
  // Taux médian des pages. Une page d’accueil, cherchée par son nom, ne le fausse pas.
  const usual = bands.map((_last, band) => {
    const rates = [...found.values()]
      .map((list) => list[band])
      .filter(({ impressions }) => impressions >= 50)
      .map(({ clicks, impressions }) => clicks / impressions)
      .sort((a, b) => a - b)
    const middle = rates.length / 2
    return rates.length < 5 ? undefined : (rates[Math.ceil(middle) - 1] + rates[Math.floor(middle)]) / 2
  })
  if (usual.every((rate) => rate === undefined)) return
  const items = [...found].flatMap(([page, list]) => {
    const known = list.flatMap((band, i) => (usual[i] === undefined ? [] : { ...band, rate: usual[i] }))
    const clicks = sum(known, (band) => band.clicks)
    const impressions = sum(known, (band) => band.impressions)
    const expected = sum(known, (band) => band.impressions * band.rate)
    if (clicks >= expected / 2 || expected - clicks < 10) return []
    const position = sum(known, (band) => band.places) / impressions
    return { row: rowAt(report, page), clicks, impressions, expected, position }
  })
  items.sort(largest((item) => item.expected - item.clicks))
  return table(items, nouns(items.length, 'page'), [
    address,
    ['Position', 'rank', (item) => item.position],
    ['Impressions', 'count', (item) => item.impressions],
    ['Clics', 'count', (item) => item.clicks],
    ['Taux de clic', 'share', (item) => item.clicks / item.impressions],
    ['Taux habituel', 'share', (item) => item.expected / item.impressions],
    ['Clics en moins', 'count', (item) => Math.round(item.expected - item.clicks)],
  ])
}

// Codes de langue ou de pays, au début d’un chemin ou d’un domaine.
const languages = new Set(
  'ar be bg br ca ch cn cs cz da de dk el en es et fi fr gb gr he hi hr hu id ie it ja jp ko kr lt lu lv mx nb nl no pl pt ro ru se sk sl sr sv th tr tw ua uk us vi zh'.split(
    ' ',
  ),
)
function languageOf(address: string) {
  const { hostname, pathname } = new URL(address)
  const parts = [hostname.split('.')[0], pathname.split('/')[1]].map((part) => part.toLowerCase())
  const code = (part: string) =>
    /^[a-z]{2}(?:[-_][a-z]{2})?$/.test(part) && languages.has(part.slice(0, 2))
  return parts.find(code) ?? ''
}

function rivals(_: GoogleAudit, report: GoogleReport) {
  if (!report.gsc?.queries) return
  type Rival = GoogleQuery & Item & { share: number }
  const queries = new Map<string, GoogleQuery[]>()
  for (const item of report.queries) {
    const list = queries.get(item.query)
    if (list) list.push(item)
    else queries.set(item.query, [item])
  }
  const groups: Rival[][] = []
  for (const list of queries.values()) {
    if (list.length < 2) continue
    const total = sum(list, (item) => item.impressions)
    const versions = new Map<string, Rival[]>()
    for (const item of list) {
      const share = item.impressions / total
      if (item.impressions < 10 || share < 0.2) continue
      const row = rowAt(report, item.page)
      const language = languageOf(row.url)
      versions.set(language, [...(versions.get(language) ?? []), { ...item, row, share }])
    }
    // Déjà première, une page n’a rien à gagner. Google montre souvent les autres sous elle.
    for (const group of versions.values())
      if (group.length > 1 && Math.min(...group.map((item) => item.position)) > 1.5)
        groups.push(group.sort(largest((item) => item.impressions)))
  }
  groups.sort(largest((group) => sum(group, (item) => item.impressions)))
  return table(
    groups.flat(),
    nouns(groups.length, 'requête'),
    [
      ['Requête', 'text', (item) => item.query],
      address,
      ...queryStats,
      ['Part des impressions', 'share', (item) => item.share],
    ],
    groups.length,
  )
}

/** Ce qui peut cacher une page du crawl à Google. */
function obstacles(data: GoogleAudit) {
  const elsewhere = canonicalElsewhere(data)
  // Une préproduction entière en noindex ne dit rien du site en ligne.
  const closed = sealed(data)
  return (page?: Audited) => {
    if (!page) return
    if (page.error === 'robots') return 'Refusée par robots.txt'
    if (page.error || page.status === null) return 'Non lue par le crawl'
    if (page.status >= 400) return 'Répond HTTP ' + page.status
    if (page.status >= 300) return 'Redirigée'
    if (page.noindex && !closed) return 'En noindex'
    if (elsewhere(page)) return 'Canonique vers une autre page'
  }
}

function lost(data: GoogleAudit, { rows, outside, gsc }: GoogleReport) {
  if (!gsc?.before) return
  const obstacle = obstacles(data)
  const items = [...rows, ...outside].flatMap((row) => {
    const { before, position, impressions } = row
    const [then, now] = clicksOf(row, gsc) ?? [0, 0]
    if (!before || then - now < 10 || now > then * 0.7) return []
    const reason =
      obstacle(data.pages[row.page]) ??
      (!impressions || position === undefined
        ? 'N’apparaît plus'
        : position - before.position >= 1
          ? 'Position en recul'
          : impressions <= before.impressions * 0.7
            ? 'Moins d’affichages'
            : 'Moins de clics par affichage')
    return { row, before, then, now, reason }
  })
  items.sort(largest((item) => item.then - item.now))
  return table(items, nouns(items.length, 'page'), [
    address,
    ['Clics avant', 'count', (item) => item.then],
    ['Clics', 'count', (item) => item.now],
    ['Écart', 'change', (item) => item.now - item.then],
    ['Position avant', 'rank', (item) => item.before.position],
    ['Position', 'rank', ({ row }) => row.position],
    ['Ce qui a changé', 'text', (item) => item.reason],
  ])
}

/** Pourquoi le crawl n’a pas trouvé une adresse que Google montre. */
function strangers(data: GoogleAudit) {
  const host = (url: URL) => url.hostname.replace(/^www\./, '')
  const form = (url: URL) => host(url) + url.pathname.toLowerCase().replace(/\/(?:index\.\w+)?$/, '')
  const forms = new Set(data.pages.map((page) => form(new URL(page.url))))
  const home = host(new URL(data.seed))
  const { origin } = new URL(data.seed)
  const away = outside(data)
  return (address: string) => {
    const url = new URL(address)
    if (forms.has(form(url)))
      return url.search ? 'Variante avec paramètres' : 'Autre forme de l’adresse'
    if (host(url) !== home) return 'Autre sous-domaine'
    if (away(origin + url.pathname + url.search)) return 'Laissée de côté par ce crawl'
    return data.truncated ? 'Absente de ce crawl partiel' : 'Jamais trouvée par le crawl'
  }
}

function gaps(data: GoogleAudit, { rows, outside, gsc }: GoogleReport) {
  if (!gsc) return
  const obstacle = obstacles(data)
  const stranger = strangers(data)
  const shown = [
    ...rows.map((row) => ({ row, reason: obstacle(data.pages[row.page]) })),
    ...outside.map((row) => ({ row, reason: stranger(row.url) })),
  ]
    .flatMap(({ row, reason }) => (reason && row.impressions ? { row, reason } : []))
    .sort(
      largest(
        ({ row }) => row.clicks,
        ({ row }) => row.impressions,
      ),
    )
  // Une réponse coupée tait les pages les moins vues.
  const silent = gsc.limited
    ? []
    : rows.filter((row) => {
        const page = data.pages[row.page]
        return (
          !row.impressions &&
          /html/i.test(page.contentType) &&
          !obstacle(page) &&
          covers(gsc.property, new URL(row.url))
        )
      })
  return table(
    [...shown, ...silent.map((row) => ({ row, reason: 'Sans impression connue' }))],
    nouns(shown.length, 'page') + (silent.length ? ` · ${silent.length} sans impression` : ''),
    [
      address,
      ['Écart', 'text', (item) => item.reason],
      ['Clics', 'count', ({ row }) => row.clicks],
      ['Impressions', 'count', ({ row }) => row.impressions],
      ['Position', 'rank', ({ row }) => row.position],
    ],
    shown.length,
  )
}

const feelings = { FAST: 'Rapide', AVERAGE: 'Moyenne', SLOW: 'Lente' }
const feeling = ({ mobile, desktop }: GoogleRow) => {
  const field = mobile?.field ?? desktop?.field
  return field && feelings[field.category] + (field.origin ? ' · tout le site' : '')
}
const state = (code?: string) => code && inspectionStates[code]
const onDevice = (device: GoogleDevice, name: string): Column<Item>[] => [
  ['LCP ' + name, 'ms', ({ row }) => row[device]?.lcpMs, true],
  ['CLS ' + name, 'cls', ({ row }) => row[device]?.cls, true],
  ['TBT ' + name, 'ms', ({ row }) => row[device]?.tbtMs, true],
  ['LCP des visiteurs ' + name, 'ms', ({ row }) => row[device]?.field?.lcpMs, true],
  ['INP des visiteurs ' + name, 'ms', ({ row }) => row[device]?.field?.inpMs, true],
  ['CLS des visiteurs ' + name, 'cls', ({ row }) => row[device]?.field?.cls, true],
  ['Date du test ' + name, 'date', ({ row }) => row[device]?.at, true],
  ['Redirection ' + name, 'text', ({ row }) => (row[device]?.redirected ? 'Oui' : undefined), true],
]
const facts: Column<Item>[] = [
  ['Lecture par Google', 'text', ({ row }) => state(row.index?.fetch), true],
  ['Accès selon robots.txt', 'text', ({ row }) => state(row.index?.robots), true],
  ['Indexation selon la page', 'text', ({ row }) => state(row.index?.indexing), true],
  ['Canonique retenue par Google', 'text', ({ row }) => row.index?.canonical, true],
  ['Indexation vérifiée le', 'date', ({ row }) => row.index?.at, true],
  ...onDevice('mobile', 'mobile'),
  ...onDevice('desktop', 'bureau'),
]

function health(_: GoogleAudit, { rows, outside }: GoogleReport) {
  const items = [...rows, ...outside]
    .filter((row) => row.index || row.mobile || row.desktop)
    .map((row) => ({ row }))
  if (!items.length) return
  const inspected = items.flatMap(({ row }) => row.index ?? [])
  const indexed = inspected.filter(({ verdict }) => verdict === 'PASS' || verdict === 'PARTIAL')
  return table(
    items,
    inspected.length
      ? 'pages indexées'
      : `${nouns(items.length, 'page')} ${nouns(items.length, 'mesurée')}`,
    [
      address,
      [
        'Indexation',
        'text',
        ({ row: { index } }) =>
          index && [verdicts[index.verdict], index.coverage].filter(Boolean).join(' · '),
      ],
      ['Vue par Google', 'date', ({ row }) => row.index?.crawledAt],
      ['Mobile', 'score', ({ row }) => row.mobile?.score],
      ['Bureau', 'score', ({ row }) => row.desktop?.score],
      ['Visiteurs', 'text', ({ row }) => feeling(row)],
      ...facts,
    ],
    inspected.length ? `${indexed.length} / ${inspected.length}` : items.length,
  )
}

const views: Record<GoogleView, (data: GoogleAudit, report: GoogleReport) => Draft | undefined> = {
  pages,
  ai,
  almost,
  ctr,
  rivals,
  lost,
  gaps,
  health,
}

/** Search Console et GA4 ne portent pas toujours sur les mêmes dates. */
function partsOf(view: GoogleView, { gsc, ga4 }: GoogleReport): GooglePart[] {
  const part = (name: string, source?: GooglePeriod & { limited: boolean }) =>
    source ? [{ name, start: source.start, end: source.end, limited: source.limited }] : []
  const now = part('Search Console', gsc)
  const before = part('Période d’avant', gsc?.before)
  switch (view) {
    case 'pages':
      return [...now, ...before, ...part('GA4', ga4)]
    case 'ai':
      return [
        ...part('Réponses des IA', gsc?.ai),
        ...part('GA4', ga4?.assistants && { ...ga4, limited: ga4.assistants.limited }),
      ]
    case 'lost':
      return [...now, ...before]
    case 'gaps':
      return now
    // Chaque ligne y porte ses propres dates.
    case 'health':
      return []
    // Une requête se perd aussi avec sa page, si la liste des pages est coupée.
    default:
      return part('Search Console', gsc && { ...gsc, limited: gsc.limited || !!gsc.queries?.limited })
  }
}

/** Tableau d’une vue, dans son ordre habituel. Absent si ses mesures manquent. */
export function googleTable(
  data: GoogleAudit,
  report: GoogleReport,
  view: GoogleView,
): GoogleTable | undefined {
  const table = views[view](data, report)
  return table && { ...table, parts: partsOf(view, report) }
}
export const isLimited = ({ parts }: GoogleTable) => parts.some(({ limited }) => limited)

/** Autres mesures connues d’une page. */
export const googleFacts = (row: GoogleRow) =>
  facts.flatMap(([label, kind, read]) => {
    const value = read({ row })
    return value === undefined || value === null ? [] : { label, kind, value }
  })
