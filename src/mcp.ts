import { parseArgs } from 'node:util'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import manifest from '../native/package.json' with { type: 'json' }
import { locate } from './address.ts'
import { checks, type Check } from './contracts.ts'
import { crawl } from './crawler.ts'
import { demo, demoBefore } from './demo.ts'
import { pageChanges, ruleChanges } from './evolution.ts'
import { narrow, selection } from './mcp-audit.ts'
import { localCall } from './mcp-call.ts'
import { registerCrawl } from './mcp-crawl.ts'
import { readHistory } from './mcp-history.ts'
import { serveHttp } from './mcp-http.ts'
import { installCommand } from './mcp-install.ts'
import { instructions, registerPrompts } from './mcp-prompts.ts'
import { count, identifier, pageQuery, pagination, pathPrefix, result, status } from './mcp-schema.ts'
import { createSession, waitMs, type Capture } from './mcp-session.ts'
import { allowedOrigin, commandName, projectCommand, workspace } from './mcp-workspace.ts'
import { healthBeside } from './measure.ts'
import { paginate, sections, type PageQuery } from './query-engine.ts'
import { open } from './server.ts'
import { loadCrawl } from './snapshot.ts'
import { unrendered } from './technical-page.ts'
import { standalone } from './technical-server.ts'
import { triagePath } from './triage-store.ts'
import { findRenderer, withWebKit } from './webkit.ts'

function positive(raw: string, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(raw)
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n) || n > max)
    throw new Error('Identifiant ou limite invalide.')
  return n
}

async function settings(args: string[]) {
  const { values: v, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      demo: { type: 'boolean' },
      workspace: { type: 'boolean' },
      project: { type: 'string' },
      snapshot: { type: 'string' },
      before: { type: 'string' },
      history: { type: 'string' },
      id: { type: 'string' },
      'before-id': { type: 'string' },
      'allow-origin': { type: 'string' },
      'max-pages': { type: 'string' },
      'include-query': { type: 'boolean' },
    },
  })
  if (
    tokens.length !== Object.keys(v).length ||
    Object.values(v).some((x) => typeof x === 'string' && !x.trim())
  )
    throw new Error('Une option MCP est vide ou répétée.')
  if (
    (v.project && !v.workspace) ||
    (v.workspace && tokens.length !== (v.project ? 2 : 1)) ||
    [v.demo, v.history, v.snapshot].filter(Boolean).length > 1 ||
    (v.before && !v.snapshot) ||
    Boolean(v.history) !== Boolean(v.id) ||
    (v['before-id'] && !v.history) ||
    (v['max-pages'] && !v['allow-origin'])
  )
    throw new Error(
      'Choisis --workspace [--project DOSSIER], la démo, --snapshot FICHIER [--before FICHIER] ou --history BASE --id N [--before-id N]. --max-pages exige --allow-origin.',
    )
  const project = v.workspace ? workspace(v.project) : undefined
  const grant = v['allow-origin']
    ? {
        origin: allowedOrigin(v['allow-origin']),
        maxPages: positive(v['max-pages'] ?? '20', 100),
      }
    : undefined
  let capture: Capture
  if (v.snapshot) {
    capture = {
      source: 'snapshot',
      current: await loadCrawl(v.snapshot, 'Capture'),
      before: v.before ? await loadCrawl(v.before, 'Référence') : undefined,
    }
  } else if (v.history && v.id) {
    const before = v['before-id']
    capture = {
      source: 'history',
      ...readHistory(v.history, positive(v.id), before === undefined ? undefined : positive(before)),
    }
  } else capture = { source: 'demo', current: await demo(), before: await demoBefore() }
  const sorted = v.history && triagePath(v.history)
  return { capture, project, grant, sorted, includeQuery: v['include-query'] ?? false }
}

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

/** Les chemins, les identifiants de capture et le périmètre réseau ne dépendent jamais de l’agent. */
export async function createMcpServer(
  args: string[],
  run: typeof crawl = crawl,
  pause = waitMs,
  system = { locate, open, withWebKit, findRenderer },
) {
  const options = await settings(args)
  const { project } = options
  const session = createSession(options, run, system.open, system.withWebKit)
  const server = new McpServer({ name: 'sillage', version: manifest.version }, { instructions })
  // La fermeture du client doit aussi abandonner un éventuel crawl en cours.
  server.server.onclose = session.close

  function next() {
    const { source, before, current } = session.capture()
    const grant = session.sync()
    if (session.job()?.state === 'running') return 'Un crawl est en cours. Suis-le avec crawl_status.'
    const empty = current.pages.filter(unrendered).length
    if (project && source !== 'demo' && !current.javascript && empty) {
      const { origin, pathname } = new URL(current.seed)
      // Sans ces adresses, la visite partirait de l’accueil du site en ligne.
      const again = ['javascript', 'url ' + origin + pathname]
      if (current.server) again.push('server ' + current.server.origin)
      const { list, ...folders } = current.scope ?? {}
      const same = [...(list === undefined ? [] : ['urls']), ...Object.keys(folders)]
      if (same.length) again.push('les mêmes ' + same.join(', '))
      return `Pages presque vides sans leurs scripts · ${empty} sur ${current.pages.length}. Relance crawl_site avec ${new Intl.ListFormat('fr').format(again)} pour les lire. Sinon, audit_overview pour les priorités.`
    }
    if (source !== 'demo' && grant && standalone(current))
      return `audit_overview pour les priorités. Pour comparer cette version à ${grant.origin}, relance crawl_site avec server et sans url.`
    if (source !== 'demo')
      return before
        ? 'audit_overview pour les priorités, audit_changes pour l’évolution depuis la référence.'
        : 'audit_overview pour les priorités, puis audit_findings pour les preuves.'
    if (grant)
      return `Données fictives. Aucun audit de ${grant.origin} n’est ouvert. crawl_site l’explore, sur demande explicite.`
    return project
      ? `Données fictives. Appelle crawl_site avec l’adresse voulue pour demander l’autorisation, ou exécute ${commandName()} site https://example.org dans le projet.`
      : 'Données fictives, pour essayer les outils.'
  }

  function summary() {
    const grant = session.sync()
    const { source, id, current, before } = session.capture()
    const servers = project?.access().servers
    let saved: number | null = null
    let notice = session.notice()
    if (project && grant) {
      try {
        const { audits, notice: missing } = session.history(grant.origin).list()
        saved = audits.length
        notice ??= missing
      } catch (error) {
        // L’historique est facultatif. L’agent peut toujours explorer le site.
        notice ??= (error as Error).message
      }
    }
    return {
      source,
      ...(id ? { audit: id } : {}),
      ...(current.agent ? { agent: current.agent } : {}),
      ...session.query().summary(),
      workspace: !!project,
      ...(project ? { project: project.name, savedAudits: saved } : {}),
      allowedOrigin: grant?.origin ?? null,
      maxPages: grant?.maxPages ?? null,
      ...(servers
        ? { allowedServers: servers.map((s) => ('origin' in s ? s.origin : 'localhost')) }
        : {}),
      beforeAvailable: !!before,
      before: before?.created ?? null,
      ...(before?.server ? { beforeServer: before.server.origin } : {}),
      ...(notice ? { notice } : {}),
      next: next(),
    }
  }

  // Relire le choix du site avant chaque réponse. Un retrait s’applique tout de suite.
  function consult<T extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: T,
    answer: (args: z.output<z.ZodObject<T>>) => Record<string, unknown>,
  ) {
    server.registerTool(
      name,
      { description, annotations: read, inputSchema: z.strictObject(shape) as z.ZodObject },
      (input) => {
        session.sync()
        return result(answer(input as z.output<z.ZodObject<T>>))
      },
    )
  }
  const observation = (data: Record<string, unknown>) => ({ source: session.capture().source, ...data })

  consult(
    'audit_summary',
    'Audit actif · site, date, couverture, statuts HTTP, maillage et sitemap. next indique la suite.',
    {},
    summary,
  )
  consult(
    'audit_overview',
    'Plan de correction par gravité puis nombre d’URL. health est la part des pages lues sans erreur. sections montre les dossiers les plus touchés. checked compte les URL évaluées, affected celles avec constat, unknown les incertitudes. ignored compte ce que la personne a choisi d’ignorer, et corrections où en sont celles qu’elle annonce.',
    { ...pagination, category: selection.category, severity: selection.severity, pathPrefix },
    (q) => session.view().overview(q),
  )
  consult(
    'audit_rules',
    'Tous les contrôles, même sans constat, avec périmètre, correction et compteurs. Donne les codes de audit_findings. own_N désigne ceux de la personne, dismissed ceux qu’elle ignore.',
    { ...pagination, ...selection },
    (q) => session.view().catalog(q),
  )
  consult(
    'audit_findings',
    'Preuves, URL sources et cibles. rules décrit chaque contrôle et sa correction. Une URL peut porter plusieurs preuves. done date la correction que la personne annonce.',
    {
      ...pagination,
      ...narrow,
      state: z
        .enum(['affected', 'unknown'])
        .optional()
        .describe('unknown liste les URL non vérifiées d’un code.'),
      page: identifier.optional(),
      pathPrefix,
    },
    (q) => session.view().evidence(q),
  )
  consult(
    'audit_changes',
    'Évolution par contrôle et URL depuis l’audit de référence. counts précède le filtre change. Une URL non vérifiée reste unknown. removed compte les constats partis avec leur page, supprimée, redirigée ou qu’aucun lien n’atteint plus. outside, ceux des pages que cette visite ne devait pas lire.',
    { ...pagination, ...narrow, change: z.enum(ruleChanges).optional() },
    (q) => session.view().delta(q),
  )
  consult(
    'page_changes',
    'Pages ajoutées, retirées ou modifiées depuis l’audit de référence. Titre, description, H1, canonique, noindex ajouté ou retiré et texte remanié. before et after citent le site. unread et unseen restent à vérifier, faute d’une visite complète. Les défauts sont dans audit_changes.',
    { ...pagination, change: z.enum(pageChanges).optional(), pathPrefix },
    (q) => session.view().turnover(q),
  )
  consult(
    'list_pages',
    'Pages et preuves SEO. Combine tous les critères, bornes incluses. Les longueurs et H1 concernent les pages HTML 200.',
    pageQuery,
    (q) => observation(session.query().pages(q as PageQuery)),
  )
  consult(
    'get_page',
    'Une page avec ses constats, sources de liens et liens cassés.',
    { page: identifier },
    ({ page }) => observation(session.query().detail(page)),
  )
  consult(
    'get_links',
    'Liens internes uniques source → cible. Avec page, liens entrants par défaut. Les codes filtrent la cible.',
    {
      ...pagination,
      page: identifier.optional(),
      direction: z.enum(['incoming', 'outgoing']).optional(),
      targetStatus: status.optional(),
      brokenOnly: z.boolean().optional(),
    },
    (q) => observation(session.query().links(q)),
  )
  consult(
    'list_issues',
    'Groupes de pages utilisables dans list_pages.filters, avec compteurs et exemples.',
    {},
    () => observation(session.query().issues()),
  )
  consult(
    'site_insights',
    'Chaînes, boucles, doublons de texte, état du sitemap ou fichiers. group pagine les membres d’un groupe. orphans désigne les candidats sans lien entrant observé. resources liste les images, CSS et JavaScript contrôlés, en défaut d’abord.',
    { ...pagination, section: z.enum(sections), group: z.int().positive().optional() },
    (q) => observation(session.query().analysis(q)),
  )
  consult(
    'link_ideas',
    'Liens internes à ajouter. Chaque page listée est citée par d’autres qui ne la lient pas, la moitié la moins bien reliée du site d’abord. ideas compte ces pages, rank est sa place parmi ranked selon les liens reçus, tied le nombre d’autres à égalité. Avec page, toutes celles qui la citent. words reprend le titre de la page à relier, pas la phrase de la source. Relis cette phrase avant de poser le lien.',
    { ...pagination, page: identifier.optional() },
    (q) => session.links()(q),
  )
  consult(
    'compare_runs',
    'Compare chaque couple source et cible avec l’audit de référence. Par défaut, nouveaux liens vers des 404. verdict précède la pagination.',
    {
      ...pagination,
      check: z.enum(Object.keys(checks) as Check[]).optional(),
      change: z.enum(['new', 'persistent', 'resolved', 'unknown']).optional(),
      threshold: count.optional(),
    },
    (q) => {
      const { before } = session.capture()
      if (!before) throw new Error('Aucune référence pour cet audit. audit_summary l’indique.')
      return observation(session.query().changes(before, q))
    },
  )
  if (project) {
    const granted = () => {
      const grant = session.sync()
      if (!grant)
        throw new Error(`Aucun site autorisé pour ce projet. ${commandName()} site https://example.org`)
      return grant.origin
    }
    consult(
      'list_audits',
      'Audits du site autorisé enregistrés dans Sillage, du plus récent au plus ancien. agent nomme celui qui a lancé la visite, sinon elle vient de la personne. list signale une visite limitée à quelques adresses. health ajoute la santé de chacun, pour suivre le site dans le temps. Ne rapproche alors que les audits comparable, qui ont lu le même site avec les mêmes contrôles que l’audit ouvert.',
      { ...pagination, health: z.boolean().optional() },
      ({ health, ...q }) => {
        const origin = granted()
        const { id: active, current } = session.capture()
        const { list, read } = session.history(origin)
        const { audits, notice } = list()
        const healthOf = healthBeside(current, session.triage())
        function measured(id: string) {
          try {
            return healthOf(read(id))
          } catch {
            // Un audit illisible garde sa ligne.
            return { health: null, comparable: false }
          }
        }
        return {
          origin,
          active: active ?? null,
          ...(notice ? { notice } : {}),
          ...paginate(audits, q, ({ seed, ...audit }) => ({
            ...audit,
            seed: seed.split(/[?#]/, 1)[0],
            ...(health && measured(audit.id)),
          })),
        }
      },
    )
    consult(
      'open_audit',
      'Ouvre un audit de list_audits. Sans before, la référence est l’audit précédent de la même adresse, en ligne de préférence.',
      {
        id: z.string().max(24),
        before: z.string().max(24).optional().describe('Audit de référence, plus ancien.'),
      },
      ({ id, before }) => {
        session.open(granted(), id, before)
        return summary()
      },
    )
  }
  if (project || options.grant) registerCrawl(server, session, { project, pause, ...system, summary })
  registerPrompts(server)
  return server
}

export async function startMcp(args: string[]): Promise<void> {
  const print = (data: unknown) => console.log(JSON.stringify(data, null, 2))
  switch (args[0]) {
    case 'http':
      return serveHttp(args.slice(1), createMcpServer)
    case 'site':
    case 'server':
    case 'status':
    case 'reset':
      return print(await projectCommand(args))
    case 'install':
    case 'uninstall':
      return print(await installCommand(args))
    case 'tools':
    case 'call':
      return print(await localCall(await createMcpServer(['--workspace']), args))
  }
  const server = await createMcpServer(args)
  await server.connect(new StdioServerTransport())
  process.stdin.once('end', () => void server.close())
}
