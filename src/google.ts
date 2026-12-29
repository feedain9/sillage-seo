import type {
  GoogleAudit,
  GoogleCommand,
  GooglePeriod,
  GoogleReport,
  GoogleRequest,
  GoogleView,
} from './google-types.ts'

// Seuls les messages rédigés ici ou par le client API sortent du processus principal.
export class GoogleError extends Error {}

export const googleViews: Record<GoogleView, string> = {
  pages: 'Pages du crawl',
  ai: 'Réponses des IA',
  almost: 'Presque en première page',
  ctr: 'Peu cliquées',
  rivals: 'En concurrence',
  lost: 'En perte',
  gaps: 'Écarts avec le crawl',
  health: 'Vitesse et indexation',
}
/** Pages par demande. Search Console accepte 2 000 indexations par jour, PageSpeed prend son temps. */
export const mostInspect = 50
export const mostSpeed = 5

/** Un vrai serveur de développement porte souvent un nom en .test. Ses mesures seraient inventées. */
export function isDemo({ seed, server }: Pick<GoogleAudit, 'seed' | 'server'>) {
  return !server && new URL(seed).hostname.replace(/\.$/, '').endsWith('.test')
}

const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)

// Search Console finit de compter en deux à trois jours, à l’heure de Californie.
const settling = 80 * 3600000
export const googlePeriod = (today = Date.now()): GooglePeriod => ({
  start: iso(today - settling - 27 * dayMs),
  end: iso(today - settling),
})

/** Ce qui empêche de demander cette période, ou rien. */
export function periodProblem({ start, end }: GooglePeriod, search: boolean, today = Date.now()) {
  if (
    !validDay(start) ||
    !validDay(end) ||
    start > end ||
    Date.parse(end) > today ||
    Date.parse(end) - Date.parse(start) >= 366 * dayMs
  )
    return 'Choisis une période passée ou en cours de 1 à 366 jours.'
  if (search && start > iso(today - settling))
    return 'Search Console finit de compter après trois jours. Choisis un début plus ancien.'
}

const firstAnswers = '2026-05-18'
/** Ce qu’une période valable demande à Search Console. */
export function searchPeriods({ start, end }: GooglePeriod, today = Date.now()) {
  // Des jours encore absents passeraient pour une perte face à une période d’avant entière.
  const last = iso(today - settling)
  const now = { start, end: end < last ? end : last }
  const first = Date.parse(start)
  const from = 2 * first - Date.parse(now.end) - dayMs
  return {
    now,
    /** De même durée, juste avant. Absente au-delà des seize mois que garde Search Console. */
    before: from < today - 486 * dayMs ? undefined : { start: iso(from), end: iso(first - dayMs) },
    /** Partie où les réponses des IA sont mesurées. */
    ai:
      now.end < firstAnswers
        ? undefined
        : { start: start < firstAnswers ? firstAnswers : start, end: now.end },
  }
}

/** Adresse publique ordinaire. Un paramètre pourrait cacher un jeton. */
const plain = (url: URL, address: string) =>
  /^https?:$/.test(url.protocol) &&
  url.href === address &&
  !url.username &&
  !url.password &&
  !/[?#]/.test(address) &&
  address.length <= 2048

/** PageSpeed peut mesurer cette page. */
export function eligiblePage(page: GoogleAudit['pages'][number], seed: string) {
  const url = URL.parse(page.url)
  return Boolean(
    url &&
    url.origin === new URL(seed).origin &&
    plain(url, page.url) &&
    page.status === 200 &&
    !page.error &&
    /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(page.contentType),
  )
}

const domainOf = (property: string) =>
  /^sc-domain:([a-z0-9][a-z0-9.-]*\.[a-z0-9-]+)$/.exec(property)?.[1]

/** Cette propriété Search Console couvre cette adresse. */
export function covers(property: string, url: URL) {
  const domain = domainOf(property)
  if (domain) return url.hostname === domain || url.hostname.endsWith('.' + domain)
  return !!property && url.href.startsWith(property)
}

/** Search Console peut dire si cette page est indexée. */
export function inspectable(address: string, property: string) {
  const url = URL.parse(address)
  return !!url && plain(url, address) && covers(property, url)
}

/** Ligne d’une page, trouvée par le crawl ou non. */
export const rowAt = ({ rows, outside }: Pick<GoogleReport, 'rows' | 'outside'>, page: number) =>
  page < 0 ? outside[-1 - page] : rows[page]

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k))
}

function validDay(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}

const pageList = (value: unknown, most: number): value is number[] =>
  Array.isArray(value) &&
  value.length <= most &&
  new Set(value).size === value.length &&
  [...value].every(Number.isSafeInteger)

const requestKeys = ['start', 'end', 'gsc', 'stats', 'inspect', 'ga4', 'speed', 'device']
function parseRequest(value: Record<string, unknown>): GoogleRequest {
  const { start, end, gsc, stats, inspect, ga4, speed, device } = value
  if (typeof start !== 'string' || typeof end !== 'string' || typeof stats !== 'boolean')
    throw new GoogleError('Commande Google invalide.')
  const problem = periodProblem({ start, end }, stats)
  if (problem) throw new GoogleError(problem)
  if (
    typeof gsc !== 'string' ||
    gsc.length > 512 ||
    /[\s\p{Cc}]/u.test(gsc) ||
    typeof ga4 !== 'string' ||
    (ga4 && !/^[1-9]\d{0,14}$/.test(ga4))
  )
    throw new GoogleError('Vérifie la propriété Search Console et le numéro de propriété GA4.')
  if (!pageList(inspect, mostInspect))
    throw new GoogleError(`Choisis ${mostInspect} pages au plus pour leur indexation.`)
  if (
    !pageList(speed, mostSpeed) ||
    speed.some((page) => page < 0) ||
    (device !== 'mobile' && device !== 'desktop' && device !== 'both')
  )
    throw new GoogleError(`Choisis ${mostSpeed} pages au plus et un profil PageSpeed.`)
  const search = stats || inspect.length > 0
  if (search && !gsc) throw new GoogleError('Indique la propriété Search Console.')
  if (!search && !ga4 && !speed.length) throw new GoogleError('Choisis au moins une source de mesures.')
  // Une propriété sans demande n’a pas à élargir l’autorisation.
  return { start, end, gsc: search ? gsc : '', stats, inspect, ga4, speed, device }
}

export function parseGoogleCommand(value: unknown): GoogleCommand {
  if (record(value)) {
    const { action, format, view, request } = value
    if (
      (action === 'status' ||
        action === 'auth' ||
        action === 'key' ||
        action === 'clear' ||
        action === 'cancel') &&
      exactKeys(value, ['action'])
    )
      return { action }
    if (action === 'export' && format === 'json' && exactKeys(value, ['action', 'format']))
      return { action, format }
    if (
      action === 'export' &&
      format === 'csv' &&
      typeof view === 'string' &&
      Object.hasOwn(googleViews, view) &&
      exactKeys(value, ['action', 'format', 'view'])
    )
      return { action, format, view: view as GoogleView }
    if (
      action === 'run' &&
      exactKeys(value, ['action', 'request']) &&
      record(request) &&
      exactKeys(request, requestKeys)
    )
      return { action, request: parseRequest(request) }
  }
  throw new GoogleError('Commande Google invalide.')
}

export function validateGoogleRequest(data: GoogleAudit, report: GoogleReport, request: GoogleRequest) {
  const { gsc } = request
  if (gsc) {
    const seed = new URL(data.seed)
    const prefix = URL.parse(gsc)
    const valid = domainOf(gsc)
      ? covers(gsc, seed)
      : prefix?.origin === seed.origin &&
        plain(prefix, gsc) &&
        data.pages.some((page) => page.url.startsWith(gsc))
    if (!valid)
      throw new GoogleError(
        'Utilise le préfixe exact de la propriété Search Console, avec le / final, ou sc-domain: suivi du domaine du site.',
      )
  }
  for (const page of request.inspect) {
    const row = rowAt(report, page)
    if (!row || !inspectable(row.url, gsc))
      throw new GoogleError('L’indexation exige une page de cette propriété, sans paramètres.')
  }
  for (const n of request.speed) {
    const page = data.pages[n]
    if (!page || !eligiblePage(page, data.seed))
      throw new GoogleError('PageSpeed exige une page HTML en 200 de ce site, sans paramètres.')
  }
}

type Preview = {
  data: GoogleAudit
  report: GoogleReport
  request: GoogleRequest
  /** Un compte de service demande d’abord un jeton. */
  service: boolean
  key: boolean
  /** Adresses montrées par liste. */
  most?: number
}
/** Tout ce qu’une demande enverra, et à qui. */
export function googlePreview({ data, report, request, service, key, most = Infinity }: Preview) {
  if (isDemo(data)) return 'Données fictives · Aucun envoi à Google.'
  const { gsc, stats, ga4, inspect, speed, device } = request
  const range = ({ start, end }: GooglePeriod) => `du ${start} au ${end}`
  const many = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`
  const addresses = (pages: number[]) => {
    const urls = pages.map((page) => rowAt(report, page)?.url).filter(Boolean)
    const others = urls.length - most
    return others > 0 ? [...urls.slice(0, most), `et ${many(others, 'autre')}`] : urls
  }
  const lines = []
  if (gsc || ga4)
    lines.push(
      service
        ? 'OAuth Google · Adresse du compte de service et assertion signée pour les sources sélectionnées, en lecture seule.'
        : 'Autorisation par jeton OAuth, en lecture seule.',
    )
  if (stats) {
    const { now, before, ai } = searchPeriods(request)
    lines.push(
      `Search Console · ${gsc} · Clics, impressions et position par page et par requête, ${range(now)}.` +
        (now.end < request.end ? ' Google n’a pas fini de compter les jours suivants.' : '') +
        (before ? ` Les mêmes par page ${range(before)}.` : '') +
        (ai ? ` Réponses des IA par page ${range(ai)}.` : ''),
    )
  }
  if (ga4)
    lines.push(
      `GA4 · Propriété ${ga4} · Sessions par adresse complète ${range(request)}, puis celles venues d’un assistant IA.`,
    )
  if (stats || ga4)
    lines.push('Rapprochement local. Aucune adresse du crawl ne part avec ces demandes.')
  if (inspect.length)
    lines.push(
      `Indexation · Search Console reçoit ${many(inspect.length, 'adresse')} de ${gsc}, sur les 2 000 permises par jour.`,
      ...addresses(inspect),
    )
  if (speed.length) {
    const profile = device === 'both' ? 'mobile et bureau' : device === 'mobile' ? 'mobile' : 'bureau'
    const count = speed.length * (device === 'both' ? 2 : 1)
    lines.push(
      `PageSpeed Insights · ${profile} · ${many(count, 'analyse')} ${key ? 'avec' : 'sans'} clé API.` +
        ' Google visitera ces adresses et pourra suivre leurs redirections.' +
        (data.server ? ` Il mesure la version en ligne, pas ${data.server.origin}.` : ''),
      ...addresses(speed),
    )
  }
  return lines.join('\n')
}

export const emptyGoogleReport = (data: GoogleAudit): GoogleReport => ({
  demo: isDemo(data),
  rows: data.pages.map(({ url, status }, page) => ({ page, url, status })),
  outside: [],
  queries: [],
  errors: [],
})
