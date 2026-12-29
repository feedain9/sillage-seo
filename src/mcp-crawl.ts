import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { startUrl, type locate } from './address.ts'
import { agentName } from './agents.ts'
import { result } from './mcp-schema.ts'
import type { Job, Session } from './mcp-session.ts'
import { listLimit, readScope } from './scope.ts'
import { shell } from './shell.ts'
import { maxResources } from './technical-collect.ts'
import type { Server } from './types.ts'
import { typedUrl, unowned } from './urls.ts'
import type { findRenderer } from './webkit.ts'
import {
  allowedOrigin,
  commandName,
  defaultProjectPages,
  extras,
  maxProjectPages,
  servedOrigin,
  uncovered,
  type Additions,
  type Grant,
  type Project,
  type Served,
} from './mcp-workspace.ts'

type Options = {
  project?: Project
  pause: number
  locate: typeof locate
  findRenderer: typeof findRenderer
  summary: () => Record<string, unknown>
}
type Input = {
  url?: string
  server?: string
  limit?: number
  sitemap?: string
  urls?: string[]
  only?: string[]
  exclude?: string[]
  ignore?: string[]
  resources?: boolean
  external?: boolean
  javascript?: boolean
  mobile?: boolean
}
/** Visite que l’accord doit couvrir. least compte la page de départ et celles que l’agent nomme. */
type Wanted = Additions & { url: string; limit?: number; least?: number }
/** Une liste plus longue que l’accord en demande un autre, avec la place de suivre ses redirections. */
const pagesOf = ({ limit, least = 0 }: Wanted, usual = defaultProjectPages) =>
  limit ?? (least > usual ? Math.min(listLimit(least - 1), maxProjectPages) : usual)
type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>
// Le délai laisse le temps de lire la demande. L’annulation de l’appel la ferme aussi.
const answerTime = 10 * 60 * 1000
const moved = 'L’autorisation de ce projet a changé entre-temps. Relis audit_summary, puis recommence.'
// Une demande qui revient sans nouvelle adresse ni nouvelle limite doit dire pourquoi.
const renewed = (lacking: string) => `L’accord actuel ne couvre pas ${lacking}. `
const kept = 'Chaque crawl s’ajoutera à l’historique de Sillage Native.'
const address = (description: string) => z.string().min(1).max(4096).optional().describe(description)
const several = (description: string, count = 100) =>
  z.array(z.string().min(1).max(4096)).min(1).max(count).optional().describe(description)
const option = (description: string) => z.boolean().optional().describe(description)

/** Seuls outils qui touchent au réseau. La personne choisit le site et chaque serveur. */
export function registerCrawl(server: McpServer, session: Session, options: Options) {
  const { project, pause, locate, findRenderer, summary } = options
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  }
  // L’agent ne peut rien s’accorder. La demande s’affiche dans le client et la réponse vient de
  // la personne. Sans ce formulaire, elle exécute la commande.
  async function ask(message: string, missing: string, command: string, extra: Extra) {
    const manual = `Ce projet n’autorise pas encore ${missing}. À exécuter dans son dossier, si la personne est d’accord · ${commandName()} ${command}`
    if (!server.server.getClientCapabilities()?.elicitation?.form) throw new Error(manual)
    const { action } = await server.server.elicitInput(
      { message, requestedSchema: { type: 'object', properties: {} } },
      // En HTTP, la demande suit la réponse de cet appel. Un client peut ne pas écouter ailleurs.
      { signal: extra.signal, relatedRequestId: extra.requestId, timeout: answerTime },
    )
    if (action === 'decline') throw new Error('Autorisation refusée. Aucun crawl lancé.')
    if (action !== 'accept') throw new Error(manual)
    // Pendant la lecture de la demande, un autre appel a pu lancer un crawl.
    session.idle()
  }

  function askSite(origin: string, maxPages: number, lacking: string, extra: Extra, current?: Grant) {
    if (!project) throw new Error('URL hors du périmètre autorisé.')
    const replaced =
      current && current.origin !== origin
        ? ` Ce site remplacera ${current.origin}, qui ne sera plus autorisé.`
        : ''
    const again = !replaced && current && maxPages <= current.maxPages
    return ask(
      `${again ? renewed(lacking) : ''}Autoriser Sillage à explorer ${origin} pour le projet ${project.name}, ${maxPages} URL au plus par crawl, ${extras('public')} ? Les agents de ce projet pourront aussi lire les audits de ce site enregistrés sur ce Mac, avec ton tri des problèmes. ${kept}${replaced}`,
      again ? `${lacking} pour ${origin}` : `${origin} avec ${maxPages} URL`,
      `site ${shell(origin)} --max-pages ${maxPages}`,
      extra,
    )
  }

  function choose(origin: string, maxPages: number, current?: Grant) {
    // Un autre agent du projet a pu changer le site pendant la demande.
    const latest = project?.read()
    if (latest?.origin !== current?.origin || latest?.maxPages !== current?.maxPages)
      throw new Error(moved)
    project?.site(origin, maxPages)
    if (session.sync()?.origin !== origin) throw new Error(moved)
  }

  function askServer(
    { origin, network }: Server,
    maxPages: number,
    lacking: string,
    extra: Extra,
    current?: Served,
  ) {
    if (network === 'local' && unowned(new URL(origin)))
      return ask(
        `${current ? renewed(lacking) : ''}Autoriser les agents du projet ${project?.name} à explorer les serveurs web de ce Mac avec Sillage ? L’accord vaut pour tous les ports, car chaque worktree a le sien. Ils pourront donc interroger n’importe quel service web ouvert sur ce Mac, ${maxProjectPages} URL au plus par crawl, ${extras(network)}. ${kept}`,
        `${current ? lacking + ' avec ' : ''}les serveurs de ce Mac`,
        'server localhost',
        extra,
      )
    const place = {
      local: `${origin}, un nom qui mène à ce Mac et non à Internet,`,
      private: `${origin}, une adresse de ton réseau privé et non d’Internet,`,
      public: `la préproduction ${origin}`,
    }[network]
    const again = current && 'origin' in current && maxPages <= current.maxPages
    return ask(
      `${again ? renewed(lacking) : ''}Autoriser Sillage à explorer ${place} pour le projet ${project?.name}, ${maxPages} URL au plus par crawl, ${extras(network)} ? ${kept}`,
      again ? `${lacking} pour ${origin}` : `${origin} avec ${maxPages} URL`,
      `server ${shell(origin)} --max-pages ${maxPages}`,
      extra,
    )
  }

  const accepted = (origin: string) =>
    project?.access().servers.find((s) => 'origin' in s && s.origin === origin)

  /**
   * Situer un serveur accepté par la personne, en lui demandant son accord s’il manque.
   * named indique qu’elle vient déjà d’accepter ce nom.
   */
  async function admit(origin: string, wanted: Wanted, extra: Extra, grant?: Grant, named = false) {
    if (!project) throw new Error('URL hors du périmètre autorisé.')
    // Chercher un nom le révèle à son propriétaire. Cette recherche attend donc l’accord.
    const early = !accepted(origin) && !unowned(new URL(origin))
    // Chaque demande annonce le nombre d’URL enregistré ensuite. Elle ne réduit jamais un accord.
    const ceiling = (pages: number, given = defaultProjectPages) => Math.max(pages, given)
    if (early && !named)
      await askServer({ origin, network: 'public' }, ceiling(pagesOf(wanted)), '', extra)
    const found = await locate(origin)
    if (found.network === 'public' && wanted.url.startsWith(origin + '/'))
      throw new Error(
        `${origin} est une adresse publique. Passe-la seule dans url, ou indique dans url le site dont elle prépare la mise en ligne.`,
      )
    const known = project.allows(found)
    const exact = known && 'origin' in known ? known.maxPages : undefined
    // L’accord pour tous les serveurs de ce Mac ne fixe pas de limite. Celle du site la remplace.
    const usual = exact ?? (found.network === 'local' && !early ? grant?.maxPages : undefined)
    const pages = pagesOf(wanted, usual)
    const lacking = uncovered(wanted, known)
    const missing = pages > (known ? (exact ?? maxProjectPages) : 0) || !!lacking
    const next = ceiling(pages, exact)
    if (missing && !(early && found.network === 'public'))
      await askServer(found, next, lacking, extra, known)
    // Sans trace de ce nom, sa recherche demanderait un accord à chaque visite.
    if (missing || early) project.serve(found, next)
    return { server: found, pages }
  }

  // Interrompre l’agent arrête la visite. Les pages déjà lues restent consultables.
  async function follow(job: Job, { signal, _meta, sendNotification }: Extra) {
    signal.addEventListener('abort', job.stop, { once: true })
    const progressToken = _meta?.progressToken
    let sent = 0
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            const visited = job.pages + (job.resources ?? 0)
            if (visited === sent) return
            sent = visited
            // Le nombre de fichiers reste inconnu jusqu’à la fin. Un total serait faux.
            const total = job.resources === undefined ? { total: job.limit } : {}
            const params = { progressToken, progress: sent, ...total }
            void sendNotification({ method: 'notifications/progress', params }).catch(() => {})
          }, 1000)
    try {
      await session.wait(job, signal, pause)
    } finally {
      clearInterval(timer)
      signal.removeEventListener('abort', job.stop)
    }
    // Un site retiré pendant l’attente emporte ce crawl et ses résultats.
    session.sync()
    if (session.job() !== job) throw new Error(moved)
    if (job.state === 'failed') throw new Error(job.error + ' La capture précédente reste active.')
    if (job.state === 'done') return result({ state: 'done', ...summary() })
    return result({
      state: 'running',
      url: job.url,
      ...(job.server ? { server: job.server.origin } : {}),
      pages: job.pages,
      limit: job.limit,
      ...(job.resources === undefined ? {} : { resources: job.resources }),
      seconds: Math.round((Date.now() - job.started) / 1000),
      next: 'Rappelle crawl_status jusqu’à state done. L’audit précédent reste consultable.',
    })
  }

  // Une adresse qui ne peut pas être publique désigne un serveur, comme http://localhost:3000.
  async function serverAt(start: URL) {
    if (!project) return
    const known = accepted(start.origin)
    if (known && known.network !== 'public') return start.origin
    if (!unowned(start)) return
    const origin = servedOrigin(start.origin)
    try {
      startUrl(origin)
    } catch {
      return origin
    }
    // Les noms en .test servent souvent aux serveurs de ce Mac. Seul le DNS local les connaît.
    const found = await locate(origin).catch(() => undefined)
    return found && found.network !== 'public' ? origin : undefined
  }

  async function target({ url, server: served, sitemap }: Input, grant?: Grant) {
    const named = served === undefined ? undefined : servedOrigin(typedUrl(served))
    const given = named === grant?.origin ? undefined : named
    const home = grant?.origin ?? given
    const start = url === undefined ? home && URL.parse(home + '/') : URL.parse(typedUrl(url))
    if (!start) throw new Error('Indique l’adresse HTTP ou HTTPS du site à explorer.')
    // Une adresse avec identifiants, paramètres ou fragment diffère de sa forme réduite.
    if (start.href !== start.origin + start.pathname) throw new Error('URL hors du périmètre autorisé.')
    const origin = given ?? (await serverAt(start))
    const site = start.origin === origin ? origin : allowedOrigin(start.origin)
    const xml = sitemap === undefined ? undefined : URL.parse(sitemap)
    if (xml === null || (xml && ![site, origin].some((place) => xml.href === place + xml.pathname)))
      throw new Error('Sitemap hors du périmètre autorisé.')
    return { origin: site, url: start.href, server: origin, sitemap: xml?.href }
  }

  const fixed = project ? undefined : session.sync()
  const scope = fixed
    ? `uniquement ${fixed.origin}, jusqu’à ${fixed.maxPages} URL`
    : 'le site autorisé pour ce projet, ou un serveur qui en sert une autre version. Une nouvelle adresse demande l’accord de la personne'
  const choices = {
    server: address(
      'Serveur de développement ou préproduction à explorer à la place du site, par exemple http://localhost:3000. Les pages gardent l’adresse du site. audit_changes les compare à la version en ligne.',
    ),
    urls: several(
      'Seulement ces pages et la page de départ, sans suivre leurs liens ni accepter de paramètres. Le plus court pour vérifier une correction. Pour un lien cassé, donne sa page et sa cible.',
      maxProjectPages - 1,
    ),
    only: several('Seulement ces dossiers, comme /blog/. Mêmes motifs que robots.txt, avec * et $.'),
    exclude: several('Dossiers à laisser de côté, avec les mêmes motifs.'),
    ignore: several('Paramètres d’URL à ignorer, comme utm_*.'),
    javascript: option(
      'Exécute les scripts de chaque page dans WebKit avant de la lire. À activer pour une application affichée par le navigateur, quand audit_findings signale js_dependent. Par défaut, comme l’audit ouvert.',
    ),
    mobile: option('Demande la version pour téléphone. Par défaut, comme l’audit ouvert.'),
    external: option(
      `Contrôle aussi les liens vers d’autres sites, ${maxResources} au plus. Chaque adresse liée est demandée une fois à son site.`,
    ),
  }
  server.registerTool(
    'crawl_site',
    {
      description: `Sur demande explicite, explore ${scope}. Une requête toutes les 500 ms au plus, sans délai sur ce Mac, ${project ? 'HTML initial sauf avec javascript' : 'HTML initial'}, robots.txt respecté. Rend la main avant une minute. Si state vaut running, continue avec crawl_status. ${project ? 'L’audit devient l’audit actif et s’ajoute à l’historique de Sillage Native, où la personne le retrouve.' : 'Remplace l’audit actif en mémoire, sans l’enregistrer.'}`,
      annotations,
      inputSchema: z.strictObject({
        url: address('Page de départ, sans paramètres. Par défaut, l’accueil du site autorisé.'),
        ...(project ? choices : {}),
        limit: z
          .int()
          .min(1)
          .max(fixed?.maxPages ?? maxProjectPages)
          .optional()
          .describe('Nombre maximal d’URL. Par défaut, celui de l’autorisation.'),
        sitemap: address('Par défaut, celui que déclare robots.txt.'),
        resources: option(
          `Contrôle aussi les images, CSS et JavaScript du site, ${maxResources} au plus, une requête chacun. À activer pour un audit complet.`,
        ),
      }),
    },
    async (args, extra) => {
      const input = args as Input
      const { urls, only, exclude, ignore, resources, external } = input
      const grant = session.sync()
      session.idle()
      const { origin, url, server: served, sitemap } = await target(input, grant)
      // L’agent reçoit ces adresses avec leurs paramètres masqués. Il en demanderait une autre.
      if (urls?.some((value) => value.includes('?')))
        throw new Error(
          'Une adresse de urls s’écrit sans paramètres. Pour lire ces pages, passe leur dossier dans only.',
        )
      const scope = readScope({ list: urls, only, exclude, ignore }, url, served)
      const least = scope?.list && new Set([new URL(url).pathname, ...scope.list]).size
      const { limit } = input
      if (least && limit !== undefined && limit < least)
        throw new Error(`Avec ces urls, limit doit valoir au moins ${least}. La page de départ compte.`)
      const agent = agentName(server.server.getClientVersion())
      // Deux audits ne se comparent que dans le même mode. Sans précision, la visite garde celui de
      // l’audit ouvert.
      const reading = () => {
        if (!project) return {}
        const { javascript, mobile } = { ...session.mode(origin, served), ...input }
        // Cette version de Sillage n’a peut-être pas WebKit. Autant le dire avant de demander un accord.
        try {
          if (javascript) findRenderer()
        } catch (error) {
          throw new Error(
            (error as Error).message + ' Pour lire le HTML initial, passe javascript: false.',
          )
        }
        return { javascript, mobile }
      }
      let mode = reading()
      const visit = (limit: number, server?: Server) => {
        const request = { url, server, sitemap, scope, limit, resources, external, ...mode, agent }
        return follow(session.start(request), extra)
      }
      const wanted: Wanted = { url, limit, least, external, scripts: mode.javascript }
      const visitServer = async (origin: string, named?: boolean) => {
        const { server, pages } = await admit(origin, wanted, extra, grant, named)
        return visit(pages, server)
      }
      if (served) return visitServer(served)
      const known = grant?.origin === origin ? grant : undefined
      const pages = pagesOf(wanted, known?.maxPages)
      const next = Math.max(pages, known?.maxPages ?? defaultProjectPages)
      const lacking = uncovered(wanted, known)
      const missing = !known || pages > known.maxPages || !!lacking
      if (missing) await askSite(origin, next, lacking, extra, grant)
      // DDEV et Lando donnent un nom de domaine aux serveurs de ce Mac. Ce ne sont pas des sites.
      const found = project && (await locate(origin).catch(() => undefined))
      if (found && found.network !== 'public') return visitServer(origin, true)
      if (missing) {
        choose(origin, next, grant)
        // Le site accepté peut avoir un audit, qui vient de s’ouvrir.
        mode = reading()
      }
      return visit(pages)
    },
  )
  server.registerTool(
    'crawl_status',
    {
      description:
        'Attend la fin du crawl en cours, moins d’une minute par appel. stop l’arrête et garde les pages déjà lues.',
      annotations: { ...annotations, idempotentHint: true, openWorldHint: false },
      inputSchema: z.strictObject({ stop: z.boolean().optional() }),
    },
    async ({ stop }, extra) => {
      session.sync()
      const job = session.job()
      if (!job) throw new Error('Aucun crawl lancé depuis cette connexion.')
      if (stop) job.stop()
      return follow(job, extra)
    },
  )
}
