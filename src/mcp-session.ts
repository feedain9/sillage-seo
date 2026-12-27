import { failure } from './coverage.ts'
import type { crawl } from './crawler.ts'
import { auditView } from './mcp-audit.ts'
import { savedHistory } from './mcp-history.ts'
import type { Grant, Project } from './mcp-workspace.ts'
import { createQuery } from './query-engine.ts'
import { open as openServer, ServerError, type Start } from './server.ts'
import type { Crawl, Server } from './types.ts'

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
  server?: Server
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
export type CrawlRequest = {
  url: string
  /** Serveur accepté par la personne. Il répond à la place du site. */
  server?: Server
  limit: number
  sitemap?: string
  resources?: boolean
}

const maxDuration = 30 * 60 * 1000
// Codex interrompt un outil au bout de 60 secondes. Rendre la main avant ce délai
// permet de suivre un long crawl depuis n’importe quel client.
export const waitMs = 45_000

/** Une capture active par connexion. Elle reste en mémoire et suit les choix du projet. */
export function createSession(options: Options, run: typeof crawl, open = openServer) {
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

  const load = (origin: string, id: string, beforeId?: string) =>
    use({ source: 'history', id, ...history(origin).open(id, beforeId) })
  function openAudit(origin: string, id: string, beforeId?: string) {
    idle()
    load(origin, id, beforeId)
  }

  // Les choix du projet peuvent changer pendant la session. Une capture réelle n’est plus servie
  // dès que son accord est retiré, celui du serveur qui l’a fournie ou celui du site.
  function sync(): Grant | undefined {
    if (!project) return options.grant
    const grant = project.read()
    const moved = !synced || grant?.origin !== bound
    synced = true
    bound = grant?.origin
    const expired = (server?: Server) => (server ? project.allows(server) === undefined : moved)
    if (job && expired(job.server)) {
      job.abort()
      job = undefined
    }
    const { source, current, before } = active
    if (!expired(source === 'crawl' ? current.server : undefined)) {
      // La référence d’un serveur vient souvent du site en ligne, qui a son propre accord.
      if (moved && before && new URL(before.seed).origin !== bound)
        use({ ...active, before: undefined })
      return grant
    }
    use(options.capture)
    if (grant) {
      try {
        const { audits, notice: missing } = history(grant.origin).list()
        if (audits.length) load(grant.origin, audits[0].id)
        notice = missing
      } catch (error) {
        notice = (error as Error).message
      }
    }
    return grant
  }

  // Le site en ligne sert de référence à toutes ses versions. À défaut, un serveur se compare à
  // sa visite précédente.
  function reference(data: Crawl) {
    const { seed, server } = data
    const recent = active.source === 'demo' ? [] : [active.current, active.before]
    const known = recent.filter((c) => c?.seed === seed && !c.javascript)
    const online = known.find((c) => !c?.server)
    if (online) return online
    const grant = project?.read()
    // Le port d’un serveur sert à plusieurs projets. Seul l’historique du site est consulté.
    const saved =
      grant && seed.startsWith(grant.origin + '/') ? history(grant.origin).reference(data) : undefined
    if (saved && !saved.server) return saved
    return server && (known.find((c) => c?.server?.origin === server.origin) ?? saved)
  }

  function start({ url, server, limit, sitemap, resources = false }: CrawlRequest) {
    idle()
    const abort = new AbortController()
    const stop = new AbortController()
    const next: Job = {
      url,
      ...(server ? { server } : {}),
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
        // Un serveur local compile parfois sa première page. Cette lecture fait partie du crawl.
        const from: Start = server ? await open(server, url, abort.signal) : { seed: url }
        next.url = from.seed
        const data = await run(from.seed, {
          server: from.server,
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
        next.error = failure(data)
        if (next.error) throw new Error(next.error)
        use({ source: 'crawl', current: data, before: reference(data) })
        next.pages = data.pages.length
        next.state = 'done'
      } catch (error) {
        next.state = 'failed'
        next.error ??=
          error instanceof ServerError ? error.message : 'Crawl interrompu ou site inaccessible.'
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
    open: openAudit,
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
