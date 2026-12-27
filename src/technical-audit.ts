import { geoAudit, geoBots, useOf } from './geo.ts'
import { graphIndex } from './insights.ts'
import {
  checkDestination,
  checkDuplicates,
  checkIncoming,
  checkLinks,
  checkRedirects,
  checkSite,
  checkSitemap,
  checkVariants,
} from './technical-graph.ts'
import {
  checkAddress,
  checkCanonical,
  checkMarkup,
  checkProtection,
  checkResponse,
  checkStructured,
  checkText,
} from './technical-page.ts'
import { html, recorder } from './technical-record.ts'
import { checkResources } from './technical-resources.ts'
import { asPublished, doubts } from './technical-server.ts'
import type { Crawl } from './types.ts'

export { auditRules, type AuditRule } from './technical-rules.ts'
export type { Finding } from './technical-record.ts'

const searchBots = geoBots.filter((bot) => useOf(bot) === 'Recherche')
const failures: Record<string, string> = {
  'robots-unavailable': 'robots.txt indisponible',
  render: 'Échec du rendu JavaScript',
  tls: 'Échec TLS',
  size: 'Document de plus de 2 Mio, lecture interrompue',
}

export function technicalAudit(crawl: Crawl) {
  const data = asPublished(crawl)
  const graph = graphIndex(data)
  const listed = new Set(data.sitemap?.urls)
  const record = recorder(graph, listed, doubts(crawl))
  const { check } = record
  checkRedirects(data, graph, record)
  checkSitemap(data, listed, graph, record)
  checkDuplicates(data, record)
  checkIncoming(data, graph, record)
  checkResources(data, record)
  if (graph.pages.has(data.seed)) checkSite(data, graph, record)
  const geo = geoAudit(data)
  const javascript = data.javascript ?? false
  const legacyTruncation = data.truncated && (!data.rulesVersion || data.rulesVersion === '0.1')
  for (const [i, p] of data.pages.entries()) {
    const { url, status, error, searchBlocked } = p
    check(
      'http_4xx',
      url,
      status === null ? undefined : status >= 400 && status < 500,
      'HTTP ' + status,
    )
    check('http_5xx', url, status === null ? undefined : status >= 500, 'HTTP ' + status)
    check(
      'robots_blocked',
      url,
      error === 'robots' ? true : status === null ? undefined : false,
      'Requête refusée par robots.txt',
    )
    if (error !== 'robots')
      check(
        'crawl_failed',
        url,
        !!error || (status === null ? undefined : false),
        Object.hasOwn(failures, error) ? failures[error] : 'Échec de lecture',
      )
    if (error === 'size') check('html_large', url, true, 'Plus de 2 Mio, lecture interrompue')
    if (status === 200)
      check('noindex', url, p.noindex || (error ? undefined : false), 'Directive noindex observée')

    const { bots, document } = geo.rows[i]
    const blocked = searchBots.filter((bot) => bots?.[bot]?.allowed === false)
    check(
      'search_bot_blocked',
      url,
      blocked.length ? true : searchBots.every((bot) => bots?.[bot]) ? false : undefined,
      'Refus robots.txt · ' + blocked.join(', '),
    )
    check(
      'search_engine_blocked',
      url,
      searchBlocked && searchBlocked.length > 0,
      'Refus robots.txt · ' + searchBlocked?.join(', '),
    )
    if (!html(p)) continue
    check('deep_page', url, p.depth > 3, 'Profondeur de découverte · ' + p.depth)
    checkText(p, data, record)
    checkAddress(p, record)
    checkResponse(p, record)
    if (url === data.seed) checkProtection(p, record)
    // La canonique telle que la page l’écrit.
    const read = crawl.pages[i]
    checkCanonical(read, record)
    if (read.canonical) checkDestination('canonical', url, read.canonical, graph, record)
    checkStructured(url, document, record)
    checkLinks(p, graph, record, legacyTruncation, javascript)
    checkMarkup(p, javascript, record)
    checkVariants(p, graph, record)
  }
  return record.result()
}
