import type { crawl } from './crawler.ts'
import { auditView } from './mcp-audit.ts'
import { savedHistory } from './mcp-history.ts'
import type { Grant, Project } from './mcp-workspace.ts'
import { createQuery } from './query-engine.ts'
import type { Crawl } from './types.ts'

export type Capture = {
  source: 'demo' | 'snapshot' | 'history' | 'crawl'
  id?: string
  current: Crawl
  before?: Crawl
}
type Options = {
  capture: Capture
  includeQuery: boolean
  project?: Project
  grant?: Grant
}
export type Job = {
  url: string
  limit: number
  pages: number
  /** Images, CSS et JavaScript demandés. Absent quand leur contrôle ne l’est pas. */
  resources?: number
  started: number
  state: 'running' | 'done' | 'failed'
  error?: string
  /** Garder les pages déjà lues et terminer après la requête en cours. */
  stop: () => void
  /** Abandonner la visite et ses résultats. */
  abort: () => void
  finished: Promise<void>
}
export type CrawlRequest = { url: string; limit: number; sitemap?: string; resources?: boolean }

const maxDuration = 30 * 60 * 1000
// Codex interrompt un outil au bout de 60 secondes. Rendre la main avant ce délai
// permet de suivre un long crawl depuis n’importe quel client.
export const waitMs = 45_000

function failure(data: Crawl) {
  switch (data.pages[0]?.error) {
    case 'robots':
      return 'robots.txt interdit cette adresse à Sillage.'
    case 'robots-unavailable':
      return 'robots.txt est inaccessible ou demande un délai trop long.'
    case 'tls':
      return 'Le certificat HTTPS du site n’est pas vérifiable.'
    case 'size':
      return 'La première page dépasse 2 Mio, la limite de lecture de Sillage.'
    default:
      return 'La première page est inaccessible.'
  }
}

/** Une capture active par connexion. Elle reste en mémoire et suit le choix de site du projet. */
export function createSession(options: Options, run: typeof crawl) {
  const { includeQuery, project } = options
  let active = options.capture
  let index: ReturnType<typeof createQuery> | undefined
  let report: ReturnType<typeof auditView> | undefined
  let bound: string | undefined
  let synced = !project
  let notice: string | undefined
  let job: Job | undefined

  function use(capture: Capture) {
    active = capture
    index = undefined
    report = undefined
    notice = undefined
  }
  const query = () => (index ??= createQuery(active.current, includeQuery))
  const view = () => (report ??= auditView(active.current, active.before, query(), active.source))
  const history = (origin: string) => savedHistory(origin, project?.home)

  // Un seul crawl à la fois. Changer de site ou d’audit abandonnerait celui qui tourne.
  function idle() {
    if (job?.state === 'running')
      throw new Error('Un crawl est déjà en cours. Suis-le ou arrête-le avec crawl_status.')
  }

  function open(origin: string, id: string, beforeId?: string) {
    idle()
    use({ source: 'history', id, ...history(origin).open(id, beforeId) })
  }

  // Le choix du site peut changer pendant la session. Une capture réelle n’est plus
  // servie dès que son origine n’est plus autorisée pour ce projet.
  function sync(): Grant | undefined {
    if (!project) return options.grant
    const grant = project.read()
    if (synced && grant?.origin === bound) return grant
    job?.abort()
    job = undefined
    synced = true
    bound = grant?.origin
    use(options.capture)
    if (grant) {
      try {
        const { audits, notice: missing } = history(grant.origin).list()
        if (audits.length) open(grant.origin, audits[0].id)
        notice = missing
      } catch (error) {
        notice = (error as Error).message
      }
    }
    return grant
  }

  function start({ url, limit, sitemap, resources = false }: CrawlRequest) {
    idle()
    const abort = new AbortController()
    const stop = new AbortController()
    const next: Job = {
      url,
      limit,
      pages: 0,
      ...(resources ? { resources: 0 } : {}),
      started: Date.now(),
      state: 'running',
      stop: () => stop.abort(),
      abort: () => abort.abort(),
      finished: Promise.resolve(),
    }
    async function work() {
      try {
        const data = await run(url, {
          limit,
          signal: abort.signal,
          finish: AbortSignal.any([stop.signal, AbortSignal.timeout(maxDuration)]),
          sitemap,
          discoverSitemap: !sitemap,
          resources,
          // Un site retiré arrête la visite, même si l’agent n’appelle plus aucun outil.
          onPage: () => {
            next.pages++
            sync()
          },
          onResource: () => {
            next.resources!++
            sync()
          },
        })
        abort.signal.throwIfAborted()
        if (!data.pages.some((p) => p.status !== null)) {
          next.error = failure(data)
          throw new Error()
        }
        const reference =
          active.source !== 'demo' && active.current.seed === data.seed && !active.current.javascript
            ? active.current
            : undefined
        use({ source: 'crawl', current: data, before: reference })
        next.pages = data.pages.length
        next.state = 'done'
      } catch {
        next.state = 'failed'
        next.error ??= 'Crawl interrompu ou site inaccessible.'
      }
    }
    job = next
    next.finished = work()
    return next
  }

  /** Attendre la fin du crawl, sans dépasser le délai ni survivre à l’annulation de l’appel. */
  async function wait(current: Job, signal: AbortSignal, ms: number) {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, ms)
    const cancel = () => resolve()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await Promise.race([current.finished, promise])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
  }

  return {
    query,
    view,
    sync,
    idle,
    open,
    start,
    wait,
    history,
    capture: () => active,
    job: () => job,
    notice: () => notice,
    close: () => job?.abort(),
  }
}
export type Session = ReturnType<typeof createSession>
