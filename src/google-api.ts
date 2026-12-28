import { createPrivateKey, sign } from 'node:crypto'
import { GoogleError, parseGoogleCommand, validateGoogleRequest } from './google.ts'
import { standalone } from './technical-server.ts'
import { unowned } from './urls.ts'
import type {
  GoogleAudit,
  GoogleDevice,
  GoogleLab,
  GoogleReport,
  GoogleRequest,
  GoogleRow,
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

function matchRows(report: GoogleReport, request: GoogleRequest, kind: 'gsc' | 'ga4', result: Dict) {
  const rows = result.rows ?? []
  if (!Array.isArray(rows) || rows.length > maxRows) throw invalid()
  const lookup = new Map<string, GoogleRow>()
  for (const row of report.rows) {
    const u = new URL(row.url)
    lookup.set(kind === 'gsc' ? u.href : u.host + u.pathname + u.search, row)
  }
  let matched = 0
  for (const item of rows) {
    if (!object(item)) throw invalid()
    if (kind === 'gsc') {
      const { keys, clicks, impressions, position } = item
      if (
        !Array.isArray(keys) ||
        typeof keys[0] !== 'string' ||
        !count(clicks) ||
        !count(impressions) ||
        !positive(position)
      )
        throw invalid()
      const key = URL.parse(keys[0])
      if (!key) continue
      const row = lookup.get(key.href)
      if (!row || row.clicks !== undefined) continue
      Object.assign(row, { clicks, impressions, position })
    } else {
      const key = Array.isArray(item.dimensionValues) ? item.dimensionValues[0]?.value : undefined
      const value = Array.isArray(item.metricValues) ? item.metricValues[0]?.value : undefined
      if (
        typeof key !== 'string' ||
        typeof value !== 'string' ||
        !/^\d+$/.test(value) ||
        !count(Number(value))
      )
        throw invalid()
      const row = lookup.get(key)
      if (!row || row.sessions !== undefined) continue
      row.sessions = Number(value)
    }
    matched++
  }
  const meta = object(result.metadata) ? result.metadata : {}
  const limited =
    rows.length === maxRows ||
    (count(result.rowCount) && result.rowCount > rows.length) ||
    Boolean(meta.subjectToThresholding || meta.dataLossFromOtherRow || meta.samplingMetadatas)
  report[kind] = {
    property: request[kind],
    start: request.start,
    end: request.end,
    matched,
    received: rows.length,
    limited,
  }
}

function clearSource(report: GoogleReport, kind: 'gsc' | 'ga4') {
  delete report[kind]
  for (const row of report.rows) {
    if (kind === 'gsc') {
      delete row.clicks
      delete row.impressions
      delete row.position
    } else delete row.sessions
  }
}

function reportRequest(request: GoogleRequest, kind: 'gsc' | 'ga4') {
  const { start: startDate, end: endDate } = request
  if (kind === 'gsc')
    return {
      url:
        'https://www.googleapis.com/webmasters/v3/sites/' +
        encodeURIComponent(request.gsc) +
        '/searchAnalytics/query',
      body: {
        startDate,
        endDate,
        dimensions: ['page'],
        type: 'web',
        dataState: 'final',
        rowLimit: maxRows,
      },
    }
  return {
    url: 'https://analyticsdata.googleapis.com/v1beta/properties/' + request.ga4 + ':runReport',
    body: {
      dateRanges: [{ startDate, endDate }],
      dimensions: [{ name: 'fullPageUrl' }],
      metrics: [{ name: 'sessions' }],
      limit: String(maxRows),
      orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
    },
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
  const { lighthouseResult: result } = await json(send, url.href, { headers }, signal, 90000)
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
  }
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
  validateGoogleRequest(data, request)
  const report: GoogleReport = { ...previous, rows: previous.rows.map((r) => ({ ...r })), errors: [] }
  const warn = (where: string, error: unknown) => {
    signal.throwIfAborted()
    report.errors.push(
      where +
        ' · ' +
        (error instanceof GoogleError ? error.message : 'Impossible de récupérer ces mesures.'),
    )
  }
  if (request.gsc || request.ga4) {
    let token
    try {
      token = await tokenFor(access, request, send, signal)
    } catch (error) {
      warn('Autorisation', error)
    }
    for (const kind of ['gsc', 'ga4'] as const) {
      if (!request[kind]) continue
      clearSource(report, kind)
      if (!token) continue
      try {
        const { url, body } = reportRequest(request, kind)
        const result = await json(
          send,
          url,
          {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
          signal,
        )
        matchRows(report, request, kind, result)
      } catch (error) {
        clearSource(report, kind)
        warn(kind === 'gsc' ? 'Search Console' : 'GA4', error)
      }
    }
  }
  const devices: GoogleDevice[] = request.device === 'both' ? ['mobile', 'desktop'] : [request.device]
  for (const index of request.pages) for (const device of devices) delete report.rows[index][device]
  speed: for (const index of request.pages) {
    for (const device of devices) {
      try {
        report.rows[index][device] = await lab(data.pages[index].url, device, access, send, signal)
      } catch (error) {
        warn(
          'PageSpeed · ligne ' + (index + 1) + ' · ' + (device === 'mobile' ? 'mobile' : 'bureau'),
          error,
        )
        if (error instanceof HttpError && [401, 403, 429].includes(error.status)) {
          report.errors.push('Série PageSpeed interrompue. Vérifie la clé et le quota.')
          break speed
        }
      }
    }
  }
  signal.throwIfAborted()
  return report
}
