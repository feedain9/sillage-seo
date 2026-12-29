// Liens vers d’autres sites. Chacun est demandé une seule fois par crawl, juste après la première
// page qui l’affiche. Seul le statut de sa destination est lu, jamais son contenu.
import robotsParser from 'robots-parser'
import { failureOf, redirectCodes } from './decode.ts'
import { maxResources, type FoundResources } from './technical-collect.ts'
import { bot, transport, type RawTransport } from './transport.ts'
import type { Page, PageLink } from './types.ts'
import { resolveUrl, unowned } from './urls.ts'

type Options = {
  /** Pages déjà lues. Une reprise y retrouve les liens contrôlés, dans le même ordre. */
  pages: Page[]
  /** La visite se termine. Les liens restants sont comptés sans être demandés. */
  halted: () => boolean
  /** Le site exploré répond encore. Absent pour un serveur local ou privé, qui répond sans Internet. */
  online?: () => Promise<boolean>
  signal?: AbortSignal
  onResource?: (url: string) => void
  /** Simulation. Elle reçoit toutes les requêtes, robots.txt compris. */
  fixture?: RawTransport
}
type Rules = ReturnType<typeof robotsParser>
type Cause = PageLink['error']
/** Un site garde son propre rythme, et la panne qui empêche de le redemander. */
type Host = ReturnType<typeof transport> & { cause: Cause; rules?: Promise<Rules | Cause> }

/** Sites contactés en même temps. Chacun ne reçoit qu’une requête à la fois. */
const parallel = 6
const maxHops = 5
const longestDelay = 30_000

function causeOf(error: unknown): Cause {
  if (error instanceof Error && 'code' in error && error.code === 'ENOTFOUND') return 'dns'
  return failureOf(error) === 'tls' ? 'tls' : 'fetch'
}

export function linkChecker({ pages, halted, online, signal, onResource, fixture }: Options) {
  const known = new Map<string, number>()
  for (const page of pages)
    for (const { url } of page.outbound?.checked ?? []) known.set(url, known.size)
  const hosts = new Map<string, Host>()
  /** Un domaine vient de manquer. Sans connexion, ils manqueraient tous. */
  let doubt = false

  function hostAt(origin: string) {
    let host = hosts.get(origin)
    if (!host) {
      const trusted = (url: string) => URL.parse(url)?.origin === origin
      host = { ...transport({ trusted, reasons: new Set(), signal, fixture }), cause: '' }
      hosts.set(origin, host)
    }
    return host
  }
  /** Réponse d’un site, ou null. Une fois muet, il n’est plus demandé. */
  async function ask<T>(host: Host, send: () => Promise<T>) {
    if (host.cause) return null
    try {
      return await send()
    } catch (error) {
      signal?.throwIfAborted()
      host.cause ||= causeOf(error)
      doubt ||= host.cause === 'dns'
      return null
    }
  }

  /** Une panne de robots.txt ferme le site. Son absence l’ouvre, comme pour Google. */
  async function rulesOf(origin: string): Promise<Rules | Cause> {
    const robots = origin + '/robots.txt'
    let url = robots
    for (let hop = 0; hop <= maxHops; hop++) {
      const at = new URL(url)
      if (!reachable(at)) return 'robots'
      const host = hostAt(at.origin)
      const reply = await ask(host, () => host.read(url, 'resource'))
      if (!reply) return at.origin === origin ? host.cause : 'robots'
      const { status, headers, body } = reply
      if (status === 429 || status >= 500) return 'robots'
      const next = redirectCodes.has(status) ? resolveUrl(headers.location, url) : null
      if (next) {
        url = next.href
        continue
      }
      const rules = robotsParser(robots, status >= 200 && status < 300 ? body : '')
      const delay = (rules.getCrawlDelay(bot) ?? 0) * 1000
      if (delay > longestDelay) return 'robots'
      hostAt(origin).setDelay(delay)
      return rules
    }
    return robotsParser(robots, '')
  }

  async function check(first: string): Promise<PageLink> {
    const failed = (error: Cause): PageLink => ({ url: first, status: null, error })
    let url = first
    for (let hop = 0; hop <= maxHops; hop++) {
      const at = new URL(url)
      if (!reachable(at)) break
      const host = hostAt(at.origin)
      const rules = await (host.rules ??= rulesOf(at.origin))
      if (typeof rules === 'string') return failed(rules)
      if (rules.isAllowed(url, bot) === false) return failed('robots')
      const reply = await ask(host, () => host.readLink(url))
      if (!reply) return failed(host.cause)
      const { status, headers } = reply
      const next = redirectCodes.has(status) ? resolveUrl(headers.location, url) : null
      if (!next) return { url: first, status, error: '' }
      url = next.href
    }
    return failed('fetch')
  }

  return async (page: Page, { outbound }: FoundResources) => {
    const fresh = [...outbound]
      .filter((url) => !known.has(url) && reachable(new URL(url)))
      .slice(0, maxResources - known.size)
    // Les liens d’un même site se suivent. Les autres n’attendent pas.
    const bySite = new Map<string, string[]>()
    for (const url of fresh) {
      const { origin } = new URL(url)
      bySite.set(origin, [...(bySite.get(origin) ?? []), url])
    }
    const found = new Map<string, PageLink>()
    const waiting = bySite.values()
    async function work() {
      for (const urls of waiting)
        for (const url of urls) {
          if (halted()) return
          onResource?.(url)
          found.set(url, await check(url))
        }
    }
    await Promise.all(Array.from({ length: Math.min(parallel, bySite.size) }, work))
    signal?.throwIfAborted()
    // La connexion est perdue. Ces sites existent peut-être, et une autre page peut les redemander.
    if (doubt && online && (halted() || !(await online()))) {
      for (const [origin, { cause }] of hosts) if (cause === 'dns') hosts.delete(origin)
      for (const link of found.values()) if (link.error === 'dns') link.error = 'fetch'
    }
    doubt = false
    const checked = fresh.flatMap((url) => found.get(url) ?? [])
    for (const { url } of checked) known.set(url, known.size)
    const used = [...outbound].flatMap((url) => known.get(url) ?? []).sort((a, b) => a - b)
    page.outbound = { checked, used, unchecked: outbound.size - used.length }
  }
}

/** Une page ne choisit pas un port. Un nom de réseau local ou une adresse IP ne sont jamais demandés. */
const reachable = (url: URL) => !url.port && !unowned(url)
