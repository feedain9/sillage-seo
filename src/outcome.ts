import { evolution, evolve, whole } from './evolution.ts'
import { sameParameters } from './scope.ts'
import type { Job } from './schedule.ts'
import type { Triage } from './triage.ts'
import type { Crawl } from './types.ts'

/** Résultat d’une visite planifiée, en une ligne, et ce qu’il faut signaler à la personne. */
export type Outcome = {
  message: string
  alert?: string
  /** Tout n’a pas pu être vérifié. Un problème signalé avant cette visite est peut-être encore là. */
  uncertain?: true
}
/** Titre d’une alerte, dans la fenêtre comme dans les notifications. planner.rs écrit les mêmes. */
export const alertTitle = ({ seed, alert }: Pick<Job, 'seed' | 'alert'>) =>
  (alert?.pair ? 'Nouveau sur ' : 'Visite en échec sur ') + new URL(seed).host

/** Au-delà, une notification est coupée. */
const maxNews = 3
const plural = (n: number, one: string, many = one + 's') =>
  n.toLocaleString('fr-FR') + ' ' + (n > 1 ? many : one)

/**
 * Ce qui est apparu depuis la référence et peut faire perdre des visites. Les pages fermées aux moteurs
 * d’abord, puis les nouvelles erreurs, des plus répandues aux plus rares.
 */
function news(change: ReturnType<typeof evolve>) {
  const { then, now, rules } = change
  const { parts } = evolution(change)
  const known = now.rules
  const found: string[] = []
  const [before, after] = [then.data, now.data]
  // Un menu cassé cache tout le reste du site, sans que la moindre page soit en erreur.
  if (
    after.pages.length * 2 < before.pages.length &&
    whole(before) &&
    whole(after) &&
    sameParameters(before, after)
  )
    found.push(
      `${plural(after.pages.length, 'URL', 'URL')} au lieu de ${before.pages.length.toLocaleString('fr-FR')}`,
    )
  const hidden = parts.edited.groups.find(({ change }) => change === 'noindexed')
  if (hidden) found.push(plural(hidden.urls, 'page passée en noindex', 'pages passées en noindex'))
  // Une page neuve rangée dans un dossier fermé depuis toujours ne surprend personne.
  const code = 'search_engine_blocked'
  const closed = rules().filter(
    (row) => row.code === code && row.change === 'new' && then.state(code, row.url) === 'clear',
  )
  if (closed.length) found.push(`${known[code].title} (${plural(closed.length, 'page')})`)
  for (const { code, urls } of parts.new.groups)
    if (code && known[code].severity === 'error')
      found.push(`${known[code].title} (${plural(urls, 'page')})`)
  const more = found.length - maxNews
  const alert = found.slice(0, maxNews).join(', ')
  const uncertain =
    change.partial || parts.unknown.groups.some(({ code }) => code && known[code].severity === 'error')
  return { alert: more > 0 ? `${alert} et ${plural(more, 'autre')}` : alert, uncertain }
}

/**
 * before lit l’audit de référence, absent quand aucun ne se compare à celui-ci. Un échec de la comparaison
 * ne retire rien à l’audit, déjà enregistré.
 */
export function outcome(data: Crawl, before: () => Crawl | undefined, triage?: () => Triage): Outcome {
  const read = data.pages.length + ' URL' + (data.truncated ? ' · partiel' : '') + ' · '
  try {
    const reference = before()
    if (!reference) return { message: read + 'Première mesure avec ces réglages' }
    const { alert, uncertain } = news(evolve(reference, data, triage?.()))
    if (alert) return { message: read + 'Nouveau · ' + alert, alert }
    if (uncertain) return { message: read + 'Comparaison partielle, sans nouvelle erreur', uncertain }
    return { message: read + 'Aucune nouvelle erreur' }
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Comparaison indisponible'
    return { message: read + reason, uncertain: true }
  }
}
