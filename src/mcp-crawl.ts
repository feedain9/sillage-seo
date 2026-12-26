import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { result } from './mcp-schema.ts'
import type { Job, Session } from './mcp-session.ts'
import { shell } from './shell.ts'
import { maxResources } from './technical-collect.ts'
import {
  allowedOrigin,
  commandName,
  defaultProjectPages,
  maxProjectPages,
  type Grant,
  type Project,
} from './mcp-workspace.ts'

type Options = {
  project?: Project
  pause: number
  summary: () => Record<string, unknown>
}
type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>
// Le délai laisse le temps de lire la demande. L’annulation de l’appel la ferme aussi.
const answerTime = 10 * 60 * 1000
const moved =
  'Le site autorisé pour ce projet a changé entre-temps. Relis audit_summary, puis recommence.'
const address = (description: string) => z.string().min(1).max(4096).optional().describe(description)

/** Seuls outils qui touchent au réseau. Une seule origine, choisie par la personne. */
export function registerCrawl(server: McpServer, session: Session, options: Options) {
  const { project, pause, summary } = options
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  }
  // L’agent ne peut pas accorder un site. La demande s’affiche dans le client et la
  // réponse vient de la personne. Sans ce formulaire, elle exécute la commande.
  async function authorize(origin: string, maxPages: number, extra: Extra, current?: Grant) {
    if (!project) throw new Error('URL hors du périmètre autorisé.')
    const command = `${commandName()} site ${shell(origin)} --max-pages ${maxPages}`
    const manual = `Ce projet n’autorise pas encore ${origin} avec ${maxPages} URL. À exécuter dans son dossier, si la personne est d’accord · ${command}`
    if (!server.server.getClientCapabilities()?.elicitation?.form) throw new Error(manual)
    const replaced =
      current && current.origin !== origin
        ? ` Ce site remplacera ${current.origin}, qui ne sera plus autorisé.`
        : ''
    const { action } = await server.server.elicitInput(
      {
        message: `Autoriser Sillage à explorer ${origin} pour le projet ${project.name}, ${maxPages} URL au plus par crawl, plus ${maxResources} images, CSS et JavaScript si leur contrôle est demandé ? Les agents de ce projet pourront aussi lire les audits de ce site enregistrés sur ce Mac.${replaced}`,
        requestedSchema: { type: 'object', properties: {} },
      },
      // En HTTP, la demande suit la réponse de cet appel. Un client peut ne pas écouter ailleurs.
      { signal: extra.signal, relatedRequestId: extra.requestId, timeout: answerTime },
    )
    if (action === 'decline') throw new Error('Autorisation refusée. Aucun crawl lancé.')
    if (action !== 'accept') throw new Error(manual)
    // Pendant la lecture de la demande, un autre appel a pu lancer un crawl et un autre
    // agent du projet changer le site.
    session.idle()
    const latest = project.read()
    if (latest?.origin !== current?.origin || latest?.maxPages !== current?.maxPages)
      throw new Error(moved)
    project.site(origin, maxPages)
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
      pages: job.pages,
      limit: job.limit,
      ...(job.resources === undefined ? {} : { resources: job.resources }),
      seconds: Math.round((Date.now() - job.started) / 1000),
      next: 'Rappelle crawl_status jusqu’à state done. L’audit précédent reste consultable.',
    })
  }

  function target(url: string | undefined, sitemap: string | undefined, grant?: Grant) {
    const start = url === undefined ? grant && URL.parse(grant.origin + '/') : URL.parse(url)
    if (!start) throw new Error('Indique l’adresse HTTP ou HTTPS du site à explorer.')
    // Une adresse avec identifiants, paramètres ou fragment diffère de sa forme réduite.
    if (start.href !== start.origin + start.pathname) throw new Error('URL hors du périmètre autorisé.')
    const xml = sitemap === undefined ? undefined : URL.parse(sitemap)
    if (xml === null || (xml && xml.href !== start.origin + xml.pathname))
      throw new Error('Sitemap hors du périmètre autorisé.')
    return { origin: allowedOrigin(start.origin), url: start.href, sitemap: xml?.href }
  }

  const fixed = project ? undefined : session.sync()
  const scope = fixed
    ? `uniquement ${fixed.origin}, jusqu’à ${fixed.maxPages} URL`
    : 'le site autorisé pour ce projet. Une autre adresse demande l’accord de la personne'
  server.registerTool(
    'crawl_site',
    {
      description: `Sur demande explicite, explore ${scope}. Une requête toutes les 500 ms au plus, HTML initial, robots.txt respecté. Rend la main avant une minute. Si state vaut running, continue avec crawl_status. Remplace l’audit actif en mémoire, sans l’enregistrer.`,
      annotations,
      inputSchema: z.strictObject({
        url: address('Page de départ, sans paramètres. Par défaut, l’accueil du site autorisé.'),
        limit: z
          .int()
          .min(1)
          .max(fixed?.maxPages ?? maxProjectPages)
          .optional()
          .describe('Nombre maximal d’URL. Par défaut, celui de l’autorisation.'),
        sitemap: address('Par défaut, celui que déclare robots.txt.'),
        resources: z
          .boolean()
          .optional()
          .describe(
            `Contrôle aussi les images, CSS et JavaScript du site, ${maxResources} au plus, une requête chacun. À activer pour un audit complet.`,
          ),
      }),
    },
    async ({ url, limit, sitemap, resources }, extra) => {
      let grant = session.sync()
      session.idle()
      const request = target(url, sitemap, grant)
      const known = grant?.origin === request.origin ? grant.maxPages : undefined
      const pages = limit ?? known ?? defaultProjectPages
      if (known === undefined || pages > known) {
        const ceiling = known === undefined ? Math.max(pages, defaultProjectPages) : pages
        await authorize(request.origin, ceiling, extra, grant)
        grant = session.sync()
        if (grant?.origin !== request.origin) throw new Error(moved)
      }
      const job = session.start({
        url: request.url,
        sitemap: request.sitemap,
        limit: pages,
        resources,
      })
      return follow(job, extra)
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
