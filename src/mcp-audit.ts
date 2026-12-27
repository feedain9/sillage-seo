import { z } from 'zod'
import { comparableSeed, incomplete } from './compare.ts'
import { paginate, type createQuery, type Window } from './query-engine.ts'
import { auditRules, technicalAudit } from './technical-audit.ts'
import { categories, type Category } from './technical-rules.ts'
import type { Crawl } from './types.ts'

const severity = ['error', 'warning', 'notice'] as const
const themes = Object.keys(categories) as Category[]
const codes = Object.keys(auditRules)

// Les codes sont validés par le serveur. Les répéter dans le schéma de chaque outil
// coûterait plusieurs milliers de jetons à chaque session d’agent.
const code = z
  .string()
  .regex(/^[a-z0-9_]{3,40}$/)
  .optional()
const level = z.enum(severity).optional()
export const selection = {
  code: code.describe('Code d’un contrôle, par exemple broken_link.'),
  category: z.enum(themes).optional(),
  severity: level,
}
export const narrow = {
  code: code.describe('Code de audit_overview ou audit_rules.'),
  category: z.string().max(20).optional().describe('Catégorie de audit_overview.'),
  severity: level,
}
export const changes = ['new', 'persistent', 'resolved', 'unknown'] as const
type Selection = Window & {
  code?: string
  category?: string
  severity?: (typeof severity)[number]
  pathPrefix?: string
}
type Change = (typeof changes)[number]
type Row = { code: string; severity: (typeof severity)[number]; affected: number }
const priority = (a: Row, b: Row) =>
  severity.indexOf(a.severity) - severity.indexOf(b.severity) ||
  b.affected - a.affected ||
  a.code.localeCompare(b.code)

function validate({ code, category }: Selection) {
  if (code && !Object.hasOwn(auditRules, code)) {
    const near = codes.filter((key) => code.split('_').some((s) => s.length > 3 && key.includes(s)))
    throw new Error(
      `Code inconnu.${near.length ? ' Codes proches · ' + near.slice(0, 6).join(', ') + '.' : ''} Liste complète avec audit_rules.`,
    )
  }
  if (category && !Object.hasOwn(categories, category))
    throw new Error('Catégorie inconnue. Valeurs acceptées · ' + themes.join(', '))
}
function matches(code: string, filter: Selection) {
  const rule = auditRules[code]
  return (
    (!filter.code || code === filter.code) &&
    (!filter.category || filter.category === rule.category) &&
    (!filter.severity || filter.severity === rule.severity)
  )
}

// Une même correction de gabarit règle souvent toutes les pages d’un dossier.
function sectionOf(url: string) {
  const [, first, ...rest] = new URL(url).pathname.split('/')
  return rest.length ? '/' + first + '/' : '/'
}

export function auditView(
  current: Crawl,
  before: Crawl | undefined,
  query: ReturnType<typeof createQuery>,
  source: string,
) {
  const meta = { source, ...query.meta }
  const report = technicalAudit(current)
  const stats = report.stats.map((row) => ({ ...row, ...auditRules[row.code] })).sort(priority)
  const order = new Map(stats.map((row, i) => [row.code, i]))
  const rank = (a: { code: string }, b: { code: string }) => order.get(a.code)! - order.get(b.code)!
  const findings = report.findings.sort(rank)
  const paths = new Map<string, { path: string; section: string }>()
  function locate(url: string) {
    let place = paths.get(url)
    if (!place) paths.set(url, (place = { path: new URL(url).pathname, section: sectionOf(url) }))
    return place
  }
  // Décrire chaque règle une seule fois par réponse, quel que soit le nombre de preuves.
  function describe(rows: { code: string }[], fields: ('scope' | 'fix')[]) {
    const described: Record<string, Record<string, string>> = {}
    for (const { code } of rows) {
      if (described[code]) continue
      const { title, severity, category } = auditRules[code]
      described[code] = { title, severity, category }
      for (const field of fields) described[code][field] = auditRules[code][field]
    }
    return described
  }

  function overview(q: Selection) {
    validate(q)
    const prefix = q.pathPrefix
    const inside = (url: string) => !prefix || locate(url).path.startsWith(prefix)
    const pages = current.pages.filter((p) => inside(p.url))
    if (prefix && !pages.length) throw new Error('Aucune page du crawl sous ce chemin.')
    const failing = new Set<string>()
    const urls = new Set<string>()
    const byCategory = new Map<string, Set<string>>()
    const byRule = new Map<string, Map<string, Set<string>>>()
    for (const { url, code } of findings) {
      if (!inside(url)) continue
      const rule = auditRules[code]
      if (rule.severity === 'error') failing.add(url)
      if (!matches(code, q)) continue
      urls.add(url)
      if (!byCategory.has(rule.category)) byCategory.set(rule.category, new Set())
      byCategory.get(rule.category)!.add(url)
      if (!byRule.has(code)) byRule.set(code, new Map())
      const sections = byRule.get(code)!
      const { section } = locate(url)
      if (!sections.has(section)) sections.set(section, new Set())
      sections.get(section)!.add(url)
    }
    const known = prefix
      ? [...new Set([...pages.map((p) => p.url), ...(current.sitemap?.urls ?? [])])]
      : []
    const checks = stats
      .filter(({ code }) => matches(code, q))
      .map((row) => {
        if (!prefix) return row
        const count = { checked: 0, affected: 0, unknown: 0 }
        for (const url of known) {
          if (!inside(url)) continue
          const state = report.state(row.code, url)
          if (state === 'unknown') count.unknown++
          if (state === 'clear' || state === 'affected') count.checked++
          if (state === 'affected') count.affected++
        }
        return { ...row, ...count }
      })
    const read = pages.filter((p) => p.status !== null)
    const withError = read.filter((p) => failing.has(p.url)).length
    return {
      ...meta,
      pages: pages.length,
      affectedUrls: urls.size,
      health: read.length ? Math.round(100 * (1 - withError / read.length)) : null,
      ruleCount: checks.length,
      rulesWithUnknown: checks.filter((c) => c.unknown > 0).length,
      categories: themes.flatMap((category) => {
        const group = checks.filter((row) => row.category === category)
        if (!group.length) return []
        return [
          {
            category,
            rules: group.length,
            withFindings: group.filter((c) => c.affected > 0).length,
            affectedUrls: byCategory.get(category)?.size ?? 0,
            withUnknown: group.filter((c) => c.unknown > 0).length,
          },
        ]
      }),
      ...paginate(
        // Les compteurs d’un dossier changent l’ordre des priorités.
        checks.filter((check) => check.affected > 0).sort(priority),
        q,
        ({ scope: _, ...issue }) => {
          const sections = [...(byRule.get(issue.code) ?? [])]
            .map(([path, urls]) => ({ path, urls: urls.size }))
            .sort((a, b) => b.urls - a.urls)
          return sections.some((s) => s.path !== '/')
            ? { ...issue, sections: sections.slice(0, 3) }
            : issue
        },
      ),
    }
  }

  function catalog(q: Selection) {
    validate(q)
    return {
      ...meta,
      ...paginate(
        stats.filter(({ code }) => matches(code, q)),
        q,
        (item) => item,
      ),
    }
  }

  function evidence(q: Selection & { page?: string; state?: 'affected' | 'unknown' }) {
    validate(q)
    const url = q.page ? query.locate(q.page).url : undefined
    const prefix = q.pathPrefix
    const selects = (key: string) =>
      (!url || url === key) && (!prefix || locate(key).path.startsWith(prefix))
    if (q.state === 'unknown') {
      const code = q.code
      if (!code) throw new Error('Choisis le code du contrôle à vérifier dans audit_rules.')
      const candidates = new Set([...query.graph.pages.keys(), ...(current.sitemap?.urls ?? [])])
      const missing = [...candidates].filter(
        (key) => matches(code, q) && selects(key) && report.state(code, key) === 'unknown',
      )
      return {
        ...meta,
        state: 'unknown',
        rules: describe([{ code }], ['scope']),
        ...paginate(missing, q, (key) => ({ code, page: query.reference(key) })),
      }
    }
    const selected = findings.filter((f) => matches(f.code, q) && selects(f.url))
    const page = paginate(selected, q, (f) => ({
      code: f.code,
      page: query.reference(f.url),
      target: f.target ? query.reference(f.target) : null,
      evidence: f.evidence,
    }))
    return {
      ...meta,
      state: 'affected',
      affectedUrls: new Set(selected.map((f) => f.url)).size,
      rules: describe(page.rows, ['fix']),
      ...page,
    }
  }

  // Un changement porte sur un contrôle et une URL source. compare_runs détaille les couples de liens.
  function differences(previous: Crawl) {
    comparableSeed(previous, current)
    const baseline = technicalAudit(previous)
    const rows: { code: string; url: string; change: Change }[] = []
    const seen = new Map<string, Set<string>>()
    const partial = query.partial || incomplete(previous)
    function add({ code, url }: { code: string; url: string }) {
      if (!seen.has(code)) seen.set(code, new Set())
      const urls = seen.get(code)!
      if (urls.has(url)) return
      urls.add(url)
      const a = baseline.state(code, url),
        b = report.state(code, url)
      const scopeChanged =
        auditRules[code].category === 'sitemap' && previous.sitemap?.url !== current.sitemap?.url
      let change: Change = 'unknown'
      if (!scopeChanged) {
        if (a === 'affected' && b === 'affected') change = 'persistent'
        else if (a === 'clear' && b === 'affected') change = 'new'
        else if (a === 'affected' && b === 'clear') change = 'resolved'
      }
      rows.push({ code, url, change })
    }
    findings.forEach(add)
    baseline.findings.forEach(add)
    return { rows: rows.sort(rank), partial }
  }
  let diff: ReturnType<typeof differences> | undefined
  function delta(q: Selection & { change?: Change }) {
    validate(q)
    if (!before)
      throw new Error(
        'Aucune référence pour cet audit. Relance crawl_site après la correction, ou choisis deux audits avec open_audit.',
      )
    diff ??= differences(before)
    const counts = { new: 0, persistent: 0, resolved: 0, unknown: 0 }
    const selected = diff.rows.filter((row) => {
      if (!matches(row.code, q)) return false
      counts[row.change]++
      return !q.change || row.change === q.change
    })
    const page = paginate(selected, q, ({ code, url, change }) => ({
      code,
      change,
      page: query.reference(url),
    }))
    return {
      ...meta,
      before: before.created ?? null,
      ...(before.server ? { beforeServer: before.server.origin } : {}),
      partial: diff.partial,
      counts,
      unit: 'rule_url',
      rules: describe(page.rows, []),
      ...page,
    }
  }
  return { overview, catalog, evidence, delta }
}
