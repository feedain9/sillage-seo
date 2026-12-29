import { createPrivateKey, sign } from 'node:crypto'
import {
  GoogleError,
  parseGoogleCommand,
  rowAt,
  searchPeriods,
  validateGoogleRequest,
} from './google.ts'
import { inspectionStates, verdicts } from './google-insights.ts'
import { standalone } from './technical-server.ts'
import { unowned } from './urls.ts'
import type {
  GoogleAudit,
  GoogleDevice,
  GoogleField,
  GoogleIndex,
  GoogleLab,
  GooglePeriod,
  GoogleReport,
  GoogleRequest,
  GoogleRow,
  GoogleVisits,
} from './google-types.ts'

// Des valeurs simples. Dans Sillage Native, elles passent d’un processus à l’autre en JSON.
type Service = { kind: 'service'; email: string; key: string }
type Token = { kind: 'token'; token: string }
export type GoogleAccess = { credential?: Service | Token; key?: string }
type Dict = Record<string, unknown>
const object = (value: unknown): value is Dict =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const tokenUrl = 'https://oauth2.googleapis.com/token'
const scopes = 'https://www.googleapis.com/auth/'
const maxRows = 25000
const maxBody = 16 * 1024 * 1024
const invalid = () => new GoogleError('Réponse Google inattendue. Vérifie la propriété et réessaie.')
const isToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._~+\/-]{16,8192}={0,2}$/.test(value)

export function importCredential(value: string): Service | Token {
  const raw = value.trim()
  if (isToken(raw)) return { kind: 'token', token: raw }
  try {
    const data: unknown = JSON.parse(raw)
    if (object(data)) {
      if (isToken(data.access_token)) return { kind: 'token', token: data.access_token }
      if (
        data.type === 'service_account' &&
        typeof data.client_email === 'string' &&
        /^[a-z0-9._-]+@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(data.client_email) &&
        typeof data.private_key === 'string' &&
        data.private_key.startsWith('-----BEGIN PRIVATE KEY-----') &&
        (!data.token_uri || data.token_uri === tokenUrl)
      ) {
        const key = createPrivateKey(data.private_key)
        if (key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048)
          return { kind: 'service', email: data.client_email, key: data.private_key }
      }
    }
  } catch {
    /* Ne jamais renvoyer le contenu du fichier ni les messages OpenSSL. */
  }
  throw new GoogleError(
    'Choisis un compte de service Google JSON ou un jeton OAuth temporaire, sans le préfixe Bearer.',
  )
}

export function importKey(value: string) {
  const key = value.trim()
  if (!/^AIza[a-zA-Z0-9_-]{30,60}$/.test(key))
    throw new GoogleError(
      'Choisis un fichier texte contenant uniquement une clé API Google pour PageSpeed.',
    )
  return key
}

function assertion(service: Service, request: GoogleRequest) {
  const encode = (value: Dict) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const iat = Math.floor(Date.now() / 1000)
  const scope = [
    request.gsc && scopes + 'webmasters.readonly',
    request.ga4 && scopes + 'analytics.readonly',
  ]
    .filter(Boolean)
    .join(' ')
  const payload =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({ iss: service.email, scope, aud: tokenUrl, iat, exp: iat + 300 })
  return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), service.key).toString('base64url')
}

function statusError(code: number) {
  if (code === 400) return 'Requête refusée. Vérifie les dates, les propriétés et le fichier d’accès.'
  if (code === 401) return 'Jeton expiré ou invalide. Importe un nouveau fichier d’accès.'
  if (code === 403)
    return 'Accès refusé. Vérifie les autorisations, l’activation de l’API et le quota du projet.'
  if (code === 404) return 'Ressource introuvable. Vérifie le préfixe Search Console ou le numéro GA4.'
  if (code === 429) return 'Quota atteint. Réessaie plus tard ou limite le nombre de pages.'
  if (code >= 500) return 'Service Google indisponible. Réessaie plus tard.'
  return 'Requête Google refusée.'
}

class HttpError extends GoogleError {
  status: number
  constructor(status: number) {
    super('HTTP ' + status + ' · ' + statusError(status))
    this.status = status
  }
}

// Les URL de transport sont construites exclusivement dans ce module. Aucune redirection HTTP.
async function json(
  send: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeout = 30000,
): Promise<Dict> {
  const stop = AbortSignal.timeout(timeout)
  try {
    signal.throwIfAborted()
    const res = await send(url, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.any([signal, stop]),
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new HttpError(res.status)
    }
    if (!res.body) throw invalid()
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBody) {
        await reader.cancel()
        throw new GoogleError('Réponse de plus de 16 Mio. Réduis la période ou le périmètre.')
      }
      chunks.push(value)
    }
    const result: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (!object(result)) throw invalid()
    return result
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof GoogleError) throw error
    if (stop.aborted) throw new GoogleError('Délai dépassé. Relance la mesure plus tard.')
    throw new GoogleError('Réponse Google illisible ou connexion interrompue. Vérifie ta connexion.')
  }
}

async function tokenFor(
  access: GoogleAccess,
  request: GoogleRequest,
  send: typeof fetch,
  signal: AbortSignal,
) {
  if (!access.credential) throw new GoogleError('Importe un compte de service ou un jeton OAuth.')
  if (access.credential.kind === 'token') return access.credential.token
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: assertion(access.credential, request),
  })
  const result = await json(send, tokenUrl, { method: 'POST', body }, signal)
  if (!isToken(result.access_token))
    throw new GoogleError(
      'Autorisation Google refusée. Vérifie le compte de service et l’heure du Mac.',
    )
  return result.access_token
}

const positive = (n: unknown): n is number => typeof n === 'number' && n >= 0 && Number.isFinite(n)
const count = (n: unknown): n is number => positive(n) && Number.isSafeInteger(n)

const text = (value: unknown, most = 200) => (typeof value === 'string' ? value.slice(0, most) : '')

/** Une demande autorisée à Search Console ou à GA4. */
type Ask = (url: string, body: Dict) => Promise<Dict>
/** Note un échec et rend la main. Un arrêt demandé, lui, interrompt tout. */
type Warn = (where: string, error: unknown) => undefined

/** Lignes d’une réponse. Une seule ligne illisible invalide la source. */
function rowsOf<T>({ rows = [] }: Dict, read: (row: Dict) => T) {
  if (!Array.isArray(rows) || rows.length > maxRows) throw invalid()
  return rows.map((row) => {
    if (!object(row)) throw invalid()
    return read(row)
  })
}

/** Ligne d’une adresse. Une page que le crawl n’a pas trouvée reçoit la sienne à la demande. */
function locator(report: GoogleReport) {
  const known = new Map(
    [...report.rows, ...report.outside].map((row) => [new URL(row.url).href, row] as const),
  )
  function locate(url: string, add: true): GoogleRow
  function locate(url: string, add?: boolean): GoogleRow | undefined
  function locate(url: string, add = false) {
    let row = known.get(url)
    if (!row && add) {
      row = { page: -1 - report.outside.length, url, status: null }
      report.outside.push(row)
      known.set(url, row)
    }
    return row
  }
  return locate
}

function clearSearch(report: GoogleReport) {
  delete report.gsc
  report.queries = []
  for (const row of [...report.rows, ...report.outside]) {
    delete row.clicks
    delete row.impressions
    delete row.position
    delete row.before
    delete row.ai
  }
  // Une page hors du crawl garde les mesures des autres sources.
  report.outside = report.outside
    .filter((row) => row.index || row.assistants || row.sessions !== undefined)
    .map((row, i) => ({ ...row, page: -1 - i }))
}

async function searchStats(report: GoogleReport, request: GoogleRequest, ask: Ask, warn: Warn) {
  const { gsc: property } = request
  const { now, before, ai } = searchPeriods(request)
  const url =
    'https://www.googleapis.com/webmasters/v3/sites/' +
    encodeURIComponent(property) +
    '/searchAnalytics/query'
  async function read(period: GooglePeriod, dimensions: string[], scope?: 'generativeAi') {
    const result = await ask(url, {
      startDate: period.start,
      endDate: period.end,
      dimensions,
      type: 'web',
      ...(scope && { scope }),
      dataState: 'final',
      rowLimit: maxRows,
    })
    const rows = rowsOf(result, ({ keys, clicks, impressions, position }) => {
      const [page, query = ''] = Array.isArray(keys) ? keys : []
      if (
        typeof page !== 'string' ||
        typeof query !== 'string' ||
        !count(clicks) ||
        !count(impressions) ||
        // Google ne donne pas la position d’une page dans ses réponses des IA.
        !(scope || positive(position))
      )
        throw invalid()
      return { page, query, clicks, impressions, position: Number(position ?? 0) }
    })
    return {
      received: rows.length,
      limited: rows.length === maxRows,
      rows: rows.flatMap(({ page, ...row }) => {
        const address = URL.parse(page)
        // Un lien vers un passage compte déjà avec sa page.
        return address && !address.hash ? { url: address.href, ...row } : []
      }),
    }
  }
  const { rows, received, limited } = await read(now, ['page'])
  const locate = locator(report)
  for (const { url, clicks, impressions, position } of rows) {
    const row = locate(url, true)
    if (row.clicks === undefined) Object.assign(row, { clicks, impressions, position })
  }
  const matched = report.rows.filter((row) => row.clicks !== undefined).length
  const source: NonNullable<GoogleReport['gsc']> = { property, ...now, received, matched, limited }
  report.gsc = source

  // Chacune de ces parties peut manquer sans emporter les autres.
  const without = (part: string) => (error: unknown) => warn('Search Console · ' + part, error)
  const [past, answers, queries] = await Promise.all([
    before && read(before, ['page']).catch(without('période d’avant')),
    ai && read(ai, ['page'], 'generativeAi').catch(without('réponses des IA')),
    read(now, ['page', 'query']).catch(without('requêtes')),
  ])
  if (before && past) {
    for (const { url, clicks, impressions, position } of past.rows) {
      // Hors du crawl, une page qui avait peu de clics n’entre dans aucun tableau.
      const row = locate(url, clicks >= 10)
      if (row) row.before ??= { clicks, impressions, position }
    }
    source.before = { ...before, limited: past.limited }
  }
  if (ai && answers) {
    for (const { url, clicks, impressions } of answers.rows)
      locate(url, true).ai ??= { clicks, impressions }
    source.ai = { ...ai, limited: answers.limited }
  }
  if (queries) {
    report.queries = queries.rows.flatMap(({ url, ...row }) => {
      const page = locate(url)?.page
      return page === undefined ? [] : { page, ...row }
    })
    source.queries = { limited: queries.limited }
  }
}

function clearSessions(report: GoogleReport) {
  delete report.ga4
  for (const row of [...report.rows, ...report.outside]) {
    delete row.sessions
    delete row.assistants
  }
}

// Sites d’où un assistant envoie ses visiteurs.
const assistants: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'openai.com': 'ChatGPT',
  'gemini.google.com': 'Gemini',
  'copilot.microsoft.com': 'Copilot',
  'copilot.com': 'Copilot',
  'perplexity.ai': 'Perplexity',
  perplexity: 'Perplexity',
  'claude.ai': 'Claude',
  'mistral.ai': 'Mistral',
  'deepseek.com': 'DeepSeek',
  'grok.com': 'Grok',
  'meta.ai': 'Meta AI',
}
const fromAssistants = {
  orGroup: {
    expressions: [
      ['sessionDefaultChannelGroup', 'EXACT', 'AI Assistant'],
      [
        'sessionSource',
        'FULL_REGEXP',
        `(.*\\.)?(${Object.keys(assistants).join('|').replaceAll('.', '\\.')})`,
      ],
    ].map(([fieldName, matchType, value]) => ({
      filter: { fieldName, stringFilter: { matchType, value } },
    })),
  },
}
/** Un assistant arrive parfois sous plusieurs adresses. */
function addVisits(visits: GoogleVisits[], address: string, sessions: number) {
  const domain = Object.keys(assistants).find((name) => ('.' + address).endsWith('.' + name))
  const source = domain ? assistants[domain] : text(address, 80)
  const known = visits.find((visit) => visit.source === source)
  if (known) known.sessions += sessions
  else visits.push({ source, sessions })
  return visits.sort((a, b) => b.sessions - a.sessions)
}

async function sessionStats(report: GoogleReport, request: GoogleRequest, ask: Ask, warn: Warn) {
  const { ga4: property, start, end } = request
  const url = 'https://analyticsdata.googleapis.com/v1beta/properties/' + property + ':runReport'
  async function read(dimensions: string[], dimensionFilter?: Dict) {
    const result = await ask(url, {
      dateRanges: [{ startDate: start, endDate: end }],
      dimensions: dimensions.map((name) => ({ name })),
      metrics: [{ name: 'sessions' }],
      ...(dimensionFilter && { dimensionFilter }),
      limit: String(maxRows),
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
    })
    const rows = rowsOf(result, ({ dimensionValues, metricValues }) => {
      const keys = Array.isArray(dimensionValues) ? dimensionValues.map((v) => v?.value) : []
      const value = Array.isArray(metricValues) ? metricValues[0]?.value : undefined
      if (
        keys.length !== dimensions.length ||
        !keys.every((key) => typeof key === 'string') ||
        !/^\d+$/.test(value) ||
        !count(Number(value))
      )
        throw invalid()
      return { keys, sessions: Number(value) }
    })
    const meta = object(result.metadata) ? result.metadata : {}
    const limited =
      rows.length === maxRows ||
      (count(result.rowCount) && result.rowCount > rows.length) ||
      Boolean(meta.subjectToThresholding || meta.dataLossFromOtherRow || meta.samplingMetadatas)
    return { rows, limited }
  }
  const { rows, limited } = await read(['fullPageUrl'])
  // GA4 tait le protocole. La page du crawl passe avant sa jumelle en HTTP, que Google montre encore.
  const known = new Map(
    [...report.outside, ...report.rows].map((row) => {
      const { host, pathname, search } = new URL(row.url)
      return [host + pathname + search, row] as const
    }),
  )
  for (const { keys, sessions } of rows) {
    const row = known.get(keys[0])
    if (row) row.sessions ??= sessions
  }
  const matched = report.rows.filter((row) => row.sessions !== undefined).length
  const source: NonNullable<GoogleReport['ga4']> = {
    property,
    start,
    end,
    received: rows.length,
    matched,
    limited,
  }
  report.ga4 = source
  try {
    // Une session passe par plusieurs pages. Seul le second rapport donne un total.
    const [byPage, bySource] = await Promise.all([
      read(['fullPageUrl', 'sessionSource'], fromAssistants),
      read(['sessionSource'], fromAssistants),
    ])
    for (const { keys, sessions } of byPage.rows) {
      const row = known.get(keys[0])
      if (row) row.assistants = addVisits(row.assistants ?? [], keys[1], sessions)
    }
    const visits: GoogleVisits[] = []
    for (const { keys, sessions } of bySource.rows) addVisits(visits, keys[0], sessions)
    source.assistants = { visits, limited: byPage.limited || bySource.limited }
  } catch (error) {
    warn('GA4 · sessions d’assistants', error)
  }
}

async function indexOf(address: string, property: string, ask: Ask): Promise<GoogleIndex> {
  const { inspectionResult } = await ask(
    'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
    { inspectionUrl: address, siteUrl: property, languageCode: 'fr-FR' },
  )
  const result = object(inspectionResult) ? inspectionResult.indexStatusResult : undefined
  if (!object(result)) throw invalid()
  const { verdict, lastCrawlTime: crawled } = result
  const state = (code: unknown) =>
    typeof code === 'string' && Object.hasOwn(inspectionStates, code) ? code : undefined
  return {
    verdict:
      typeof verdict === 'string' && Object.hasOwn(verdicts, verdict)
        ? (verdict as GoogleIndex['verdict'])
        : 'VERDICT_UNSPECIFIED',
    coverage: text(result.coverageState),
    robots: state(result.robotsTxtState),
    indexing: state(result.indexingState),
    fetch: state(result.pageFetchState),
    crawledAt: Number.isFinite(Date.parse(text(crawled))) ? text(crawled) : undefined,
    canonical: text(result.googleCanonical, 2048) || undefined,
    at: new Date().toISOString(),
  }
}

/** Ce que Chrome a mesuré chez les visiteurs. */
function fieldOf(experience: unknown): GoogleField | undefined {
  if (!object(experience) || !object(experience.metrics)) return
  const { metrics, overall_category: category } = experience
  if (category !== 'FAST' && category !== 'AVERAGE' && category !== 'SLOW') return
  const metric = (name: string) => {
    const value = metrics[name]
    return object(value) && positive(value.percentile) ? value.percentile : null
  }
  const cls = metric('CUMULATIVE_LAYOUT_SHIFT_SCORE')
  return {
    category,
    lcpMs: metric('LARGEST_CONTENTFUL_PAINT_MS'),
    inpMs: metric('INTERACTION_TO_NEXT_PAINT'),
    // PageSpeed envoie 5 pour 0,05.
    cls: cls !== null && Number.isInteger(cls) ? cls / 100 : cls,
    origin: experience.origin_fallback === true,
  }
}

async function lab(
  page: string,
  device: GoogleDevice,
  access: GoogleAccess,
  send: typeof fetch,
  signal: AbortSignal,
): Promise<GoogleLab> {
  const url = new URL('https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed')
  url.search = new URLSearchParams({ url: page, strategy: device, category: 'performance' }).toString()
  const headers: Record<string, string> = {}
  if (access.key) headers['X-Goog-Api-Key'] = access.key
  const answer = await json(send, url.href, { headers }, signal, 90000)
  const result = answer.lighthouseResult
  if (
    !object(result) ||
    result.runtimeError ||
    !object(result.categories) ||
    !object(result.categories.performance)
  )
    throw new GoogleError('Analyse Lighthouse indisponible. Vérifie que Google peut charger la page.')
  const score = result.categories.performance.score
  if (!positive(score) || score > 1) throw invalid()
  const audits = result.audits
  const metric = (key: string) => {
    const value = object(audits) ? audits[key] : null
    return object(value) && positive(value.numericValue) ? value.numericValue : null
  }
  const at =
    typeof result.fetchTime === 'string' && Number.isFinite(Date.parse(result.fetchTime))
      ? new Date(result.fetchTime)
      : new Date()
  return {
    score: Math.round(score * 100),
    lcpMs: metric('largest-contentful-paint'),
    cls: metric('cumulative-layout-shift'),
    tbtMs: metric('total-blocking-time'),
    at: at.toISOString(),
    redirected: typeof result.finalUrl === 'string' && result.finalUrl !== page,
    field: fieldOf(answer.loadingExperience),
  }
}

/** Traite une liste, quelques demandes à la fois. Un refus d’accès ou de quota arrête la série. */
async function series<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
  failed: (item: T, error: unknown) => void,
) {
  const queue = [...items]
  let complete = true
  async function next() {
    for (let item = queue.shift(); item !== undefined; item = queue.shift())
      try {
        await work(item)
      } catch (error) {
        failed(item, error)
        if (!(error instanceof HttpError && [401, 403, 429].includes(error.status))) continue
        queue.length = 0
        complete = false
      }
  }
  await Promise.all(Array.from({ length: size }, next))
  return complete
}

export async function collectGoogle(
  data: GoogleAudit,
  previous: GoogleReport,
  request: GoogleRequest,
  access: GoogleAccess,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<GoogleReport> {
  // Un serveur exploré sous sa propre adresse peut porter un nom interne. Il ne part pas chez Google.
  if (previous.demo || standalone(data) || unowned(new URL(data.seed)))
    throw new GoogleError('Seuls les audits de sites publics sont pris en charge.')
  parseGoogleCommand({ action: 'run', request })
  validateGoogleRequest(data, previous, request)
  const report: GoogleReport = { ...structuredClone(previous), errors: [] }
  const reason = (error: unknown) => {
    signal.throwIfAborted()
    return error instanceof GoogleError ? error.message : 'Impossible de récupérer ces mesures.'
  }
  const warn: Warn = (where, error) => {
    report.errors.push(where + ' · ' + reason(error))
    return undefined
  }
  /** Réunit les pages qui échouent pour la même raison. */
  function failures(name: string) {
    const pages = new Map<string, string[]>()
    return {
      add(page: string, error: unknown) {
        const message = reason(error)
        pages.set(message, [...(pages.get(message) ?? []), page])
      },
      list: () =>
        [...pages].map(
          ([message, [first, ...others]]) =>
            `${name} · ${first}${others.length ? ' et ' + others.length + ' de plus' : ''} · ${message}`,
        ),
    }
  }
  // Les statistiques renumérotent les pages hors du crawl. Leur adresse ne change pas.
  const targets = request.inspect.map((page) => rowAt(report, page).url)
  const measured = request.speed.flatMap((page) => {
    const devices: GoogleDevice[] = request.device === 'both' ? ['mobile', 'desktop'] : [request.device]
    return devices.map((device) => ({ row: report.rows[page], device }))
  })
  if (request.stats) clearSearch(report)
  if (request.ga4) clearSessions(report)
  const locate = locator(report)
  for (const url of targets) delete locate(url)?.index
  for (const { row, device } of measured) delete row[device]

  const token =
    request.gsc || request.ga4
      ? await tokenFor(access, request, send, signal).catch((error) => warn('Autorisation', error))
      : undefined
  const ask: Ask = (url, body) =>
    json(
      send,
      url,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      signal,
    )
  if (token && request.stats)
    await searchStats(report, request, ask, warn).catch((error) => {
      clearSearch(report)
      warn('Search Console', error)
    })
  if (token && request.ga4)
    await sessionStats(report, request, ask, warn).catch((error) => {
      clearSessions(report)
      warn('GA4', error)
    })

  const path = (url: string) => new URL(url).pathname
  async function inspections(property: string) {
    const locate = locator(report)
    const failed = failures('Indexation')
    const complete = await series(
      targets,
      4,
      async (url) => {
        const index = await indexOf(url, property, ask)
        locate(url, true).index = index
      },
      (url, error) => failed.add(path(url), error),
    )
    report.errors.push(...failed.list())
    if (!complete) report.errors.push('Série d’indexations interrompue. Vérifie l’accès et le quota.')
  }
  async function speeds() {
    const failed = failures('PageSpeed')
    const complete = await series(
      measured,
      1,
      async ({ row, device }) => {
        row[device] = await lab(row.url, device, access, send, signal)
      },
      ({ row, device }, error) =>
        failed.add(`${path(row.url)} sur ${device === 'mobile' ? 'mobile' : 'ordinateur'}`, error),
    )
    report.errors.push(...failed.list())
    if (!complete) report.errors.push('Série PageSpeed interrompue. Vérifie la clé et le quota.')
  }
  // Les deux demandent du temps, à deux services différents.
  await Promise.all([token && inspections(request.gsc), speeds()])
  signal.throwIfAborted()
  return report
}
