import { z } from 'zod'
import { corrections, progresses } from './corrections.ts'
import { evolve, pageChanges, ruleChanges, type PageChange, type RuleChange } from './evolution.ts'
import { health } from './measure.ts'
import { paginate, type createQuery, type Window } from './query-engine.ts'
import { technicalAudit } from './technical-audit.ts'
import { byPriority, categories, severities, type Category } from './technical-rules.ts'
import { marks, untouched, type Triage } from './triage.ts'
import type { Crawl } from './types.ts'

const themes = Object.keys(categories) as Category[]

// Les codes sont validés par le serveur. Les répéter dans le schéma de chaque outil
// coûterait plusieurs milliers de jetons à chaque session d’agent.
const code = z
  .string()
  .regex(/^[a-z0-9_]{3,40}$/)
  .optional()
const level = z.enum(severities).optional()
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
type Selection = Window & {
  code?: string
  category?: string
  severity?: (typeof severities)[number]
  pathPrefix?: string
}

// Une même correction de gabarit règle souvent toutes les pages d’un dossier.
function sectionOf(url: string) {
  const [, first, ...rest] = new URL(url).pathname.split('/')
  return rest.length ? '/' + first + '/' : '/'
}

/** triage est celui de la personne pour ce site. Ce qu’elle ignore n’est pas compté, mais annoncé. */
export function auditView(
  current: Crawl,
  before: Crawl | undefined,
  query: ReturnType<typeof createQuery>,
  source: string,
  triage: Triage = untouched,
) {
  const meta = { source, ...query.meta }
  const report = technicalAudit(current, triage)
  const known = report.rules
  const priority = byPriority(known, (row: { code: string; affected: number }) => row.affected)
  const stats = report.stats
    .map(({ ignored, ...row }) => {
      const { linked: _, ...rule } = known[row.code]
      return {
        ...row,
        ...rule,
        ...(ignored && { ignored }),
        ...(report.dismissed.has(row.code) && { dismissed: true }),
      }
    })
    .sort(priority)
  const order = new Map(stats.map((row, i) => [row.code, i]))
  const rank = (a: { code: string }, b: { code: string }) => order.get(a.code)! - order.get(b.code)!
  const findings = report.findings.sort(rank)
  const markOf = marks(triage)

  function validate({ code, category }: Selection) {
    if (code && !Object.hasOwn(known, code)) {
      const near = Object.keys(known).filter((key) =>
        code.split('_').some((s) => s.length > 3 && key.includes(s)),
      )
      throw new Error(
        `Code inconnu.${near.length ? ' Codes proches · ' + near.slice(0, 6).join(', ') + '.' : ''} Liste complète avec audit_rules.`,
      )
    }
    if (category && !Object.hasOwn(categories, category))
      throw new Error('Catégorie inconnue. Valeurs acceptées · ' + themes.join(', '))
  }
  function matches(code: string, filter: Selection) {
    const rule = known[code]
    return (
      (!filter.code || code === filter.code) &&
      (!filter.category || filter.category === rule.category) &&
      (!filter.severity || filter.severity === rule.severity)
    )
  }
  // Un agent croirait sinon que ces contrôles n’ont rien trouvé.
  function aside(q: Selection, selects: (url: string) => boolean) {
    const rules = [...report.dismissed].filter((code) => matches(code, q)).length
    const count = report.ignored.filter(({ code, url }) => matches(code, q) && selects(url)).length
    return rules || count ? { ignored: { rules, findings: count } } : {}
  }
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
      const { title, severity, category } = known[code]
      described[code] = { title, severity, category }
      for (const field of fields) described[code][field] = known[code][field]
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
      const rule = known[code]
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
    const addresses = prefix
      ? [...new Set([...pages.map((p) => p.url), ...(current.sitemap?.urls ?? [])])]
      : []
    const checks = stats
      .filter(({ code }) => matches(code, q))
      .map((row) => {
        if (!prefix) return row
        const count = { checked: 0, affected: 0, unknown: 0 }
        let ignored = 0
        for (const url of addresses) {
          if (!inside(url)) continue
          const state = report.state(row.code, url)
          if (state === 'unknown') count.unknown++
          else if (state !== 'outside') count.checked++
          if (state === 'affected') count.affected++
          if (state === 'ignored') ignored++
        }
        const { ignored: _, ...rest } = row
        return { ...rest, ...count, ...(ignored && { ignored }) }
      })
    // Une correction annoncée se vérifie avec un audit plus récent qu’elle.
    const announced = corrections(current, report, triage).filter(
      ({ code, url }) => matches(code, q) && (!url || inside(url)),
    )
    const steps = progresses.flatMap((step) => {
      const { length } = announced.filter(({ progress }) => progress === step)
      return length ? [[step, length]] : []
    })
    return {
      ...meta,
      pages: pages.length,
      affectedUrls: urls.size,
      health: health(pages, failing),
      ruleCount: checks.length,
      rulesWithUnknown: checks.filter((c) => c.unknown > 0 && !c.dismissed).length,
      ...aside(q, inside),
      ...(steps.length && { corrections: Object.fromEntries(steps) }),
      categories: themes.flatMap((category) => {
        const group = checks.filter((row) => row.category === category)
        if (!group.length) return []
        return [
          {
            category,
            rules: group.length,
            withFindings: group.filter((c) => c.affected > 0).length,
            affectedUrls: byCategory.get(category)?.size ?? 0,
            withUnknown: group.filter((c) => c.unknown > 0 && !c.dismissed).length,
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
    const page = paginate(selected, q, (f) => {
      const mark = markOf(f)
      return {
        code: f.code,
        page: query.reference(f.url),
        target: f.target ? query.reference(f.target) : null,
        evidence: f.evidence,
        ...(mark && { done: mark.at }),
      }
    })
    return {
      ...meta,
      state: 'affected',
      affectedUrls: new Set(selected.map((f) => f.url)).size,
      ...aside(q, selects),
      rules: describe(page.rows, ['fix']),
      ...page,
    }
  }

  let compared: ReturnType<typeof evolve> | undefined
  function since() {
    if (!before)
      throw new Error(
        'Aucune référence pour cet audit. Relance crawl_site après la correction, ou choisis deux audits avec open_audit.',
      )
    compared ??= evolve(before, current, triage, report)
    const { partial, rules, pages } = compared
    const origin = {
      ...meta,
      before: before.created ?? null,
      ...(before.server ? { beforeServer: before.server.origin } : {}),
      partial,
    }
    return { origin, rules, pages }
  }

  let changed: ReturnType<ReturnType<typeof evolve>['rules']> | undefined
  function delta(q: Selection & { change?: RuleChange }) {
    validate(q)
    const { origin, rules } = since()
    changed ??= rules().toSorted(rank)
    const all = Object.fromEntries(ruleChanges.map((change) => [change, 0])) as Record<
      RuleChange,
      number
    >
    const selected = changed.filter((row) => {
      if (!matches(row.code, q)) return false
      all[row.change]++
      return q.change ? row.change === q.change : row.change !== 'outside'
    })
    // Les visites courantes n’en ont pas. Ces deux compteurs n’apparaissent que s’ils servent.
    const { removed, outside, ...counts } = all
    const page = paginate(selected, q, ({ code, url, change }) => ({
      code,
      change,
      page: query.reference(url),
    }))
    return {
      ...origin,
      counts: { ...counts, ...(removed && { removed }), ...(outside && { outside }) },
      unit: 'rule_url',
      rules: describe(page.rows, []),
      ...page,
    }
  }

  function turnover(q: Window & { change?: PageChange; pathPrefix?: string }) {
    const { origin, pages } = since()
    const counts: Partial<Record<PageChange, number>> = {}
    const rows = pages().filter(({ change, url }) => {
      if (q.pathPrefix && !locate(url).path.startsWith(q.pathPrefix)) return false
      counts[change] = (counts[change] ?? 0) + 1
      return !q.change || change === q.change
    })
    // Dans l’ordre de lecture, une page ajoutée passerait après des centaines de titres modifiés.
    rows.sort((a, b) => pageChanges.indexOf(a.change) - pageChanges.indexOf(b.change))
    return {
      ...origin,
      counts,
      ...paginate(rows, q, ({ change, url, target, before, after, evidence }) => ({
        change,
        page: query.reference(url),
        ...(target && { target: query.reference(target) }),
        ...(before !== undefined && { before: query.excerpt(before, 300) }),
        ...(after !== undefined && { after: query.excerpt(after, 300) }),
        evidence,
      })),
    }
  }
  return { overview, catalog, evidence, delta, turnover }
}
