import { geoAudit, geoBots, useOf } from './geo.ts'
import { graphIndex } from './insights.ts'
import { applied, withOwn } from './own-rules.ts'
import { narrowed } from './scope.ts'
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
import { html, recorder, tally } from './technical-record.ts'
import { checkOutbound } from './technical-outbound.ts'
import { checkResources } from './technical-resources.ts'
import { auditRules, type AuditCode } from './technical-rules.ts'
import { asPublished, doubts } from './technical-server.ts'
import { designates, dismissed, untouched, type Triage } from './triage.ts'
import type { Crawl } from './types.ts'

export { auditRules, type AuditRule } from './technical-rules.ts'
export type { Finding } from './technical-record.ts'

const botChecks = [
  { code: 'search_bot_blocked', agents: geoBots.filter((bot) => useOf(bot) === 'Recherche') },
  { code: 'user_bot_blocked', agents: geoBots.filter((bot) => useOf(bot) === 'Visite demandée') },
] as const
const failures: Record<string, string> = {
  'robots-unavailable': 'robots.txt indisponible',
  render: 'Échec du rendu JavaScript',
  tls: 'Échec TLS',
  size: 'Document de plus de 2 Mio, lecture interrompue',
}

/** Réponses de tous les contrôles de Sillage, avant le tri de la personne. */
export function examine(crawl: Crawl) {
  const data = asPublished(crawl)
  const graph = graphIndex(data)
  const listed = new Set(data.sitemap?.urls)
  const doubt = doubts(crawl)
  const record = recorder<AuditCode>(Object.keys(auditRules), graph, listed, doubt)
  const { check } = record
  checkRedirects(data, graph, record)
  checkSitemap(data, listed, graph, record)
  checkDuplicates(data, record)
  checkIncoming(data, graph, record)
  checkResources(data, record)
  checkOutbound(data, record)
  if (graph.pages.has(data.seed)) checkSite(data, graph, record)
  const geo = geoAudit(data)
  const javascript = data.javascript ?? false
  // Une liste ne dit pas comment ses pages se découvrent. Un dossier laissé de côté peut en rapprocher.
  const given = data.scope?.list !== undefined
  const partial = narrowed(data)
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
    for (const { code, agents } of botChecks) {
      const blocked = agents.filter((bot) => bots?.[bot]?.allowed === false)
      check(
        code,
        url,
        blocked.length ? true : agents.every((bot) => bots?.[bot]) ? false : undefined,
        'Refus robots.txt · ' + blocked.join(', '),
      )
    }
    check(
      'search_engine_blocked',
      url,
      searchBlocked && searchBlocked.length > 0,
      'Refus robots.txt · ' + searchBlocked?.join(', '),
    )
    if (!html(p)) continue
    check(
      'deep_page',
      url,
      given || (partial && p.depth > 3) ? undefined : p.depth > 3,
      'Profondeur de découverte · ' + p.depth,
    )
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
  return { data, graph, listed, doubt, record }
}

/** Bilan de ces réponses, avec les contrôles de la personne et sans ce qu’elle ignore. */
export function sift(
  { data, graph, listed, doubt, record }: ReturnType<typeof examine>,
  triage: Triage = untouched,
) {
  const { ignored, rules } = triage
  const own = recorder<string>(
    rules.map(({ code }) => code),
    graph,
    listed,
  )
  for (const rule of rules)
    for (const { url, failed, evidence, like } of applied(rule, data, graph)) {
      const doubtful = failed !== undefined && like && doubt?.(like, url, failed)
      own.check(rule.code, url, doubtful ? undefined : failed, evidence)
    }
  const found = {
    index: record.index,
    rows: new Map([...record.rows, ...own.rows]),
    findings: [...record.findings, ...own.findings],
  }
  const report = tally(found, designates(ignored, new URL(data.seed).origin))
  const known = withOwn(rules)
  const skipped = dismissed(triage)
  // Sans sitemap, ses contrôles ne portent sur aucune adresse. Ils n’ont pas été faits pour autant.
  const undone = (code: string) => !data.sitemap && known[code].category === 'sitemap'
  const blind = report.stats.filter(
    ({ code, checked, unknown }) => !checked && (unknown || undone(code)) && !skipped.has(code),
  )
  return {
    ...report,
    rules: known,
    /** Contrôles ignorés en entier. */
    dismissed: skipped,
    /** Contrôles que cet audit ne permet pas de faire, faute de données. */
    blind: new Set(blind.map(({ code }) => code)),
    graph,
  }
}
export type Report = ReturnType<typeof sift>
export const technicalAudit = (crawl: Crawl, triage?: Triage) => sift(examine(crawl), triage)
