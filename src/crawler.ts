import robotsParser from 'robots-parser'
import { servedUrl, startUrl } from './address.ts'
import { Checkpoint, clearCheckpoint, pageBudget, rulesVersion, type Job } from './checkpoint.ts'
import { nativeFrontier, type FrontierRequest } from './frontier.ts'
import { BodyError, failureOf, isGzip, isHtml, maxBytes, mediaType, redirectCodes } from './decode.ts'
import { readSitemap } from './sitemap.ts'
import { blockedEngines, botRules } from './geo-collect.ts'
import { emptyPage, extract, headerDirective } from './extract.ts'
import { linkChecker } from './link-check.ts'
import { fitProse } from './prose.ts'
import { resourceChecker } from './resource-check.ts'
import { cleaner, firstUrls, scopeOptions, within, type ScopeOptions } from './scope.ts'
import { checkLogin, departure, locked, LockedError, ServerError, silence } from './server.ts'
import {
  bot,
  deadline,
  mobileAgent,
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
  /** Contrôler aussi les liens vers d’autres sites. */
  external?: boolean
  /** Fichier ou lien externe en cours de contrôle. */
  onResource?: (url: string) => void
  /** Liste d’URL, dossiers et paramètres ignorés. Sans eux, la visite suit tous les liens du site. */
  scope?: ScopeOptions
  /** Se présenter comme un téléphone. */
  mobile?: boolean
  /** identifiant:mot de passe d’un site protégé. Il n’est écrit nulle part. */
  login?: string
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
export type RenderBudget = {
  requests: number
  bytes: number
  ms: number
  /** Agent d’un téléphone. La page s’affiche alors sur un petit écran. */
  agent?: string
}
const mebi = 1024 * 1024
// Un serveur de développement livre chaque module à part, sans le réduire.
export const renderBudget = (own: boolean, mobile = false): RenderBudget => ({
  ...(own
    ? { requests: 2000, bytes: 128 * mebi, ms: 60_000 }
    : { requests: 12, bytes: 8 * mebi, ms: 24_000 }),
  ...(mobile ? { agent: mobileAgent } : {}),
})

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

async function rulesFor(origin: string, read: Read, refused: () => Error) {
  const robots = origin + '/robots.txt'
  let url = robots
  for (let hop = 0; hop <= 5; hop++) {
    const { status, headers, body } = await read(url, 'resource')
    if (status === 401) throw refused()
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
  const { server, mobile, login } = options
  const scope = scopeOptions(options.scope)
  if (scope && options.frontier) throw new Error('Cette file de crawl lit toujours tout le site.')
  const clean = cleaner(scope?.ignore)
  const start = clean(server ? servedUrl(seed, server) : startUrl(seed))
  const links = mapping(start.origin, server)
  const contact = server ?? { origin: start.origin, network: 'public' as const }
  if (login) checkLogin(login, contact)
  const refused = () => locked(contact.origin, !!login)
  // La personne explore son propre serveur. Son robots.txt décrit le site, sans lui en fermer l’accès.
  const own = !!server && server.network !== 'public'
  const trusted = (url: string) => {
    if (typeof url !== 'string') return false
    const target = resolveUrl(url)
    return target?.origin === start.origin && target.href === url
  }
  // Un autre site garde ses paramètres. Eux seuls disent quelle page il doit afficher.
  const follow: Home = (url) => {
    const found = links.home(url)
    return found.origin === start.origin ? clean(found) : found
  }
  const { list, ...folders } = scope ?? {}
  const chosen = within(folders, start.origin)
  const inside = (url: string, entry?: boolean) => trusted(url) && chosen(url, entry)
  const first = firstUrls(start, scope, limit, follow)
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
    ...(options.external ? { external: true as const } : {}),
    ...(mobile ? { mobile: true as const } : {}),
    ...(login ? { login: true as const } : {}),
    ...(scope ? { scope } : {}),
    ...(server ? { server } : {}),
  }
  const jobs = first.map((url) => ({ url, depth: 0 }))
  const checkpoint = options.checkpoint ? new Checkpoint(options.checkpoint, settings, jobs) : undefined
  try {
    const restored = checkpoint?.restore(settings, trusted)
    const started = restored ? restored.started : new Date().toISOString()
    const pages = restored?.pages ?? []
    const queue = restored?.queue ?? jobs
    const reasons = restored?.reasons ?? new Set<string>()
    const known = new Set(queue.map((job) => job.url))
    // Beaucoup d’accueils redirigent vers une langue. Cette page reste le départ de la visite.
    let entry = start.href
    const arrive = ({ url, redirect }: Page) => {
      if (url !== entry || !redirect) return false
      entry = redirect
      return true
    }
    pages.forEach(arrive)
    let sitemap = restored?.sitemap
    let bytes = restored?.bytes ?? 0
    let prosed = pages.reduce((n, { prose }) => n + (prose?.length ?? 0), 0)
    const spent = pages.reduce((n, page) => n + page.links.length, 0)
    let linksRemaining = Math.min(100_000, Math.max(10_000, limit * 100)) - spent
    const stopped = () => reasons.has('rate-limit') || reasons.has('unavailable')
    const result = (created: string): Crawl => ({
      seed: start.href,
      pages,
      truncated: reasons.size > 0,
      ...(started ? { started } : {}),
      created,
      limit,
      rulesVersion,
      reasons: [...reasons],
      javascript,
      ...(mobile ? { mobile: true as const } : {}),
      ...(scope ? { scope: { ...(list ? { list: first.length - 1 } : {}), ...folders } } : {}),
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

    function discover(urls: string[], depth: number, entry = false): Job[] {
      const jobs: Job[] = []
      for (const url of urls) {
        if (known.has(url) || !inside(url, entry)) continue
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

    const { read, readDocument, readFile, readLink, setDelay, gone } = transport({
      trusted,
      reasons,
      signal,
      network: server?.network,
      links,
      restart: options.restart,
      mobile,
      login,
      fixture,
    })
    // Les pages restantes attendent une reprise. Elles n’ont pas échoué.
    const checkPresence = () => {
      const address = gone()
      if (server && address) throw departure(server, address)
    }
    let robots: Awaited<ReturnType<typeof rulesFor>> = null
    try {
      robots = await rulesFor(start.origin, read, refused)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof ServerError) throw error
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

    // robots.txt suffit à savoir si le site répond, donc si la connexion marche.
    const online = () =>
      readLink(start.origin + '/robots.txt').then(
        () => true,
        () => {
          signal?.throwIfAborted()
          return false
        },
      )
    const checkLinks = options.external
      ? linkChecker({
          pages,
          halted: () => stopped() || !!finish?.aborted,
          online: own ? undefined : online,
          signal,
          onResource: options.onResource,
          fixture,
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
          follow,
        )
        checkPresence()
        if (sitemap.errors.length) reasons.add('sitemap')
        const step = native ? await native.sitemap(sitemap.urls) : undefined
        if (step?.limited) reasons.add('limit')
        // Une liste dit déjà ce qu’il faut lire. Le sitemap sert alors aux contrôles.
        const discovered = step?.jobs ?? discover(list ? [] : sitemap.urls, 0)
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
          if (status === 401 && !pages.length) throw refused()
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
                    renderBudget(own, mobile),
                    signal,
                  )
                : body
            const found = extract(page, html, start.origin, reasons, server && links.home, follow)
            await checkResources?.(page, found)
            await checkLinks?.(page, found)
          }
        } catch (error) {
          signal?.throwIfAborted()
          if (error instanceof ServerError) throw error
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
      prosed = fitProse(page, prosed)
      const json = JSON.stringify(page)
      // Les relevés de mots ont leur propre place. La visite va aussi loin que sans eux.
      bytes += Buffer.byteLength(json) - (page.prose?.length ?? 0)
      if (bytes > pageBudget) {
        reasons.add('storage-budget')
        break
      }
      linksRemaining -= page.links.length
      pages.push(page)
      if (step?.limited) reasons.add('limit')
      const next = page.redirect ? [page.redirect] : list ? [] : page.links
      const discovered = step?.jobs ?? discover(next, depth + 1, arrive(page))
      checkpoint?.page(pages.length, json, discovered, reasons)
      onPage?.(page)
      signal?.throwIfAborted()
    }
    // Les fichiers ou les liens externes de la dernière page n’ont pas tous été contrôlés.
    const last = pages.at(-1)
    if (finish?.aborted && (last?.resources?.unchecked || last?.outbound?.unchecked))
      reasons.add('stopped')
    const created = new Date().toISOString()
    checkpoint?.finish(created, reasons)
    return result(created)
  } catch (error) {
    // Rien n’a été lu. La visite recommencera avec un identifiant, elle n’attend pas une reprise.
    if (error instanceof LockedError && checkpoint?.fresh) {
      checkpoint.close()
      await clearCheckpoint(options.checkpoint!)
    }
    throw error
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
