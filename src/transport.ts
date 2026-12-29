// Requêtes d’une visite, une à la fois. Un site en ligne en reçoit deux par seconde au plus.
import * as http from 'node:http'
import * as https from 'node:https'
import { setTimeout as sleep } from 'node:timers/promises'
import { getCACertificates } from 'node:tls'
import { lookupIn } from './address.ts'
import tables from './audit-tables.json' with { type: 'json' }
import { rulesVersion } from './checkpoint.ts'
import {
  checkEncoding,
  checkSize,
  inflate,
  isGzip,
  isHtml,
  maxBytes,
  mediaType,
  oversized,
} from './decode.ts'
import type { Network } from './types.ts'
import { mapping } from './urls.ts'

export const bot = 'SillageBot'
const agents = {
  computer: bot + '/' + rulesVersion,
  /** Celui d’un téléphone, comme le robot mobile de Google. Il annonce aussi Sillage. */
  mobile: `${tables.mobileAgent} (compatible; ${bot}/${rulesVersion})`,
}
export const mobileAgent = agents.mobile

// ms mesure l’attente des en-têtes. Une simulation n’a aucun délai réel à déclarer.
type Reply<T> = {
  status: number
  headers?: Record<string, string | undefined>
  body?: T
  ms?: number
}
type Headers = Record<string, string>
type Resource = { status: number; headers: Headers; body: string }
/** Demande d’une page pendant son rendu, avec ses en-têtes. */
export type ReadResource = (url: string, headers?: Headers) => Promise<Resource>
export type Transport<T = string> = (
  url: string,
  signal: AbortSignal,
  kind?: Kind,
  headers?: Headers,
) => Promise<Reply<T>>
export type RawTransport = Transport<string | Uint8Array>
/**
 * script nourrit le rendu JavaScript. file ne sert qu’à lire les en-têtes d’une image, d’une
 * feuille de style ou d’un script. link ne lit que la réponse d’un autre site.
 */
export type Kind = 'html' | 'resource' | 'script' | 'sitemap' | 'file' | 'link'

// En développement, un module garde souvent sa carte source. react-dom dépasse alors 3 Mio.
const sizeLimit = (kind: Kind, network: Network) =>
  kind === 'script' && network !== 'public' ? 16 * 1024 * 1024 : maxBytes

const kept = [
  'content-type',
  'location',
  'x-robots-tag',
  'strict-transport-security',
  'content-security-policy',
  'x-content-type-options',
  'x-frame-options',
]
const keptForFiles = [
  'content-type',
  'location',
  'content-encoding',
  'content-length',
  'cache-control',
  'expires',
  'date',
]

// Une compression à la volée n’annonce aucune taille. Compter les octets reçus, sans les garder.
async function measure(res: http.IncomingMessage) {
  let size = 0
  try {
    for await (const chunk of res) {
      size += chunk.length
      if (size >= maxBytes) return String(maxBytes)
    }
    return String(size)
  } catch {
    return ''
  }
}

async function receive(
  res: http.IncomingMessage,
  kind: Kind,
  limit: number,
  ms: number,
): Promise<Reply<Uint8Array>> {
  const status = res.statusCode ?? 0
  if (kind === 'link') {
    res.destroy()
    return { status, headers: { location: res.headers.location }, ms }
  }
  const headers: Record<string, string> = {}
  for (const key of kind === 'file' ? keptForFiles : kept) headers[key] = String(res.headers[key] ?? '')
  if (kind === 'file') {
    if (status >= 200 && status < 300) headers['content-length'] ||= await measure(res)
    res.destroy()
    return { status, headers, ms }
  }
  // Don't buffer downloads or redirect bodies. Only successful documents need parsing.
  if (
    status < 200 ||
    status >= 300 ||
    (kind === 'html' && !isHtml(mediaType(headers['content-type'])))
  ) {
    res.destroy()
    return { status, headers, ms }
  }
  try {
    const encoding = res.headers['content-encoding']
    checkEncoding(encoding, kind === 'html' || kind === 'sitemap')
    if (encoding) headers['content-encoding'] = encoding
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      if (size > limit) throw oversized(limit)
      chunks.push(chunk)
    }
    return { status, headers, body: Buffer.concat(chunks, size), ms }
  } finally {
    res.destroy()
  }
}

// Une autorité interne, installée dans le trousseau, signe souvent les serveurs d’un réseau privé.
let authorities: string[] | undefined
function certificates(network: Network) {
  // Le trafic local ne quitte pas l’ordinateur. Son certificat est presque toujours auto-signé.
  if (network === 'local') return { rejectUnauthorized: false }
  if (network === 'public') return {}
  authorities ??= [...getCACertificates('default'), ...getCACertificates('system')]
  return { ca: authorities }
}

const fetchFrom =
  (network: Network, identity: Headers) =>
  (url: string, signal: AbortSignal, kind: Kind, headers?: Headers): Promise<Reply<Uint8Array>> => {
    const secure = url.startsWith('https:')
    const gzip =
      kind === 'html' ||
      kind === 'file' ||
      (kind === 'sitemap' && !/\.gz$/i.test(new URL(url).pathname))
    const options = {
      signal,
      agent: false,
      lookup: lookupIn(network),
      headers: {
        ...headers,
        ...identity,
        'Accept-Encoding': gzip ? 'gzip, identity' : 'identity',
      },
      ...(secure ? certificates(network) : {}),
    }
    const start = performance.now()
    return new Promise((resolve, reject) => {
      const client = secure ? https : http
      const req = client.get(url, options, (res) =>
        receive(res, kind, sizeLimit(kind, network), Math.round(performance.now() - start)).then(
          resolve,
          reject,
        ),
      )
      req.on('error', reject)
    })
  }

/** Attente d’un serveur qui redémarre, et pause entre deux vérifications. */
const restartTime = 15_000
/** Avant sa première réponse, il démarre peut-être. Une adresse fausse doit quand même se voir vite. */
const startTime = 5_000
const retryPause = 300
const maxTries = 3
/**
 * Connexion refusée ou coupée, ou nom introuvable. Derrière Docker, un serveur arrêté accepte la
 * connexion, puis la coupe.
 */
const isSilent = (error: unknown) =>
  error instanceof Error &&
  'code' in error &&
  /^E(?:CONN(?:REFUSED|RESET)|PIPE|HOST(?:UNREACH|DOWN)|NET(?:UNREACH|DOWN)|ADDRNOTAVAIL|NOTFOUND|AI_AGAIN)$/.test(
    String(error.code),
  )

type Loaded = Resource & { bytes: number; ms?: number }
type Text = 'html' | 'resource' | 'script'
export type Read = (url: string, kind: Text, signal?: AbortSignal, headers?: Headers) => Promise<Loaded>

/** robots.txt est toujours en UTF-8. Un nom inconnu empêche de lire une page, pas un fichier de la page. */
function decoder(kind: Text, type = '') {
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1]
  try {
    return new TextDecoder(kind === 'resource' ? 'utf-8' : charset)
  } catch (error) {
    if (kind === 'html') throw error
    return new TextDecoder()
  }
}

// A non-cooperative renderer must not keep an interrupted worker waiting forever.
export async function deadline<T>(
  parent: AbortSignal | undefined,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
) {
  parent?.throwIfAborted()
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal
  const timer = setTimeout(
    () => controller.abort(new DOMException('Délai dépassé', 'TimeoutError')),
    ms,
  )
  const { promise, reject, resolve } = Promise.withResolvers<T>()
  const cancel = () => reject(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    work(signal).then(resolve, reject)
    return await promise
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    controller.abort()
  }
}

type Options = {
  /** Adresses que la visite peut demander, sous leur forme finale. */
  trusted: (url: string) => boolean
  /** Une réponse 429 ou 503 y laisse la cause de l’arrêt. */
  reasons: Set<string>
  signal?: AbortSignal
  network?: Network
  /** Avec un serveur, les pages gardent l’adresse du site et les requêtes prennent la sienne. */
  links?: ReturnType<typeof mapping>
  /** Attente d’un serveur qui redémarre, en millisecondes. */
  restart?: number
  /** Se présenter comme un téléphone. */
  mobile?: boolean
  /** identifiant:mot de passe. Il ne part que vers les adresses de trusted, sans être conservé. */
  login?: string
  /** Simulation. Elle reçoit toutes les requêtes, robots.txt compris. */
  fixture?: RawTransport
}

export function transport(options: Options) {
  const { trusted, reasons, signal, network = 'public', links = mapping(''), fixture } = options
  const { restart = restartTime, mobile, login } = options
  const identity = {
    'User-Agent': mobile ? agents.mobile : agents.computer,
    ...(login ? { Authorization: 'Basic ' + Buffer.from(login).toString('base64') } : {}),
  }
  const send = fixture ?? fetchFrom(network, identity)
  // Sur cet ordinateur, rien à ménager. La première compilation d’une page peut être longue.
  const local = network === 'local'
  let delay = local ? 0 : 500
  const patience = local ? 60_000 : 12_000
  let lastRequest = -Infinity
  let serial = Promise.resolve()
  /** Dernière adresse qui a répondu. */
  let known: { url: string; kind: Kind } | undefined
  let gone: string | undefined
  const attempt = (url: string, kind: Kind, scope?: AbortSignal, headers?: Headers) =>
    deadline(scope, patience, (stop) => send(url, stop, kind, headers))
  /** Faux si l’adresse qui répondait reste muette. */
  async function returns({ url, kind }: { url: string; kind: Kind }, scope?: AbortSignal) {
    const end = performance.now() + restart
    for (;;) {
      try {
        await attempt(url, kind, scope)
        return true
      } catch (error) {
        scope?.throwIfAborted()
        if (!isSilent(error)) return true
        if (performance.now() >= end) return false
        await sleep(retryPause, undefined, { signal: scope })
      }
    }
  }
  // Un serveur de développement redémarre souvent, parfois à cause de la correction en cours. La
  // visite l’attend. Sinon, toutes les pages restantes passeraient pour des échecs. Une page qui
  // coupe sa propre connexion, ou qui fait tomber le serveur à chaque essai, échoue seule.
  async function load(url: string, kind: Kind, scope?: AbortSignal, headers?: Headers) {
    const end = performance.now() + Math.min(restart, startTime)
    for (let tries = 1; ; tries++) {
      try {
        const reply = await attempt(url, kind, scope, headers)
        known = { url, kind }
        return reply
      } catch (error) {
        scope?.throwIfAborted()
        if (network === 'public' || !isSilent(error)) throw error
        if (!known) {
          if (performance.now() >= end) throw error
          await sleep(retryPause, undefined, { signal: scope })
          continue
        }
        if (tries === maxTries) throw error
        if (await returns(known, scope)) continue
        gone = url
        throw error
      }
    }
  }
  const request = (url: string, kind: Kind, scope = signal, asked?: Headers) => {
    const task = serial.then(async () => {
      scope?.throwIfAborted()
      if (!trusted(url)) throw new Error('URL hors du périmètre du crawl.')
      if (gone || reasons.has('rate-limit') || reasons.has('unavailable'))
        throw new Error('Site indisponible.')
      const wait = delay - (performance.now() - lastRequest)
      if (!fixture && wait > 0) await sleep(wait, undefined, { signal: scope })
      lastRequest = performance.now()
      const result = await load(links.address(url), kind, scope, asked)
      // Un fichier en panne ne dit rien du site entier. resource-check.ts en tient compte.
      if (kind !== 'file') {
        if (result.status === 429) reasons.add('rate-limit')
        if (result.status === 503) reasons.add('unavailable')
      }
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(result.headers ?? {})) {
        if (value !== undefined) headers[key.toLowerCase()] = value
      }
      // Pages, robots.txt, sitemaps et fichiers lisent tous leur destination dans cet en-tête.
      const target = headers.location?.trim() ? URL.parse(headers.location, url) : null
      if (target && links.home(target) !== target) headers.location = links.home(target).href
      const body = result.body ?? ''
      checkSize(body, sizeLimit(kind, network))
      return { status: result.status, headers, body, ms: result.ms }
    })
    // Chromium can ask for multiple resources at once. Pace every network request together.
    serial = task.then(
      () => {},
      () => {},
    )
    return task
  }
  const read: Read = async (url, kind, scope, asked) => {
    const reply = await request(url, kind, scope, asked)
    const { status, headers, ms } = reply
    checkEncoding(headers['content-encoding'], kind === 'html')
    let { body } = reply
    if (body.length && isGzip(headers['content-encoding']))
      body = inflate(Buffer.from(body), 'Document décompressé de plus de 2 Mio.')
    const bytes = Buffer.byteLength(body)
    if (typeof body === 'string') return { status, headers, body, bytes, ms }
    const text = decoder(kind, headers['content-type']).decode(body)
    checkSize(text, sizeLimit(kind, network))
    return { status, headers, body: text, bytes, ms }
  }
  return {
    read,
    readDocument: (url: string) => request(url, 'sitemap'),
    readFile: (url: string) => request(url, 'file'),
    readLink: (url: string) => request(url, 'link'),
    setDelay: (value: number) => {
      delay = Math.max(delay, value)
    },
    /** Adresse à laquelle le serveur a disparu. Aucune autre requête ne partira. */
    gone: () => gone,
  }
}
