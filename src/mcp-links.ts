// Liens à ajouter, tels qu’un agent les reçoit. Les mesures Google n’en font pas partie.
import { linkNotes, sorted, type LinkIdea, type Linking, type LinkTarget } from './linking.ts'
import { paginate, type createQuery, type Window } from './query-engine.ts'
import type { Triage } from './triage.ts'
import type { Crawl } from './types.ts'

const examples = 3
const count = (targets: LinkTarget[]) => targets.reduce((sum, { ideas }) => sum + ideas.length, 0)

/** triage est celui de la personne pour ce site. Ce qu’elle ignore n’est pas montré, mais compté. */
export function linkView(
  current: Crawl,
  found: Linking,
  query: ReturnType<typeof createQuery>,
  source: string,
  triage: Triage,
) {
  const { targets } = sorted(found, triage.ignored, new URL(current.seed).origin)
  const ignored = count(found.targets) - count(targets)
  const notes = linkNotes(found, current)
  const { graph, reference, excerpt, meta } = query
  const idea = ({ url, words, times }: LinkIdea) => ({ ...reference(url), words, times })
  const about = ({ url, incoming, rank, tied }: LinkTarget) => ({
    ...reference(url),
    title: excerpt(graph.pages.get(url)?.title ?? '', 160),
    incoming,
    rank,
    ...(tied && { tied }),
  })

  return function links({ page, ...window }: Window & { page?: string }) {
    const common = {
      source,
      ...meta,
      ranked: found.ranked,
      ...(notes.length && { notes }),
      ...(ignored && { ignored }),
    }
    if (page === undefined)
      return {
        ...common,
        ...paginate(targets, window, (target) => ({
          ...about(target),
          ideas: target.ideas.length,
          examples: target.ideas.slice(0, examples).map(idea),
        })),
      }
    const { url } = query.locate(page)
    const target = targets.find((target) => target.url === url)
    return {
      ...common,
      page: target ? about(target) : reference(url),
      ...paginate(target?.ideas ?? [], window, idea),
    }
  }
}
