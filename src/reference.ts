import type { Crawl } from './types.ts'

/** Ce que le site a reçu, ou le navigateur exécuté. Il répond autrement d’un mode à l’autre. */
export type Mode = { javascript?: boolean; mobile?: boolean }
/** Ce qu’il faut savoir d’un audit pour le choisir à la place d’un autre. */
type Visit = Mode & {
  total: number
  server?: string
  /** Il n’a lu qu’une liste d’adresses, sans suivre leurs liens. */
  list?: boolean
}
type Saved = Visit & { seed: string; partial?: boolean; agent?: string }
const short = ({ total }: Visit, pages: number) => total * 2 < pages
export const sameMode = (a: Mode, b: Mode) => !a.javascript === !b.javascript && !a.mobile === !b.mobile

/**
 * Référence d’un audit parmi d’autres, dans leur ordre de préférence. Elle a le même mode de lecture, sans
 * quoi rien ne se compare. Le site en ligne passe avant un serveur. Un audit qui compte moins de la moitié
 * des pages du nouveau passe après les autres, car la plupart des liens y resteraient sans réponse. Celui
 * d’une liste d’adresses aussi, car il n’a suivi aucun lien.
 * history.ts, mcp-history.ts et history.rs font de même en SQL.
 */
export function pickReference<T extends Visit>(others: T[], visit: Visit) {
  const known = others.filter(
    (other) => (!other.server || other.server === visit.server) && sameMode(other, visit),
  )
  const rank = (other: T) => (other.server ? 2 : 0) + (other.list || short(other, visit.total) ? 1 : 0)
  const best = Math.min(...known.map(rank))
  return known.find((other) => rank(other) === best)
}

const visit = (crawl: Crawl) => ({
  crawl,
  total: crawl.pages.length,
  server: crawl.server?.origin,
  javascript: crawl.javascript,
  mobile: crawl.mobile,
  list: crawl.scope?.list !== undefined,
})
export const closest = (current: Crawl, others: Crawl[]) =>
  pickReference(others.map(visit), visit(current))?.crawl

/**
 * Audit qui montre où en est un site, parmi ses visites de la plus récente à la plus ancienne. Un agent
 * en ajoute à chaque vérification. La sienne ne remplace pas la précédente si elle porte sur un serveur
 * et l’autre sur le site en ligne, si elle seule n’a lu qu’une liste, ou si elle compte moins de la moitié
 * de ses pages et des pages permises. Allée au bout depuis la même adresse, elle la remplace, car le site
 * a rétréci.
 */
export function latest<T extends Saved>(visits: T[], allowed = Infinity) {
  let best: T | undefined
  for (const visit of visits.toReversed()) {
    const whole = !visit.partial && visit.seed === best?.seed
    const lesser =
      best &&
      visit.agent &&
      ((visit.server && !best.server) ||
        (visit.list && !best.list) ||
        (!whole && short(visit, Math.min(best.total, allowed))))
    if (!lesser) best = visit
  }
  return best
}

/** Audits qui ont suivi celui-ci et peuvent le prendre pour référence, s’il n’en a pas lui-même. */
export function followers<T extends Saved & { id: number }>(entries: T[], id: number) {
  const shown = entries.find((entry) => entry.id === id)
  if (!shown) return []
  const visits = entries.filter(({ seed }) => seed === shown.seed)
  const rank = visits.indexOf(shown)
  if (pickReference(visits.slice(rank + 1), shown)) return []
  return visits.slice(0, rank).filter((visit) => pickReference([shown], visit))
}

/** Audit à afficher quand la personne n’en a choisi aucun. Il porte sur le dernier site visité. */
export function opening<T extends Saved>(entries: T[]) {
  const site = ({ seed }: T) => new URL(seed).origin
  return latest(entries.filter((entry) => site(entry) === site(entries[0])))
}
