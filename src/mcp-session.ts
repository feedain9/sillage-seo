import { answered, failure } from './coverage.ts'
import type { crawl } from './crawler.ts'
import { linking, type Linking } from './linking.ts'
import { auditView } from './mcp-audit.ts'
import { savedHistory, saveVisit, sortedBeside } from './mcp-history.ts'
import { linkView } from './mcp-links.ts'
import type { Grant, Project } from './mcp-workspace.ts'
import { createQuery } from './query-engine.ts'
import { closest, latest, type Mode } from './reference.ts'
import type { ScopeOptions } from './scope.ts'
import { LockedError, open as openServer, ServerError, type Start } from './server.ts'
import { followTriage, type Followed } from './triage-store.ts'
import type { Crawl, Server } from './types.ts'
import { RenderError, withWebKit, type Render } from './webkit.ts'

export type Capture = {
  source: 'demo' | 'snapshot' | 'history' | 'crawl'
  /** Identifiant dans l’historique de Sillage. Absent si l’audit n’y est pas. */
  id?: string
  current: Crawl
  before?: Crawl
}
type Options = {
  capture: Capture
  includeQuery: boolean
  project?: Project
  grant?: Grant
  /** Tri à côté de l’historique que la personne a désigné au démarrage. */
  sorted?: string
}
export type Job = {
  url: string
  server?: Server
  limit: number
  pages: number
  /** Fichiers et liens vers d’autres sites déjà contrôlés. Absent quand ces contrôles ne sont pas demandés. */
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
  /** Pages à lire, à laisser de côté et paramètres à ignorer. */
  scope?: ScopeOptions
  resources?: boolean
  /** Contrôler les liens vers d’autres sites. */
  external?: boolean
  /** Lire chaque page après l’exécution de ses scripts. */
  javascript?: boolean
  mobile?: boolean
  /** Nom du client qui demande la visite. */
  agent?: string
}

const maxDuration = 30 * 60 * 1000
// Codex interrompt un outil au bout de 60 secondes. Rendre la main avant ce délai
// permet de suivre un long crawl depuis n’importe quel client.
export const waitMs = 45_000

/**
 * Une capture active par connexion. Elle suit les choix du projet, et chaque visite finie s’ajoute à
 * l’historique de Sillage Native.
 */
export function createSession(
  options: Options,
  run: typeof crawl,
  open = openServer,
  rendering = withWebKit,
) {
  const { includeQuery, project } = options
  let active = options.capture
  let index: ReturnType<typeof createQuery> | undefined
  let report: ReturnType<typeof auditView> | undefined
  let linked: Linking | undefined
  let bound: string | undefined
  let synced = !project
  let notice: string | undefined
  let job: Job | undefined
  let follow = sorting(active)
  let applied: Followed | undefined

  /**
   * Tri de la personne pour le site de cet audit. Le port d’un serveur sert à plusieurs projets, le sien ne
   * se lit donc pas.
   */
  function sorting({ source, id, current }: Capture) {
    const files = options.sorted ? [options.sorted] : project ? sortedBeside(id, project.home) : []
    const real = source === 'history' || source === 'crawl'
    const here = !project || new URL(current.seed).origin === bound
    return followTriage(real && here ? files : [], current.seed)
  }
  function use(capture: Capture) {
    active = capture
    index = undefined
    report = undefined
    linked = undefined
    notice = undefined
    follow = sorting(capture)
  }
  const query = () => (index ??= createQuery(active.current, includeQuery))
  function view() {
    // La personne peut trier pendant que l’agent travaille.
    const sorted = follow()
    if (sorted !== applied) report = undefined
    applied = sorted
    return (report ??= auditView(active.current, active.before, query(), active.source, sorted.triage))
  }
  function links() {
    const { current, source } = active
    linked ??= linking(current)
    return linkView(current, linked, query(), source, follow().triage)
  }
  function remarks() {
    const { problem } = follow()
    const all = [notice, problem && problem + ' L’audit est montré sans ce tri.'].filter(Boolean)
    return all.length ? all.join(' ') : undefined
  }
  // L’accord du site donne la lecture de ses audits. Celui qu’un agent a fait sur un serveur demande
  // aussi l’accord de ce serveur.
  const readable = ({ agent, server }: Pick<Crawl, 'agent' | 'server'>) =>
    !agent || !server || project?.allows(server) !== undefined
  const history = (origin: string) => savedHistory(origin, project?.home, readable)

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
    // L’audit d’un serveur survit au changement de site. Le tri de ce site, lui, demande son accord.
    if (moved) follow = sorting(active)
    const expired = (server?: Server) => (server ? project.allows(server) === undefined : moved)
    if (job && expired(job.server)) {
      job.abort()
      job = undefined
    }
    const { source, current, before } = active
    const lost = source === 'crawl' ? expired(current.server) : moved || !readable(current)
    if (!lost) {
      // La référence a son propre accord. Celle d’un serveur vient souvent du site en ligne.
      if (before && (!readable(before) || (moved && new URL(before.seed).origin !== bound)))
        use({ ...active, before: undefined })
      return grant
    }
    use(options.capture)
    if (grant) {
      try {
        const { audits, notice: missing } = history(grant.origin).list()
        const visits = audits.map((audit) => ({
          ...audit,
          total: audit.pages,
          partial: !!audit.truncated,
        }))
        const opened = latest(visits, grant.maxPages)
        if (opened) load(grant.origin, opened.id)
        notice = missing
      } catch (error) {
        notice = (error as Error).message
      }
    }
    return grant
  }

  // Le site en ligne sert de référence à toutes ses versions. À défaut, un serveur se compare à
  // sa visite précédente. Entre deux audits qui conviennent autant, celui de la session passe avant.
  // Une visite faite pendant une panne ne sert qu’à défaut d’une autre, quel que soit son nombre de pages.
  function reference(data: Crawl) {
    const recent = active.source === 'demo' ? [] : [active.current, active.before]
    const known = recent.filter((crawl): crawl is Crawl => crawl?.seed === data.seed)
    // Le port d’un serveur sert à plusieurs projets. Seul l’historique du site est consulté.
    const site = project?.read()?.origin
    const saved = site && data.seed.startsWith(site + '/') ? history(site).reference(data) : undefined
    const others = saved ? [...known, saved] : known
    return closest(data, others.filter(answered)) ?? closest(data, others)
  }

  // L’historique est facultatif. Un échec ne retire pas à l’agent la visite qu’il vient de faire.
  function record(data: Crawl, halted: boolean): { id?: string; missing?: string } {
    if (!project) return {}
    if (halted && data.reasons?.includes('stopped'))
      return {
        missing: 'Visite arrêtée en route. Elle reste dans cette session, pas dans l’historique.',
      }
    // Un agent peut relancer sa visite pendant toute une panne. Elle effacerait les audits utiles.
    if (!answered(data))
      return {
        missing:
          'Aucune page n’a répondu HTTP 200. Cette visite reste dans cette session, pas dans l’historique.',
      }
    try {
      return { id: saveVisit(data, project.home) }
    } catch {
      return {
        missing:
          'Cet audit n’a pas pu s’ajouter à l’historique de Sillage Native, occupé ou illisible. Il reste ouvert dans cette session.',
      }
    }
  }

  function start(request: CrawlRequest) {
    const { url, server, limit, sitemap, scope, resources, external, javascript, mobile, agent } =
      request
    idle()
    const abort = new AbortController()
    const stop = new AbortController()
    const next: Job = {
      url,
      ...(server ? { server } : {}),
      limit,
      pages: 0,
      ...(resources || external ? { resources: 0 } : {}),
      started: Date.now(),
      state: 'running',
      stop: () => stop.abort(),
      abort: () => abort.abort(),
      finished: Promise.resolve(),
    }
    async function visit(render?: Render) {
      // Un serveur local compile parfois sa première page. Cette lecture fait partie du crawl.
      const from: Start = server ? await open(server, url, abort.signal) : { seed: url }
      next.url = from.seed
      return run(from.seed, {
        server: from.server,
        limit,
        signal: abort.signal,
        finish: AbortSignal.any([stop.signal, AbortSignal.timeout(maxDuration)]),
        sitemap,
        // Pour vérifier quelques pages, relire tout le sitemap n’apporte rien.
        discoverSitemap: !sitemap && !scope?.list,
        scope,
        resources,
        external,
        mobile,
        render,
        // Un site retiré arrête la visite, même si l’agent n’appelle plus aucun outil.
        onPage: () => {
          next.pages++
          sync()
        },
        onResource: () => {
          next.resources = (next.resources ?? 0) + 1
          sync()
        },
      })
    }
    async function work() {
      try {
        const crawled = await (javascript ? rendering(abort.signal, visit) : visit())
        // L’accord a pu être retiré depuis la dernière page, pendant la lecture du sitemap.
        sync()
        abort.signal.throwIfAborted()
        next.error = failure(crawled)
        if (next.error) throw new Error(next.error)
        const current = agent ? { ...crawled, agent } : crawled
        // Après l’enregistrement, cette visite serait sa propre référence.
        const before = reference(current)
        const { id, missing } = record(current, stop.signal.aborted)
        use({ source: 'crawl', id, current, before })
        notice = missing
        next.pages = current.pages.length
        next.state = 'done'
      } catch (error) {
        next.state = 'failed'
        next.error ??=
          error instanceof ServerError || error instanceof RenderError
            ? error.message
            : 'Crawl interrompu ou site inaccessible.'
        // Un agent ne reçoit jamais ce mot de passe. L’audit de la personne lui suffit.
        if (error instanceof LockedError)
          next.error +=
            ' La personne peut l’explorer elle-même, avec son mot de passe dans les options du crawl de Sillage. Ne le lui demande pas.'
      }
    }
    job = next
    next.finished = work()
    return next
  }

  /** Façon dont l’audit ouvert a lu le site, s’il porte sur l’une de ces origines. */
  function mode(...origins: (string | undefined)[]): Mode {
    const { source, current } = active
    const places = [new URL(current.seed).origin, current.server?.origin]
    const here = origins.some((origin) => origin && places.includes(origin))
    if (source === 'demo' || !here) return {}
    return { javascript: current.javascript, mobile: current.mobile }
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
    links,
    sync,
    idle,
    open: openAudit,
    mode,
    start,
    wait,
    history,
    capture: () => active,
    triage: () => follow().triage,
    job: () => job,
    notice: remarks,
    close: () => job?.abort(),
  }
}
export type Session = ReturnType<typeof createSession>
