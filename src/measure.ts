// Ce qu’un audit donne à suivre dans le temps, et les audits qui se suivent sur une même courbe.
import type { Entry, Reading } from './history.ts'
import { sameMode, type Mode } from './reference.ts'
import { listed, narrowed } from './scope.ts'
import { digest } from './similarity.ts'
import { technicalAudit, type AuditRule } from './technical-audit.ts'
import type { Triage } from './triage.ts'
import type { Crawl, Page } from './types.ts'

/** Part des pages lues sans erreur, en pourcentage. Une seule erreur suffit à la garder sous 100. */
export function health(pages: Pick<Page, 'url' | 'status'>[], failing: Set<string>) {
  const read = pages.filter(({ status }) => status !== null)
  if (!read.length) return null
  const faulty = read.filter(({ url }) => failing.has(url)).length
  const share = Math.round(100 * (1 - faulty / read.length))
  return faulty ? Math.min(99, share) : 100
}

export type Measure = {
  health: number | null
  /** Pages qui ont répondu. */
  read: number
  /** Pages avec au moins un défaut de cette gravité. */
  error: number
  warning: number
  /** Pages touchées par chaque contrôle qui a trouvé quelque chose. */
  found: Record<string, number>
  /** Contrôles que cet audit ne permet pas de faire, faute de données, avec leur gravité. */
  blind: Record<string, AuditRule['severity']>
  /** Résumé des adresses que la visite devait lire. Vide pour un site entier. */
  setting: string
}
const totals = ['health', 'read', 'error', 'warning'] as const
type Total = (typeof totals)[number]
/** Santé, pages lues, pages avec une erreur ou un avertissement, ou code d’un contrôle. */
export type Metric = Total | (string & {})
const isTotal = (metric: Metric): metric is Total => totals.includes(metric as Total)

function setting({ scope = {}, pages }: Crawl) {
  const { only = [], exclude = [], ignore = [] } = scope
  const list = listed({ scope, pages })
  const lines = [
    ...(list ? ['list', ...list.map((url) => 'list ' + url)] : []),
    ...only.map((path) => 'only ' + path),
    ...exclude.map((path) => 'exclude ' + path),
    ...ignore.map((name) => 'ignore ' + name),
  ]
  return lines.length ? digest(lines) : ''
}

export function measure(crawl: Crawl, triage?: Triage): Measure {
  const { stats, findings, rules, blind } = technicalAudit(crawl, triage)
  const urls = { error: new Set<string>(), warning: new Set<string>(), notice: new Set<string>() }
  for (const { code, url } of findings) urls[rules[code].severity].add(url)
  return {
    health: health(crawl.pages, urls.error),
    read: crawl.pages.filter(({ status }) => status !== null).length,
    error: urls.error.size,
    warning: urls.warning.size,
    found: Object.fromEntries(
      stats.flatMap(({ code, affected }) => (affected ? [[code, affected]] : [])),
    ),
    blind: Object.fromEntries([...blind].map((code) => [code, rules[code].severity])),
    setting: setting(crawl),
  }
}

/** Valeur à placer sur la courbe. null quand l’audit ne peut pas la donner, jamais zéro par défaut. */
export function valueOf(measure: Measure, metric: Metric) {
  if (isTotal(metric)) return measure[metric]
  return Object.hasOwn(measure.blind, metric) ? null : (measure.found[metric] ?? 0)
}

// Son adresse est déjà en erreur par son statut HTTP. Aucun total ne dépend de lui.
const redundant = 'sitemap_http_error'
/**
 * Deux audits comptent la même chose. Des images contrôlées d’un seul côté feraient baisser la santé sans
 * que le site ait changé.
 */
export function alike(a: Measure, b: Measure, metric: Metric) {
  if (a.setting !== b.setting) return false
  const severity = metric === 'health' ? 'error' : metric
  if (severity !== 'error' && severity !== 'warning') return true
  const missing = ({ blind }: Measure) =>
    Object.keys(blind)
      .filter((code) => blind[code] === severity && code !== redundant)
      .join(' ')
  return missing(a) === missing(b)
}

type Placed = Mode & Pick<Entry, 'seed' | 'total' | 'server'> & { partial?: boolean; list?: boolean }
/**
 * Un audit peut en suivre un autre sur une courbe. Ils partent de la même adresse, sur le même serveur et
 * dans le même mode. Arrêté avant la moitié des pages, il en dirait trop peu.
 */
const follows = (entry: Placed, shown: Placed) =>
  entry.seed === shown.seed &&
  entry.server === shown.server &&
  !entry.list === !shown.list &&
  sameMode(entry, shown) &&
  !(entry.partial && entry.total * 2 < shown.total)

/**
 * Audits à placer sur la courbe de celui-ci, du plus ancien au plus récent. entries va du plus récent au
 * plus ancien, avec le mode de chacun.
 */
export function series<T extends Entry & Mode>(entries: T[], id: number) {
  const shown = entries.find((entry) => entry.id === id)
  if (!shown) return []
  return entries.filter((entry) => follows(entry, shown)).toReversed()
}

const placed = (crawl: Crawl): Placed => ({
  seed: crawl.seed,
  total: crawl.pages.length,
  server: crawl.server?.origin,
  javascript: crawl.javascript,
  mobile: crawl.mobile,
  list: crawl.scope?.list !== undefined,
  partial: crawl.truncated || narrowed(crawl),
})
/** Santé d’un audit pour un agent. comparable dit s’il serait sur la même courbe que shown. */
export function healthBeside(shown: Crawl, triage?: Triage) {
  let anchor: Measure | undefined
  return (crawl: Crawl) => {
    anchor ??= measure(shown, triage)
    const found = measure(crawl, triage)
    return {
      health: found.health,
      errorUrls: found.error,
      comparable: follows(placed(crawl), placed(shown)) && alike(found, anchor, 'health'),
    }
  }
}

/** Ajoute à chaque audit son mode de lecture, que l’historique donne à part. */
export function withModes(entries: Entry[], readings: Reading[] = []): (Entry & Mode)[] {
  const known = new Map(readings.map((reading) => [reading.id, reading]))
  return entries.map((entry) => ({ ...entry, ...known.get(entry.id) }))
}
