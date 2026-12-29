import { readFile } from 'node:fs/promises'
import { geoAudit, geoAnswer } from './geo.ts'
import { queryAnswer } from './query.ts'
import { defaultReportOptions, reportHtml } from './report.ts'
import { jsonFile, loadCrawl } from './snapshot.ts'
import { maxResources } from './technical-collect.ts'
import { parseArgs } from 'node:util'
import { demo, demoBefore } from './demo.ts'
import { pending } from './checkpoint.ts'
import { crawl } from './crawler.ts'
import { entries, listLimit, readScope, scopeNotes } from './scope.ts'
import { continues, LockedError, target } from './server.ts'
import { serverNotes } from './technical-server.ts'
import { insights } from './insights.ts'
import { insightAnswer } from './insight-chat.ts'
import { linking, linkNotes } from './linking.ts'
import { answer, audit } from './audit.ts'
import { providers } from './providers.ts'
import { compare, evaluate } from './compare.ts'
import { checks, defaultRule, maxRuleBytes, parseRule } from './contracts.ts'
import { exportComparison } from './exports.ts'
import type { Crawl } from './types.ts'
import { typedUrl } from './urls.ts'
import { withWebKit, type Render } from './webkit.ts'

// A closed pipe must not look like a failed SEO assertion to a CI runner.
process.stdout.once('error', () => {
  process.exitCode = 3
  console.error('Écriture du rapport impossible.')
})

const help = `Sillage · node src/cli.ts <commande>
  demo [question]
  crawl <URL> [limite] [question] [--server URL] [--login] [--sitemap URL] [--checkpoint progression.sqlite]
        [--list adresses.txt] [--only DOSSIER] [--exclude DOSSIER] [--ignore PARAMÈTRE]
        [--javascript] [--mobile] [--resources] [--external]
  insights <audit.json> | --demo
  links <audit.json> | --demo
  geo <audit.json> | --demo
  report <audit.json> | --demo [options.json]
  mcp install [codex] [claude] [paradev] [--dry-run] | uninstall
  mcp site <origine> [--max-pages 100] | server localhost | status | reset
  mcp tools | call <outil> [JSON] [--crawl [--server URL] [--urls CHEMIN] [--only DOSSIER] [--exclude DOSSIER]
        [--ignore PARAMÈTRE] [--javascript] [--mobile] [--resources] [--external]]
  mcp --workspace [--project DOSSIER] | http [--port 37373]
  mcp [--snapshot audit.json | --history sillage.sqlite --id N] [--allow-origin URL]
  providers
  compare <avant.json> <apres.json> [regle.json] [--csv] [--include-query]
  check   <avant.json> <apres.json> [regle.json] [--csv] [--include-query]

Remplace les deux audits par --demo pour essayer sans réseau.
Exemple hors ligne    node src/cli.ts compare --demo --csv
Exemple de capture    node src/cli.ts crawl https://example.org 20 > avant.json
Avant mise en ligne   node src/cli.ts crawl https://example.org 20 --server http://localhost:3000 > apres.json

La limite est de 1 à 10 000 URL. Le CLI lit le HTML initial.
--javascript exécute d’abord les scripts de chaque page dans WebKit, sur Mac.
--server désigne le serveur local ou la préproduction qui répond à la place du site.
Un serveur local s’explore aussi seul, avec crawl http://localhost:3000.
--login envoie l’identifiant et le mot de passe d’un site protégé, lus dans SILLAGE_LOGIN sous la forme
identifiant:mot de passe. Ils ne partent que vers ce site ou ce serveur, et ne sont écrits nulle part.
--list lit les adresses d’un fichier, une par ligne, sans suivre leurs liens.
--only et --exclude choisissent des dossiers comme robots.txt, avec * et $. --ignore retire un paramètre
des adresses, comme utm_*. Ces trois options se répètent.
--mobile se présente comme un téléphone.
--resources contrôle aussi les images, CSS et JavaScript du site, ${maxResources} au plus.
--external contrôle aussi les liens vers d’autres sites, ${maxResources} au plus. Chacun reçoit une demande.
Rejoue la commande avec le même --checkpoint pour reprendre une visite.
Une fois le crawl terminé, utilise un nouveau fichier pour la prochaine visite.
Les captures de crawl et demo et les rapports insights et links conservent les URL intégrales.
compare et check masquent les paramètres par défaut. --include-query les conserve.
Sortie JSON ou CSV avec --csv. Rediriger stdout pour enregistrer le rapport.
Règle par défaut    ${JSON.stringify(defaultRule)}
Contrôles           ${Object.keys(checks).join(', ')}
Codes de compare    0 rapport produit, 3 erreur
Codes de check      0 succès, 1 régression, 2 données insuffisantes, 3 erreur`

async function compareFiles(cmd: 'compare' | 'check', args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      demo: { type: 'boolean' },
      csv: { type: 'boolean' },
      'include-query': { type: 'boolean' },
    },
  })
  const expected = values.demo ? 0 : 2
  if (positionals.length < expected || positionals.length > expected + 1) throw new Error(help)
  const rule =
    positionals.length === expected
      ? defaultRule
      : parseRule(await jsonFile(positionals[expected], maxRuleBytes, 'Fichier de règle'))
  const before = values.demo ? await demoBefore() : await loadCrawl(positionals[0], 'Audit avant')
  const after = values.demo ? await demo() : await loadCrawl(positionals[1], 'Audit après')
  const diff = compare(before, after, rule.check)
  const report = exportComparison(diff, rule, values.csv ? 'csv' : 'json', !values['include-query'])
  process.stdout.write(values.csv ? report : report + '\n')
  if (cmd === 'check') {
    process.exitCode = { pass: 0, fail: 1, unknown: 2 }[evaluate(diff, rule).status]
  }
}

/** Un mot de passe écrit dans la commande resterait dans l’historique du terminal. */
function loginFromEnvironment() {
  const { SILLAGE_LOGIN } = process.env
  if (!SILLAGE_LOGIN)
    throw new Error(
      'Mets identifiant:mot de passe dans la variable SILLAGE_LOGIN avant d’utiliser --login.',
    )
  return SILLAGE_LOGIN
}

/** Sans Search Console, aucune page n’est prioritaire. */
function linkReport(data: Crawl) {
  const { targets, measured: _, ...counts } = linking(data)
  return {
    ...counts,
    notes: linkNotes(counts, data),
    targets: targets.map(({ priority: _, ...target }) => target),
  }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd || [cmd, ...args].some((arg) => arg === '--help' || arg === '-h')) return console.log(help)
  if (cmd === 'compare' || cmd === 'check') return compareFiles(cmd, args)
  if (cmd === 'providers') return console.log(JSON.stringify(await providers(), null, 2))
  if (cmd === 'mcp') return (await import('./mcp.ts')).startMcp(args)
  if (cmd === 'geo' || cmd === 'report') {
    if (!args.length || args.length > (cmd === 'geo' ? 1 : 2)) throw new Error(help)
    const data = args[0] === '--demo' ? await demo() : await loadCrawl(args[0], 'Audit')
    if (cmd === 'geo') return console.log(JSON.stringify(geoAudit(data), null, 2))
    const options = args[1] ? await jsonFile(args[1], maxRuleBytes, 'Options du rapport') : {}
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw new Error('Options du rapport invalides.')
    return console.log(reportHtml(data, { ...defaultReportOptions, ...options }))
  }
  if (cmd === 'insights' || cmd === 'links') {
    if (args.length !== 1) throw new Error(help)
    const data = args[0] === '--demo' ? await demo() : await loadCrawl(args[0], 'Audit')
    const { seed, created, truncated } = data
    const report = cmd === 'insights' ? insights(data) : linkReport(data)
    return console.log(JSON.stringify({ seed, created, truncated, ...report }, null, 2))
  }
  if (cmd !== 'demo' && cmd !== 'crawl') throw new Error(help)
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      server: { type: 'string' },
      login: { type: 'boolean' },
      sitemap: { type: 'string' },
      checkpoint: { type: 'string' },
      list: { type: 'string' },
      only: { type: 'string', multiple: true },
      exclude: { type: 'string', multiple: true },
      ignore: { type: 'string', multiple: true },
      javascript: { type: 'boolean' },
      mobile: { type: 'boolean' },
      resources: { type: 'boolean' },
      external: { type: 'boolean' },
    },
  })
  if (cmd === 'demo' && Object.keys(values).length) throw new Error(help)
  let data: Crawl
  if (cmd === 'demo') data = await demo()
  else {
    const address = positionals.shift() ?? ''
    const { list: file, only, exclude, ignore, checkpoint, resources, external, mobile } = values
    const list = file === undefined ? undefined : entries(await readFile(file, 'utf8'))
    if (list && !list.length) throw new Error('Cette liste d’adresses est vide.')
    const limit = Number(positionals.shift() ?? Math.max(20, list ? listLimit(list.length) : 0))
    const login = values.login ? loginFromEnvironment() : undefined
    if (values.checkpoint !== undefined && !values.checkpoint.trim())
      throw new Error('Chemin de reprise manquant.')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    try {
      const start = typedUrl(address)
      const place = values.server === undefined ? undefined : typedUrl(values.server)
      const scope = readScope({ list, only, exclude, ignore }, start, place)
      const saved = checkpoint ? pending(checkpoint) : null
      const { seed, server } =
        saved && continues(saved, start, place)
          ? saved
          : await target(start, place, controller.signal, login)
      const sitemap = values.sitemap ? URL.parse(values.sitemap, seed)?.href : undefined
      if (values.sitemap !== undefined && !sitemap) throw new Error('URL du sitemap invalide.')
      const { signal } = controller
      const options = { server, login, limit, sitemap, checkpoint, scope, mobile, resources, external }
      const visit = (render?: Render) => crawl(seed, { ...options, render, signal })
      data = await (values.javascript ? withWebKit(signal, visit) : visit())
    } catch (e) {
      if (e instanceof LockedError && !login) throw new Error(e.message + ' Ajoute --login.')
      if (controller.signal.aborted)
        throw new Error(
          values.checkpoint
            ? 'Crawl suspendu. Rejoue la commande pour reprendre.'
            : 'Crawl interrompu.',
        )
      throw e
    } finally {
      process.removeListener('SIGINT', stop)
    }
    const notes = [...scopeNotes(data), ...serverNotes(data)]
    if (notes.length) console.error(notes.join('\n'))
  }
  if (!positionals.length) return console.log(JSON.stringify(data, null, 2))
  const question = positionals.join(' ')
  const selection = geoAnswer(data, question) ?? queryAnswer(data, question)
  if (selection) return console.log(JSON.stringify(selection, null, 2))
  const report = insightAnswer(data, question)
  if (report)
    return console.log(
      JSON.stringify({ text: report.text, section: report.map, count: report.count }, null, 2),
    )
  const result = answer(data, question)
  const { groups, brokenSet } = audit(data)
  console.log(
    JSON.stringify(
      {
        ...result,
        rows: groups[result.filter].map((p) => ({
          url: p.url,
          status: p.status,
          brokenLinks: p.links.filter((link) => brokenSet.has(link)),
        })),
      },
      null,
      2,
    ),
  )
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = ['crawl', 'demo', 'providers'].includes(process.argv[2]) ? 1 : 3
})
