import { createHash } from 'node:crypto'
import { lookup, type LookupAddress } from 'node:dns'
import * as http from 'node:http'
import * as https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import ipaddr from 'ipaddr.js'
import { parse, type DefaultTreeAdapterTypes as Dom } from 'parse5'
import robotsParser from 'robots-parser'
import { Checkpoint, pageBudget, type Job } from './checkpoint.ts'
import { nativeFrontier, type FrontierRequest } from './frontier.ts'
import { BodyError, checkEncoding, checkSize, maxBytes } from './decode.ts'
import { readSitemap } from './sitemap.ts'
import { botRules, collectGeo } from './geo-collect.ts'
import type { Crawl, Page } from './types.ts'

const bot = 'SillageBot'
const rulesVersion = '0.4'
const maxLinks = 1000
const redirectCodes = new Set([301, 302, 303, 307, 308])

export type CrawlOptions = {
  frontier?: FrontierRequest
  limit?: number
  signal?: AbortSignal
  onPage?: (page: Page) => void
  checkpoint?: string
  sitemap?: string
  render?: (url: string, html: string, signal: AbortSignal, read: ReadResource) => Promise<string>
}

type Reply<T> = { status: number; headers?: Record<string, string | undefined>; body?: T }
type Resource = { status: number; headers: Record<string, string>; body: string }
export type ReadResource = (url: string) => Promise<Resource>
export type Transport<T = string> = (url: string, signal: AbortSignal) => Promise<Reply<T>>
type RawTransport = Transport<string | Uint8Array>
type Kind = 'html' | 'resource' | 'sitemap'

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

function resolveUrl(raw: string | undefined, base?: string): URL | null {
  if (!raw?.trim() || raw.length > 4096) return null
  const url = URL.parse(raw, base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
  url.hash = ''
  return url.href.length <= 4096 ? url : null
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

function isHtml(type: string): boolean {
  return type === 'text/html' || type === 'application/xhtml+xml'
}

function mediaType(value: string): string {
  return value.split(';', 1)[0].trim().toLowerCase()
}

async function receive(res: http.IncomingMessage, kind: Kind): Promise<Reply<Uint8Array>> {
  const status = res.statusCode ?? 0
  const headers: Record<string, string> = {}
  for (const key of ['content-type', 'location', 'x-robots-tag']) {
    headers[key] = String(res.headers[key] ?? '')
  }
  // Don't buffer downloads or redirect bodies. Only successful documents need parsing.
  if (
    status < 200 ||
    status >= 300 ||
    (kind === 'html' && !isHtml(mediaType(headers['content-type'])))
  ) {
    res.destroy()
    return { status, headers }
  }
  try {
    const encoding = res.headers['content-encoding']
    checkEncoding(encoding, kind === 'sitemap')
    if (encoding) headers['content-encoding'] = encoding
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res) {
      size += chunk.length
      if (size > maxBytes) throw new BodyError('Document de plus de 2 Mio.')
      chunks.push(chunk)
    }
    return { status, headers, body: Buffer.concat(chunks, size) }
  } finally {
    res.destroy()
  }
}

function fetchPublic(url: string, signal: AbortSignal, kind: Kind): Promise<Reply<Uint8Array>> {
  const client = url.startsWith('https:') ? https : http
  const gzip = kind === 'sitemap' && !/\.gz$/i.test(new URL(url).pathname)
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
      (res) => receive(res, kind).then(resolve, reject),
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

function noindex(value: string): boolean {
  return value
    .toLowerCase()
    .split(/[\s,]+/)
    .some((token) => token === 'noindex' || token === 'none')
}

function headerNoindex(value: string): boolean {
  // A named agent scopes all following directives until the next named agent.
  let generic = true
  return value.split(',').some((rule) => {
    const scope = /^\s*([\w*-]+)\s*:\s*/.exec(rule)
    if (
      scope &&
      !['unavailable_after', 'max-snippet', 'max-video-preview', 'max-image-preview'].includes(
        scope[1].toLowerCase(),
      )
    ) {
      generic = scope[1] === '*'
      rule = rule.slice(scope[0].length)
    }
    return generic && noindex(rule)
  })
}

// Iterative traversal avoids a call-stack overflow on deeply nested markup.
function* descendants(root: Dom.ParentNode): Generator<Dom.ChildNode> {
  const stack = [...root.childNodes].reverse()
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node && ['script', 'style', 'template', 'noscript'].includes(node.tagName))
      continue
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
    }
  }
}

function nodeText(root: Dom.Element): string {
  let text = ''
  for (const node of descendants(root)) {
    if ('value' in node) text += node.value
    if ('tagName' in node && node.tagName === 'br') text += ' '
    if (text.length >= 2048) break
  }
  return text.replace(/\s+/gu, ' ').trim().slice(0, 2048).toWellFormed()
}

function extract(page: Page, html: string, origin: string, reasons: Set<string>) {
  const links = new Set<string>()
  let base: string | undefined
  let insideBody = false
  const text: string[] = []
  const document = parse(html)
  for (const el of descendants(document)) {
    if (insideBody && 'value' in el) text.push(el.value)
    if (!('tagName' in el) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
    const attr = (name: string) => el.attrs.find((a) => a.name === name)?.value
    switch (el.tagName) {
      case 'body':
        insideBody = true
        break
      case 'base':
        if (attr('href') !== undefined) base ??= resolveUrl(attr('href'), page.url)?.href ?? page.url
        break
      case 'title':
        if (!page.title) page.title = nodeText(el)
        break
      case 'h1':
        if (page.h1.length < 50) page.h1.push(nodeText(el))
        else reasons.add('headings')
        break
      case 'meta': {
        const name = attr('name')?.trim().toLowerCase()
        const content = attr('content')?.trim() ?? ''
        if (name === 'description' && !page.description)
          page.description = content.slice(0, 2048).toWellFormed()
        if (name === 'robots') page.noindex ||= noindex(content)
        break
      }
      case 'link':
        if (!page.canonical && attr('rel')?.toLowerCase().split(/\s+/).includes('canonical')) {
          page.canonical = resolveUrl(attr('href'), base ?? page.url)?.href ?? ''
        }
        break
      case 'a':
      case 'area': {
        const target = resolveUrl(attr('href'), base ?? page.url)
        if (target?.origin !== origin || links.has(target.href)) break
        if (links.size < maxLinks) links.add(target.href)
        else {
          page.linksTruncated = true
          reasons.add('links')
        }
      }
    }
  }
  page.links = [...links]
  if (page.geo && page.status === 200)
    page.geo.document = collectGeo(document, origin, base ?? page.url)
  // Hash body text only. Keep neither the HTML nor the normalized text in the snapshot.
  const normalized = text.join(' ').normalize('NFC').replace(/\s+/gu, ' ').trim()
  page.wordCount = 0
  for (const _ of normalized.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\u002d]*/gu)) page.wordCount++
  if (page.wordCount) page.contentHash = createHash('sha256').update(normalized).digest('hex')
}

type Read = (url: string, resource: boolean, signal?: AbortSignal) => Promise<Resource>

async function rulesFor(origin: string, read: Read) {
  const robots = origin + '/robots.txt'
  let url = robots
  for (let hop = 0; hop <= 5; hop++) {
    const { status, headers, body } = await read(url, true)
    if (status === 404 || status === 410) return robotsParser(robots, '')
    if (status >= 200 && status < 300) return robotsParser(robots, body)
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
      if (result.status === 429) reasons.add('rate-limit')
      if (result.status === 503) reasons.add('unavailable')
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(result.headers ?? {})) {
        if (value !== undefined) headers[key.toLowerCase()] = value
      }
      const body = result.body ?? ''
      checkSize(body)
      return { status: result.status, headers, body }
    })
    // Chromium can ask for multiple resources at once. Pace every network request together.
    serial = task.then(
      () => {},
      () => {},
    )
    return task
  }
  const read: Read = async (url, resource, scope) => {
    const { status, headers, body } = await request(url, resource ? 'resource' : 'html', scope)
    checkEncoding(headers['content-encoding'], false)
    if (typeof body === 'string') return { status, headers, body }
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(headers['content-type'] ?? '')?.[1]
    const text = new TextDecoder(resource ? 'utf-8' : charset || 'utf-8').decode(body)
    checkSize(text)
    return { status, headers, body: text }
  }
  return {
    read,
    readDocument: (url: string) => request(url, 'sitemap'),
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
  const { signal, onPage, limit = 20, render } = options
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
  const sitemapUrl = options.sitemap ? resolveUrl(options.sitemap)?.href : undefined
  if (options.sitemap && (!sitemapUrl || !trusted(sitemapUrl)))
    throw new Error('Le sitemap doit avoir la même origine que le site.')
  const javascript = Boolean(render)
  const settings = { seed: start.href, limit, sitemap: sitemapUrl, javascript }
  const checkpoint = options.checkpoint
    ? new Checkpoint(options.checkpoint, settings, rulesVersion)
    : undefined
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

    const { read, readDocument, setDelay } = transport(fixture, trusted, reasons, signal)
    let rules
    try {
      rules = await rulesFor(start.origin, read)
    } catch (error) {
      if (isTlsError(error))
        throw new Error(
          'Certificat HTTPS non vérifiable pour robots.txt. Vérifie la chaîne de certificats du site.',
        )
      rules = null
    }
    signal?.throwIfAborted()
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

    while (!stopped()) {
      signal?.throwIfAborted()
      const job = native ? native.next : queue[pages.length]
      if (!job) {
        // Natural navigation has priority over URLs discovered only through the sitemap.
        if (!sitemapUrl || sitemap) break
        sitemap = await readSitemap(sitemapUrl, start.origin, readDocument, allowed, signal)
        if (sitemap.errors.length) reasons.add('sitemap')
        const step = native ? await native.sitemap(sitemap.urls) : undefined
        if (step?.limited) reasons.add('limit')
        const discovered = step?.jobs ?? discover(sitemap.urls, 0)
        checkpoint?.sitemap(sitemap, discovered, reasons)
        continue
      }

      const { url, depth } = job
      const page = emptyPage(url, depth)
      page.geo = { bots: botRules(rules, url) }
      if (!allowed(url)) page.error = 'robots'
      else {
        try {
          const { status, headers, body } = await read(url, false)
          page.status = status
          page.contentType = mediaType(headers['content-type'] ?? 'text/html')
          page.noindex = headerNoindex(headers['x-robots-tag'] ?? '')
          if (redirectCodes.has(status)) {
            page.redirect = resolveUrl(headers.location, url)?.href ?? ''
          } else if (status >= 200 && status < 300 && isHtml(page.contentType)) {
            const html =
              render && status === 200 ? await rendered(render, url, body, read, allowed, signal) : body
            extract(page, html, start.origin, reasons)
          }
        } catch (error) {
          signal?.throwIfAborted()
          page.error = render && page.status === 200 ? 'render' : isTlsError(error) ? 'tls' : 'fetch'
          reasons.add(page.error)
        }
      }
      // The desktop rejects a failed first request. Keep its frontier retryable.
      if (!pages.length && (page.error === 'fetch' || page.error === 'tls')) {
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

function isTlsError(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_(GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(
      String(error.code),
    )
  )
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
