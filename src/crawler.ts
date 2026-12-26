import { lookup, type LookupAddress } from 'node:dns'
import * as http from 'node:http'
import * as https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import ipaddr from 'ipaddr.js'
import robotsParser from 'robots-parser'
import { Checkpoint, pageBudget, rulesVersion, type Job } from './checkpoint.ts'
import { nativeFrontier, type FrontierRequest } from './frontier.ts'
import {
  checkEncoding,
  checkSize,
  failureOf,
  inflate,
  isGzip,
  isHtml,
  maxBytes,
  mediaType,
  redirectCodes,
  SizeError,
} from './decode.ts'
import { readSitemap } from './sitemap.ts'
import { blockedEngines, botRules } from './geo-collect.ts'
import { extract, headerDirective, resolveUrl } from './extract.ts'
import { resourceChecker } from './resource-check.ts'
import type { Crawl, Page, PageHttp } from './types.ts'

const bot = 'SillageBot'

export type CrawlOptions = {
  frontier?: FrontierRequest
  limit?: number
  signal?: AbortSignal
  /** Terminer après la requête en cours et conserver les pages déjà lues. */
  finish?: AbortSignal
  onPage?: (page: Page) => void
  checkpoint?: string
  sitemap?: string
  /** Sans sitemap explicite, lire le premier déclaré par robots.txt sur la même origine. */
  discoverSitemap?: boolean
  /** Contrôler aussi les images, feuilles de style et scripts du même site. */
  resources?: boolean
  onResource?: (url: string) => void
  render?: (url: string, html: string, signal: AbortSignal, read: ReadResource) => Promise<string>
}

// ms mesure l’attente des en-têtes. Une simulation n’a aucun délai réel à déclarer.
type Reply<T> = {
  status: number
  headers?: Record<string, string | undefined>
  body?: T
  ms?: number
}
type Resource = { status: number; headers: Record<string, string>; body: string }
export type ReadResource = (url: string) => Promise<Resource>
export type Transport<T = string> = (url: string, signal: AbortSignal) => Promise<Reply<T>>
type RawTransport = Transport<string | Uint8Array>
/** file ne sert qu’à lire les en-têtes d’une image, d’une feuille de style ou d’un script. */
type Kind = 'html' | 'resource' | 'sitemap' | 'file'

function publicAddress(address: string): boolean {
  if (!isIP(address) || address.includes('%')) return false
  const ip = ipaddr.parse(address)
  // Refuse mapped IPv4, translation prefixes and IPv6 outside global unicast 2000::/3.
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.toByteArray()[0] >> 5 === 1)
}

export function onlyPublicAddresses(records: LookupAddress[]): boolean {
  return records.length > 0 && records.every((record) => publicAddress(record.address))
}

// Validate the answers *inside* the socket's lookup. There is no second DNS resolution
// between the check and the connection. Node keeps the original hostname for TLS.
const publicLookup: LookupFunction = (hostname, options, done) => {
  lookup(hostname, { all: true }, (error, records) => {
    if (error) return done(error, '')
    if (!onlyPublicAddresses(records)) return done(new Error('Adresse non publique'), '')
    if (options.all) return done(null, records)
    done(null, records[0].address, records[0].family)
  })
}

export function startUrl(seed: string): URL {
  const url = resolveUrl(seed)
  if (!url) throw new Error('Une URL HTTP ou HTTPS sans identifiants est requise.')
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  // Literal IPs bypass Node's DNS callback.
  if (
    isIP(hostname)
      ? !publicAddress(hostname)
      : !hostname.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(hostname)
  ) {
    throw new Error('Seules les adresses publiques sont autorisées.')
  }
  return url
}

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

async function receive(res: http.IncomingMessage, kind: Kind, ms: number): Promise<Reply<Uint8Array>> {
  const status = res.statusCode ?? 0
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
    checkEncoding(encoding, kind !== 'resource')
    if (encoding) headers['content-encoding'] = encoding
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      if (size > maxBytes) throw new SizeError('Document de plus de 2 Mio.')
      chunks.push(chunk)
    }
    return { status, headers, body: Buffer.concat(chunks, size), ms }
  } finally {
    res.destroy()
  }
}

function fetchPublic(url: string, signal: AbortSignal, kind: Kind): Promise<Reply<Uint8Array>> {
  const client = url.startsWith('https:') ? https : http
  const gzip =
    kind === 'html' || kind === 'file' || (kind === 'sitemap' && !/\.gz$/i.test(new URL(url).pathname))
  const start = performance.now()
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      {
        signal,
        agent: false,
        lookup: publicLookup,
        headers: {
          'User-Agent': bot + '/' + rulesVersion,
          'Accept-Encoding': gzip ? 'gzip, identity' : 'identity',
        },
      },
      (res) => receive(res, kind, Math.round(performance.now() - start)).then(resolve, reject),
    )
    req.on('error', reject)
  })
}

function emptyPage(url: string, depth: number): Page {
  return {
    url,
    depth,
    status: null,
    title: '',
    description: '',
    h1: [],
    canonical: '',
    noindex: false,
    contentType: '',
    redirect: '',
    error: '',
    links: [],
  }
}

function pageHttp(headers: Record<string, string>, bytes: number, ms?: number): PageHttp {
  const value = (name: string) => (headers[name] ?? '').trim()
  const csp = value('content-security-policy')
  return {
    ...(ms === undefined ? {} : { ms }),
    bytes,
    gzip: isGzip(headers['content-encoding']),
    charset: /charset\s*=\s*["']?[\w-]/i.test(value('content-type')),
    nofollow: headerDirective(value('x-robots-tag'), 'nofollow'),
    // max-age=0 demande au navigateur d’oublier la règle.
    hsts: /max-age\s*=\s*"?0*[1-9]/i.test(value('strict-transport-security')),
    csp: !!csp,
    nosniff: /^nosniff\s*(?:,|$)/i.test(value('x-content-type-options')),
    frame: !!value('x-frame-options') || /(?:^|[;,])\s*frame-ancestors\s/i.test(csp),
  }
}

/** Lignes que les moteurs ignorent. Une directive inconnue peut appartenir à un autre robot. */
export function robotsReport(status: number, body: string): NonNullable<Page['site']> {
  let invalid = 0
  let sitemaps = 0
  let group = false
  for (const raw of body.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.split('#', 1)[0].trim()
    if (!line) continue
    const at = line.indexOf(':')
    const value = line.slice(at + 1).trim()
    switch (at < 1 ? '' : line.slice(0, at).trim().toLowerCase()) {
      case '':
        invalid++
        break
      case 'user-agent':
        if (value) group = true
        else invalid++
        break
      case 'allow':
      case 'disallow':
        if (!group || (value && !/^[/*]/.test(value))) invalid++
        break
      case 'sitemap':
        if (/^https?:\/\/[^/?#]/i.test(value)) sitemaps++
        else invalid++
    }
  }
  return { robots: status, invalid, sitemaps }
}

type Loaded = Resource & { bytes: number; ms?: number }
type Read = (url: string, resource: boolean, signal?: AbortSignal) => Promise<Loaded>

async function rulesFor(origin: string, read: Read) {
  const robots = origin + '/robots.txt'
  let url = robots
  for (let hop = 0; hop <= 5; hop++) {
    const { status, headers, body } = await read(url, true)
    if (status === 404 || status === 410 || (status >= 200 && status < 300)) {
      const text = status < 300 ? body : ''
      return { rules: robotsParser(robots, text), site: robotsReport(status, text) }
    }
    const target = resolveUrl(headers.location, url)
    if (!redirectCodes.has(status) || target?.origin !== origin) break
    url = target.href
  }
  return null
}

// A non-cooperative renderer must not keep an interrupted worker waiting forever.
async function deadline<T>(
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

function transport(
  fixture: RawTransport | undefined,
  trusted: (url: string) => boolean,
  reasons: Set<string>,
  signal?: AbortSignal,
) {
  let delay = 500
  let lastRequest = -Infinity
  let serial = Promise.resolve()
  const request = (url: string, kind: Kind, scope = signal) => {
    const task = serial.then(async () => {
      scope?.throwIfAborted()
      if (!trusted(url)) throw new Error('URL hors du périmètre du crawl.')
      if (reasons.has('rate-limit') || reasons.has('unavailable')) throw new Error('Site indisponible.')
      const wait = delay - (performance.now() - lastRequest)
      if (!fixture && wait > 0) await sleep(wait, undefined, { signal: scope })
      lastRequest = performance.now()
      const result = await deadline(scope, 12_000, (stop) => (fixture ?? fetchPublic)(url, stop, kind))
      // Un fichier en panne ne dit rien du site entier. resource-check.ts en tient compte.
      if (kind !== 'file') {
        if (result.status === 429) reasons.add('rate-limit')
        if (result.status === 503) reasons.add('unavailable')
      }
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(result.headers ?? {})) {
        if (value !== undefined) headers[key.toLowerCase()] = value
      }
      const body = result.body ?? ''
      checkSize(body)
      return { status: result.status, headers, body, ms: result.ms }
    })
    // Chromium can ask for multiple resources at once. Pace every network request together.
    serial = task.then(
      () => {},
      () => {},
    )
    return task
  }
  const read: Read = async (url, resource, scope) => {
    const reply = await request(url, resource ? 'resource' : 'html', scope)
    const { status, headers, ms } = reply
    checkEncoding(headers['content-encoding'], !resource)
    let { body } = reply
    if (body.length && isGzip(headers['content-encoding']))
      body = inflate(Buffer.from(body), 'Document décompressé de plus de 2 Mio.')
    const bytes = Buffer.byteLength(body)
    if (typeof body === 'string') return { status, headers, body, bytes, ms }
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(headers['content-type'] ?? '')?.[1]
    const text = new TextDecoder(resource ? 'utf-8' : charset || 'utf-8').decode(body)
    checkSize(text)
    return { status, headers, body: text, bytes, ms }
  }
  return {
    read,
    readDocument: (url: string) => request(url, 'sitemap'),
    readFile: (url: string) => request(url, 'file'),
    setDelay: (value: number) => {
      delay = Math.max(delay, value)
    },
  }
}

async function rendered(
  render: NonNullable<CrawlOptions['render']>,
  url: string,
  body: string,
  read: Read,
  allowed: (url: string) => boolean,
  signal?: AbortSignal,
) {
  return deadline(signal, 30_000, async (stop) => {
    let requests = 0
    let bytes = 0
    const html = await render(url, body, stop, async (target) => {
      if (++requests > 16 || !allowed(target))
        throw new Error('Ressource hors périmètre ou budget dépassé.')
      const response = await read(target, true, stop)
      bytes += Buffer.byteLength(response.body)
      if (bytes > 16 * 1024 * 1024) throw new Error('Budget de ressources dépassé.')
      return response
    })
    if (typeof html !== 'string' || Buffer.byteLength(html) > maxBytes)
      throw new Error('Rendu trop volumineux.')
    return html
  })
}

async function run(seed: string, options: CrawlOptions, fixture?: RawTransport): Promise<Crawl> {
  const { signal, finish, onPage, limit = 20, render } = options
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
    throw new Error('La limite doit être un entier de 1 à 10 000.')
  }
  signal?.throwIfAborted()
  const start = startUrl(seed)
  const trusted = (url: string) => {
    if (typeof url !== 'string') return false
    const target = resolveUrl(url)
    return target?.origin === start.origin && target.href === url
  }
  let sitemapUrl = options.sitemap ? resolveUrl(options.sitemap)?.href : undefined
  if (options.sitemap && (!sitemapUrl || !trusted(sitemapUrl)))
    throw new Error('Le sitemap doit avoir la même origine que le site.')
  if (options.discoverSitemap && (options.checkpoint || options.frontier))
    throw new Error('Indique le sitemap pour une exploration avec reprise.')
  const javascript = Boolean(render)
  const settings = {
    seed: start.href,
    limit,
    sitemap: sitemapUrl,
    javascript,
    ...(options.resources ? { resources: true as const } : {}),
  }
  const checkpoint = options.checkpoint ? new Checkpoint(options.checkpoint, settings) : undefined
  try {
    const restored = checkpoint?.restore(settings, trusted)
    const pages = restored?.pages ?? []
    const queue = restored?.queue ?? [{ url: start.href, depth: 0 }]
    const reasons = restored?.reasons ?? new Set<string>()
    const known = new Set(queue.map((job) => job.url))
    let sitemap = restored?.sitemap
    let bytes = restored?.bytes ?? 0
    const spent = pages.reduce((n, page) => n + page.links.length, 0)
    let linksRemaining = Math.min(100_000, Math.max(10_000, limit * 100)) - spent
    const stopped = () => reasons.has('rate-limit') || reasons.has('unavailable')
    const result = (created: string): Crawl => ({
      seed: start.href,
      pages,
      truncated: reasons.size > 0,
      created,
      limit,
      rulesVersion,
      reasons: [...reasons],
      javascript,
      ...(sitemap ? { sitemap } : {}),
    })
    if (restored?.finished) return result(restored.finished)
    // A worker can stop after its final page commit but before the finish marker.
    if (stopped() || (pages.length === queue.length && (!sitemapUrl || sitemap))) {
      const created = new Date().toISOString()
      checkpoint?.finish(created, reasons)
      return result(created)
    }

    const native = options.frontier
      ? await nativeFrontier(
          options.frontier,
          {
            seed: start.href,
            limit,
            queue,
            done: pages.length,
            spent,
            sitemap: !!sitemapUrl && !sitemap,
          },
          known,
          trusted,
        )
      : undefined

    function discover(urls: string[], depth: number): Job[] {
      const jobs: Job[] = []
      for (const url of urls) {
        if (known.has(url) || !trusted(url)) continue
        if (known.size >= limit) {
          reasons.add('limit')
          break
        }
        known.add(url)
        jobs.push({ url, depth })
      }
      queue.push(...jobs)
      return jobs
    }

    const { read, readDocument, readFile, setDelay } = transport(fixture, trusted, reasons, signal)
    let robots
    try {
      robots = await rulesFor(start.origin, read)
    } catch (error) {
      if (failureOf(error) === 'tls')
        throw new Error(
          'Certificat HTTPS non vérifiable pour robots.txt. Vérifie la chaîne de certificats du site.',
        )
    }
    signal?.throwIfAborted()
    const rules = robots?.rules
    const delay = (rules?.getCrawlDelay(bot) ?? 0) * 1000
    if (!rules || delay > 30_000) {
      if (pages.length)
        throw new Error(
          'Reprise interrompue, robots.txt est inaccessible ou demande un délai trop long.',
        )
      const page = emptyPage(start.href, 0)
      page.error = 'robots-unavailable'
      reasons.add(page.error)
      pages.push(page)
      onPage?.(page)
      return result(new Date().toISOString())
    }
    setDelay(delay)
    const allowed = (url: string) => trusted(url) && rules.isAllowed(url, bot) === true
    if (options.discoverSitemap && !sitemapUrl)
      sitemapUrl = rules
        .getSitemaps()
        .map((raw) => resolveUrl(raw)?.href)
        .find((url) => url && allowed(url))

    const checkResources = options.resources
      ? resourceChecker({
          pages,
          rules,
          trusted,
          allowed,
          read: readFile,
          halted: () => stopped() || !!finish?.aborted,
          signal,
          onResource: options.onResource,
        })
      : undefined

    // La page de départ est toujours lue. Un audit vide n’aurait aucune preuve à conserver.
    function interrupted() {
      if (!finish?.aborted || !pages.length) return false
      reasons.add('stopped')
      return true
    }

    while (!stopped()) {
      signal?.throwIfAborted()
      const job = native ? native.next : queue[pages.length]
      if (!job) {
        // Natural navigation has priority over URLs discovered only through the sitemap.
        if (!sitemapUrl || sitemap || interrupted()) break
        sitemap = await readSitemap(
          sitemapUrl,
          start.origin,
          readDocument,
          allowed,
          signal,
          interrupted,
        )
        if (sitemap.errors.length) reasons.add('sitemap')
        const step = native ? await native.sitemap(sitemap.urls) : undefined
        if (step?.limited) reasons.add('limit')
        const discovered = step?.jobs ?? discover(sitemap.urls, 0)
        checkpoint?.sitemap(sitemap, discovered, reasons)
        continue
      }
      if (interrupted()) break

      const { url, depth } = job
      const page = emptyPage(url, depth)
      page.geo = { bots: botRules(rules, url) }
      page.searchBlocked = blockedEngines(rules, url)
      if (!pages.length) page.site = robots!.site
      if (!allowed(url)) page.error = 'robots'
      else {
        try {
          const { status, headers, body, bytes, ms } = await read(url, false)
          page.status = status
          page.contentType = mediaType(headers['content-type'] ?? 'text/html')
          page.noindex = headerDirective(headers['x-robots-tag'] ?? '', 'noindex')
          if (redirectCodes.has(status)) {
            page.redirect = resolveUrl(headers.location, url)?.href ?? ''
          } else if (status >= 200 && status < 300 && isHtml(page.contentType)) {
            page.http = pageHttp(headers, bytes, ms)
            const html =
              render && status === 200 ? await rendered(render, url, body, read, allowed, signal) : body
            const found = extract(page, html, start.origin, reasons)
            await checkResources?.(page, found)
          }
        } catch (error) {
          signal?.throwIfAborted()
          page.error = render && page.status === 200 ? 'render' : failureOf(error)
          reasons.add(page.error)
        }
      }
      // The desktop rejects a failed first request. Keep its frontier retryable.
      if (!pages.length && ['fetch', 'tls', 'size'].includes(page.error)) {
        pages.push(page)
        onPage?.(page)
        return result(new Date().toISOString())
      }
      const step = native ? await native.page(page, linksRemaining) : undefined
      const keep = step?.keep ?? linksRemaining
      if (page.links.length > keep) {
        reasons.add('link-budget')
        page.linksTruncated = true
        page.links.length = keep
        const nofollow = page.technical?.nofollowLinks
        if (nofollow) page.technical!.nofollowLinks = nofollow.filter((i) => i < keep)
      }
      const json = JSON.stringify(page)
      bytes += Buffer.byteLength(json)
      if (bytes > pageBudget) {
        reasons.add('storage-budget')
        break
      }
      linksRemaining -= page.links.length
      pages.push(page)
      if (step?.limited) reasons.add('limit')
      const discovered = step?.jobs ?? discover(page.redirect ? [page.redirect] : page.links, depth + 1)
      checkpoint?.page(pages.length, json, discovered, reasons)
      onPage?.(page)
      signal?.throwIfAborted()
    }
    const created = new Date().toISOString()
    checkpoint?.finish(created, reasons)
    return result(created)
  } finally {
    checkpoint?.close()
  }
}

export function crawl(seed: string, options: CrawlOptions = {}): Promise<Crawl> {
  return run(seed, options)
}

/** For simulations only. Every request, including robots.txt, goes through the supplied function. */
export function crawlWithTransport(
  seed: string,
  transport: RawTransport,
  options: CrawlOptions = {},
): Promise<Crawl> {
  return run(seed, options, transport)
}
