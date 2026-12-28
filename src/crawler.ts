import robotsParser from 'robots-parser'
import { servedUrl, startUrl } from './address.ts'
import { Checkpoint, pageBudget, rulesVersion, type Job } from './checkpoint.ts'
import { nativeFrontier, type FrontierRequest } from './frontier.ts'
import { BodyError, failureOf, isGzip, isHtml, maxBytes, mediaType, redirectCodes } from './decode.ts'
import { readSitemap } from './sitemap.ts'
import { blockedEngines, botRules } from './geo-collect.ts'
import { emptyPage, extract, headerDirective } from './extract.ts'
import { resourceChecker } from './resource-check.ts'
import { departure, ServerError, silence } from './server.ts'
import {
  bot,
  deadline,
  transport,
  type RawTransport,
  type Read,
  type ReadResource,
} from './transport.ts'
import type { Crawl, Page, PageHttp, Server } from './types.ts'
import { mapping, resolveUrl, type Home } from './urls.ts'

export type { ReadResource, Transport } from './transport.ts'

export type CrawlOptions = {
  /** Serveur local ou préproduction, situé par locate(). Il reçoit toutes les requêtes. */
  server?: Server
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
  /** Attente d’un serveur local ou privé qui redémarre, en millisecondes. 15 secondes par défaut. */
  restart?: number
  render?: (
    url: string,
    html: string,
    signal: AbortSignal,
    read: ReadResource,
    budget: RenderBudget,
  ) => Promise<string>
}

/** Ce que les scripts d’une page peuvent demander, et le temps qu’ils ont pour finir. */
export type RenderBudget = { requests: number; bytes: number; ms: number }
const mebi = 1024 * 1024
// Un serveur de développement livre chaque module à part, sans le réduire.
export const renderBudget = (own: boolean): RenderBudget =>
  own
    ? { requests: 2000, bytes: 128 * mebi, ms: 60_000 }
    : { requests: 12, bytes: 8 * mebi, ms: 24_000 }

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

async function rulesFor(origin: string, read: Read) {
  const robots = origin + '/robots.txt'
  let url = robots
  for (let hop = 0; hop <= 5; hop++) {
    const { status, headers, body } = await read(url, 'resource')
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

// Avec ces en-têtes, une page annonce qu’elle attend un morceau de page ou des données. Sans eux, le
// serveur d’une page htmx renverrait la page entière. Rien d’autre ne part, ni cookie ni jeton.
const relayed = /^(?:accept|x-requested-with|hx-request|hx-target|turbo-frame|x-pjax)$/i
const relay = (headers: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => relayed.test(name) && /^[ -~]{1,200}$/.test(value),
    ),
  )

// Le rendu se fait à l’adresse du serveur, comme dans le navigateur de la personne.
async function rendered(
  render: NonNullable<CrawlOptions['render']>,
  url: string,
  body: string,
  read: Read,
  home: Home,
  allowed: (url: string) => boolean,
  budget: RenderBudget,
  signal?: AbortSignal,
) {
  // Le moteur de rendu s’arrête de lui-même à la fin du temps prévu. Au-delà, il est abandonné.
  return deadline(signal, budget.ms + 6000, async (stop) => {
    let requests = 0
    let bytes = 0
    const load: ReadResource = async (raw, headers = {}) => {
      const target = URL.parse(raw)
      if (++requests > budget.requests || !target || !allowed(home(target).href))
        throw new Error('Ressource hors périmètre ou budget dépassé.')
      const response = await read(home(target).href, 'script', stop, relay(headers))
      bytes += Buffer.byteLength(response.body)
      if (bytes > budget.bytes) throw new Error('Budget de ressources dépassé.')
      return response
    }
    const html = await render(url, body, stop, load, budget)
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
  const { server } = options
  const start = server ? servedUrl(seed, server) : startUrl(seed)
  const links = mapping(start.origin, server)
  // La personne explore son propre serveur. Son robots.txt décrit le site, sans lui en fermer l’accès.
  const own = !!server && server.network !== 'public'
  const trusted = (url: string) => {
    if (typeof url !== 'string') return false
    const target = resolveUrl(url)
    return target?.origin === start.origin && target.href === url
  }
  let sitemapUrl = options.sitemap
    ? resolveUrl(options.sitemap, undefined, links.home)?.href
    : undefined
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
    ...(server ? { server } : {}),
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
      ...(server ? { server } : {}),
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

    const { read, readDocument, readFile, setDelay, gone } = transport({
      trusted,
      reasons,
      signal,
      network: server?.network,
      links,
      restart: options.restart,
      fixture,
    })
    // Les pages restantes attendent une reprise. Elles n’ont pas échoué.
    const checkPresence = () => {
      const address = gone()
      if (server && address) throw departure(server, address)
    }
    let robots: Awaited<ReturnType<typeof rulesFor>> = null
    try {
      robots = await rulesFor(start.origin, read)
    } catch (error) {
      signal?.throwIfAborted()
      // Un fichier trop lourd ou mal encodé vient d’un serveur qui répond.
      if (own && !(error instanceof BodyError)) throw silence(server, error)
      if (failureOf(error) === 'tls')
        throw new Error(
          'Certificat HTTPS non vérifiable pour robots.txt. Vérifie la chaîne de certificats du site.',
        )
    }
    signal?.throwIfAborted()
    // Sur son propre serveur, robots.txt n’arrête rien. La page de départ dira s’il est disponible.
    if (own) for (const reason of ['rate-limit', 'unavailable']) reasons.delete(reason)
    // Une préproduction refuse souvent tout le site aux moteurs. Ce n’est pas le fichier en ligne.
    const closed =
      !!server &&
      [bot, 'Googlebot'].some((agent) => robots?.rules.isAllowed(start.origin + '/', agent) === false)
    const rules =
      own && (closed || !robots) ? robotsParser(start.origin + '/robots.txt', '') : robots?.rules
    // Règles attribuées au site en ligne. Sans elles, l’accès des moteurs reste inconnu.
    const published = closed ? undefined : robots?.rules
    const delay = server?.network === 'local' ? 0 : (rules?.getCrawlDelay(bot) ?? 0) * 1000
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
      sitemapUrl = robots?.rules
        .getSitemaps()
        .map((raw) => resolveUrl(raw, undefined, links.home)?.href)
        .find((url) => url && allowed(url))

    const checkResources = options.resources
      ? resourceChecker({
          pages,
          rules: published,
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
          server && links.home,
        )
        checkPresence()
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
      page.geo = { bots: botRules(published, url) }
      if (published) page.searchBlocked = blockedEngines(published, url)
      if (!pages.length && robots) page.site = { ...robots.site, ...(closed ? { closed } : {}) }
      if (!allowed(url)) page.error = 'robots'
      else {
        try {
          const { status, headers, body, bytes, ms } = await read(url, 'html')
          page.status = status
          page.contentType = mediaType(headers['content-type'] ?? 'text/html')
          page.noindex = headerDirective(headers['x-robots-tag'] ?? '', 'noindex')
          if (redirectCodes.has(status)) {
            page.redirect = resolveUrl(headers.location, url)?.href ?? ''
          } else if (status >= 200 && status < 300 && isHtml(page.contentType)) {
            page.http = pageHttp(headers, bytes, ms)
            const html =
              render && status === 200
                ? await rendered(
                    render,
                    links.address(url),
                    body,
                    read,
                    links.home,
                    allowed,
                    renderBudget(own),
                    signal,
                  )
                : body
            const found = extract(page, html, start.origin, reasons, server && links.home)
            await checkResources?.(page, found)
          }
        } catch (error) {
          signal?.throwIfAborted()
          page.error = render && page.status === 200 ? 'render' : failureOf(error)
          reasons.add(page.error)
        }
        checkPresence()
      }
      // Vers HTTPS ou vers le site en ligne, cette redirection désigne ici la même page.
      if (server && !pages.length && page.redirect === url)
        throw new ServerError(
          `${server.origin} redirige vers HTTPS ou vers le site en ligne. Indique son adresse finale.`,
        )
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
    // Les fichiers de la dernière page n’ont pas tous été contrôlés.
    if (finish?.aborted && pages.at(-1)?.resources?.unchecked) reasons.add('stopped')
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
