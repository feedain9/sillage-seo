// Où en sont les corrections que la personne dit avoir faites. Les annoncer ne change ni les comptes, ni la
// santé. Seule une visite plus récente peut les vérifier.
import { spared, whole } from './evolution.ts'
import type { Report } from './technical-audit.ts'
import { html } from './technical-record.ts'
import { designates, identify, subjectKey, type Mark, type Subject, type Triage } from './triage.ts'
import type { Crawl } from './types.ts'

export const progresses = [
  /** Aucune visite n’a encore pu la vérifier. */
  'pending',
  /** Le constat est toujours là. */
  'present',
  /** Cet audit ne permet pas de conclure. */
  'unknown',
  'fixed',
] as const
export type Progress = (typeof progresses)[number]
export type Correction = Mark & { progress: Progress }

/** Ce que cet audit dit de chaque correction annoncée. Celles d’un constat ignoré n’y sont pas. */
export function corrections(data: Crawl, report: Report, { done, ignored }: Triage): Correction[] {
  if (!done.length) return []
  const { rules, stats, findings, state, thorough, dismissed, blind, graph } = report
  const skipped = designates(ignored, new URL(data.seed).origin)
  const counts = new Map(stats.map((row) => [row.code, row]))
  const targeted = new Set(done.flatMap(({ code, target }) => (target ? [code] : [])))
  const faulty = new Set(findings.filter(({ code }) => targeted.has(code)).map(subjectKey))
  const [started, ended] = [data.started ?? data.created, data.created].map((at = '') => Date.parse(at))
  const all = whole(data)

  /** La page, relue en entier, ne contient plus ce lien. Peu importe si sa cible a été lue. */
  function unlinked({ code, url = '', target = '' }: Subject) {
    const page = graph.pages.get(url)
    if (!['broken_link', 'redirected_link'].includes(code) || !target || !page) return false
    return html(page) && !page.linksTruncated && !page.links.includes(target)
  }
  function judge(subject: Subject): Progress {
    const { code, url, target } = subject
    if (!url) {
      const { affected, unknown } = counts.get(code)!
      if (affected) return 'present'
      return all && !unknown && !blind.has(code) ? 'fixed' : 'unknown'
    }
    const found = state(code, url)
    if (found === 'affected') {
      if (!target || faulty.has(subjectKey(subject))) return 'present'
      if (thorough(code, url)) return 'fixed'
    }
    if (found === 'clear' || found === 'ignored' || unlinked(subject)) return 'fixed'
    return found === 'outside' && spared({ data, ...report }, code, url) ? 'fixed' : 'unknown'
  }
  function progress(subject: Subject, at: number): Progress {
    if (!(ended >= at)) return 'pending'
    const found = judge(subject)
    // Annoncée pendant la visite, la correction a pu venir après la lecture de sa page.
    return found === 'present' && !(started >= at) ? 'pending' : found
  }
  return done.flatMap((mark) => {
    const subject = identify(mark)
    const { code, url, target } = subject
    if (!Object.hasOwn(rules, code) || dismissed.has(code)) return []
    // Sans cible, une page ignorée n’a que des constats ignorés, même un par un.
    if (url && (skipped?.({ code, url, target }) || (!target && state(code, url) === 'ignored')))
      return []
    return [{ ...mark, progress: progress(subject, Date.parse(mark.at)) }]
  })
}
