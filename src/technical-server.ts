// Ce qu’un serveur local ou une préproduction ne permet pas d’affirmer sur le site en ligne.
// Un doute donne « non vérifié ». Il ne confirme ni un problème ni une correction.
import type { AuditCode } from './technical-rules.ts'
import type { Crawl, Page, Server } from './types.ts'

const set = (...codes: AuditCode[]) => new Set<AuditCode>(codes)
// L’hébergeur et la version de production règlent ces points. Un défaut relevé ici peut y disparaître.
const hosting = set(
  'hsts_missing',
  'csp_missing',
  'nosniff_missing',
  'frame_missing',
  'html_uncompressed',
  'html_large',
  'asset_uncompressed',
  'asset_uncached',
  'asset_heavy',
  'http_page',
  'local_url',
)
// robots.txt, noindex et nofollow protègent souvent une préproduction. Le site en ligne a les siens.
const access = set(
  'robots_blocked',
  'search_engine_blocked',
  'search_bot_blocked',
  'user_bot_blocked',
  'resource_blocked',
  'sitemap_blocked',
  'robots_missing',
  'robots_invalid',
  'robots_sitemap_missing',
)
const exclusion = set(
  'noindex',
  'noindex_canonical',
  'canonical_target_noindex',
  'hreflang_target_noindex',
  'sitemap_noindex',
)
// Ces contrôles comparent une adresse écrite dans la page à l’adresse publique du site.
const identity = set(
  'canonical_external',
  'canonical_insecure',
  'og_url_mismatch',
  'hreflang_self_missing',
  'sitemap_skipped',
)
// Ceux-ci demandent si la canonique d’une page, ou celle de sa cible, désigne une autre page.
const reference = set('canonical_homepage', 'noindex_canonical', 'sitemap_noncanonical')
const targetReference = set('canonical_chain', 'hreflang_noncanonical')

type Seen = Pick<Page, 'error' | 'status' | 'contentType' | 'noindex'>
const html = (p: Seen) => !p.error && p.status === 200 && /html/i.test(p.contentType)

/**
 * Toutes les pages portent noindex. La directive vise ce serveur, pas une page en particulier.
 * Une page lue seule ne permet pas de le dire.
 */
export function sealed({ server, pages }: Pick<Crawl, 'server'> & { pages: Seen[] }) {
  if (!server) return false
  const read = pages.filter(html)
  return read.length > 1 && read.every((p) => p.noindex)
}

/** Le même en-tête ferme souvent aussi tous les liens d’une préproduction. */
const unfollowed = (data: Crawl) =>
  sealed(data) &&
  data.pages.filter(html).every(({ technical, http }) => technical?.nofollow || http?.nofollow)

/** Nom du serveur qui répond à la place du site. Absent s’il est exploré sous sa propre adresse. */
export const servedBy = (seed: string, origin?: string) =>
  origin && new URL(seed).origin !== origin ? new URL(origin).host : undefined

/** Le serveur est exploré sous sa propre adresse. Celle du site en ligne reste inconnue. */
export const standalone = ({ seed, server }: Pick<Crawl, 'seed' | 'server'>) =>
  !!server && new URL(seed).origin === server.origin

/**
 * La canonique désigne une autre page. Sans l’adresse publique du site, le même chemin sur un autre
 * domaine reste la page elle-même.
 */
export function canonicalElsewhere(data: Pick<Crawl, 'seed' | 'server'>) {
  const alone = standalone(data)
  return ({ url, canonical }: Pick<Page, 'url' | 'canonical'>) => {
    if (!canonical || canonical === url) return false
    if (!alone) return true
    const from = new URL(url)
    const to = new URL(canonical)
    return to.origin === from.origin || to.pathname + to.search !== from.pathname + from.search
  }
}

/** Les pages sans ce qui ne tient qu’au serveur. Il ne doit en écarter aucune des autres contrôles. */
export function asPublished(data: Crawl): Crawl {
  const excluded = sealed(data)
  if (!excluded && !standalone(data)) return data
  const elsewhere = canonicalElsewhere(data)
  const closed = unfollowed(data)
  const open = <T extends { nofollow: boolean }>(signals?: T) =>
    signals && closed ? { ...signals, nofollow: false } : signals
  const pages = data.pages.map((page) => ({
    ...page,
    noindex: page.noindex && !excluded,
    canonical: page.canonical && (elsewhere(page) ? page.canonical : page.url),
    technical: open(page.technical),
    http: open(page.http),
  }))
  return { ...data, pages }
}

/** Doute sur un résultat obtenu, selon le contrôle et la page. Absent pour un site en ligne. */
export function doubts(data: Crawl) {
  const { server, pages, seed } = data
  if (!server) return
  const alone = standalone(data)
  const excluded = sealed(data)
  const detached = unfollowed(data)
  const robots = pages.find((p) => p.url === seed)?.site
  const closed = !robots || !!robots.closed
  const served = new Set(pages.filter((p) => p.serverUrls).map((p) => p.url))
  const outside = ({ canonical }: Page) => canonical && new URL(canonical).origin !== server.origin
  const foreign = new Set(alone ? pages.filter(outside).map((p) => p.url) : [])
  return (code: AuditCode, url: string, failed: boolean, target = '') => {
    // Une seule machine, sans cache partagé, qui compile parfois la page à la demande.
    if (code === 'slow_response') return true
    if (access.has(code)) return closed
    if (exclusion.has(code) && excluded) return true
    if (code === 'page_nofollow') return detached
    if (hosting.has(code)) return failed && server.network !== 'public'
    if (reference.has(code)) return foreign.has(url)
    if (targetReference.has(code)) return foreign.has(target)
    if (!identity.has(code)) return false
    if (alone) return code !== 'sitemap_skipped' || failed
    return !failed && (served.has(url) || (code === 'canonical_external' && !!server.declared))
  }
}

/** Avec l’article, pour entrer dans une phrase. */
export function serverName({ origin, network }: Server) {
  const host = origin.replace(/^https?:\/\//, '')
  return (network === 'local' ? 'le serveur local ' : 'la préproduction ') + host
}

/** robots.txt et directives propres à ce serveur. Ceux du site en ligne peuvent différer. */
export function accessNotes(data: Crawl): string[] {
  const { seed, pages } = data
  const notes: string[] = []
  if (pages.find((p) => p.url === seed)?.site?.closed)
    notes.push('robots.txt ferme ce serveur aux moteurs. Celui du site en ligne reste à vérifier.')
  if (sealed(data))
    notes.push(
      `Toutes les pages portent noindex${unfollowed(data) ? ' et nofollow' : ''}. À vérifier en ligne.`,
    )
  return notes
}

/** Limites de cette capture, en phrases courtes. Vide pour un site en ligne. */
export function serverNotes(data: Crawl): string[] {
  const { server, seed, pages } = data
  if (!server) return []
  const notes = [`Pages lues sur ${serverName(server)}.`]
  if (standalone(data))
    notes.push(
      'L’adresse publique du site est inconnue. Les contrôles qui en dépendent restent à vérifier.',
    )
  if (server.declared)
    notes.push(`${new URL(seed).origin} vient de la canonique de la page de départ, sans autre preuve.`)
  notes.push(
    server.network === 'public'
      ? 'Le temps de réponse peut différer en ligne.'
      : 'En-têtes de sécurité, compression, cache et temps de réponse dépendent de l’hébergement.',
  )
  notes.push(...accessNotes(data))
  if (pages.some((p) => p.serverUrls))
    notes.push(
      'Des canoniques, og:url ou hreflang contiennent l’adresse du serveur. À vérifier en ligne.',
    )
  return notes
}
