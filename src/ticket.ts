// Un problème à confier à quelqu’un, en Markdown. Il part vers un outil que d’autres lisent · les
// paramètres d’URL y sont masqués.
import { shortened } from './exports.ts'
import type { AuditRule } from './technical-rules.ts'
import type { Crawl } from './types.ts'

type Proof = { url: string; target?: string; evidence: string }
type Subject = {
  rule: Pick<AuditRule, 'title' | 'severity' | 'fix'>
  proofs: Proof[]
  /** Pages concernées et preuves, quand proofs n’en garde qu’une partie. */
  urls?: number
  total?: number
  /** Ce que le crawl suivant doit montrer. Sans lui, le contrôle ne signale plus ces pages. */
  goal?: string
}

/** Preuves citées. Au-delà, l’audit reste plus pratique qu’un ticket. */
export const maxCited = 20
const levels = { error: 'Erreur', warning: 'Avertissement', notice: 'Information' }
const count = (n: number, one: string) => n.toLocaleString('fr-FR') + ' ' + one + (n > 1 ? 's' : '')
/** Un chemin peut contenir [texte](adresse), que Markdown changerait en lien vers un autre site. */
export const cited = (url: string) => shortened(url).replace(/[[\]]/g, encodeURIComponent)

export type TicketSource = Pick<Crawl, 'seed' | 'created'> & { server?: { origin: string } }
export function ticket(
  {
    rule,
    proofs,
    urls = new Set(proofs.map(({ url }) => url)).size,
    total = proofs.length,
    goal = `Le contrôle « ${rule.title} » ne doit plus signaler ces pages.`,
  }: Subject,
  { seed, created, server }: TicketSource,
) {
  const lines = new Set(
    proofs.map(
      ({ url, target, evidence }) =>
        `- ${cited(url)}${target ? ' → ' + cited(target) : ''} · ${evidence}`,
    ),
  )
  const masked = proofs.some(({ url, target = '' }) => /[?#]/.test(url + target))
  const shown = [...lines].slice(0, maxCited)
  // Des preuves que le masquage confond comptent une fois. Celles qui manquent ici ne se confondent pas.
  const others = lines.size - shown.length + (total - proofs.length)
  const date = created && new Date(created).toLocaleDateString('fr-FR', { dateStyle: 'long' })
  return [
    `# ${rule.title}`,
    '',
    `- Site · ${cited(seed)}${server ? `, lu sur ${server.origin}` : ''}`,
    ...(date ? [`- Audit · ${date}`] : []),
    `- Gravité · ${levels[rule.severity]}, ${count(urls, 'page')}`,
    '',
    '## À faire',
    '',
    rule.fix,
    '',
    '## Pages concernées',
    '',
    ...shown,
    ...(others > 0 ? [`- et ${count(others, 'autre')} dans l’audit`] : []),
    ...(masked ? ['', 'Les paramètres de ces adresses sont masqués.'] : []),
    '',
    '## Vérifier',
    '',
    `Relancer le crawl. ${goal}`,
    '',
  ].join('\n')
}
