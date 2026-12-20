import { readFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { demo, demoBefore } from './demo.ts'
import { crawl } from './crawler.ts'
import { insights } from './insights.ts'
import { insightAnswer } from './insight-chat.ts'
import { answer, audit } from './audit.ts'
import { providers } from './providers.ts'
import { compare, evaluate } from './compare.ts'
import { checks, defaultRule, maxRuleBytes, parseRule } from './contracts.ts'
import { exportComparison } from './exports.ts'
import type { Crawl } from './types.ts'

// A closed pipe must not look like a failed SEO assertion to a CI runner.
process.stdout.once('error', () => {
  process.exitCode = 3
  console.error('Écriture du rapport impossible.')
})

const help = `Sillage · node src/cli.ts <commande>
  demo [question]
  crawl <URL> [limite] [question] [--sitemap URL] [--checkpoint progression.sqlite]
  insights <audit.json> | --demo
  providers
  compare <avant.json> <apres.json> [regle.json] [--csv] [--include-query]
  check   <avant.json> <apres.json> [regle.json] [--csv] [--include-query]

Remplace les deux audits par --demo pour essayer sans réseau.
Exemple hors ligne    node src/cli.ts compare --demo --csv
Exemple de capture    node src/cli.ts crawl https://example.org 20 > avant.json

La limite est de 1 à 10 000 URL. Le CLI utilise le HTML initial.
Rejoue la commande avec le même --checkpoint pour reprendre une visite.
Une fois le crawl terminé, utilise un nouveau fichier pour la prochaine visite.
Les captures de crawl et demo et le rapport insights conservent les URL intégrales.
compare et check masquent les paramètres par défaut. --include-query les conserve.
Sortie JSON ou CSV avec --csv. Rediriger stdout pour enregistrer le rapport.
Règle par défaut    ${JSON.stringify(defaultRule)}
Contrôles           ${Object.keys(checks).join(', ')}
Codes de compare    0 rapport produit, 3 erreur
Codes de check      0 succès, 1 régression, 2 données insuffisantes, 3 erreur`

async function jsonFile(path: string, limit: number, label: string): Promise<unknown> {
  const file = await stat(path).catch(() => null)
  if (!file?.isFile() || file.size > limit) throw new Error(label + ' inaccessible ou trop volumineux.')
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(label + ' illisible ou JSON invalide.')
  }
}

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input)
}

function urlOf(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 4096) return null
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
  return url
}

function bounded(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function isCrawl(data: unknown): data is Crawl {
  if (!record(data) || typeof data.truncated !== 'boolean' || !Array.isArray(data.pages)) return false
  const seed = urlOf(data.seed)
  if (!seed || !bounded(data.pages.length, 1, 10000)) return false
  if (data.limit !== undefined && !bounded(data.limit, data.pages.length, 10000)) return false
  if (
    data.created !== undefined &&
    (typeof data.created !== 'string' ||
      !/^\d{4}-\d\d-\d\dT/.test(data.created) ||
      !Number.isFinite(Date.parse(data.created)))
  )
    return false
  if (data.rulesVersion !== undefined && typeof data.rulesVersion !== 'string') return false
  if (
    data.reasons !== undefined &&
    (!Array.isArray(data.reasons) || !data.reasons.every((x) => typeof x === 'string'))
  )
    return false

  if (data.javascript !== undefined && typeof data.javascript !== 'boolean') return false
  if (data.sitemap !== undefined) {
    const xml = data.sitemap
    if (
      !record(xml) ||
      urlOf(xml.url)?.origin !== seed.origin ||
      !Array.isArray(xml.urls) ||
      xml.urls.length > 10000 ||
      !xml.urls.every((u) => urlOf(u)?.origin === seed.origin) ||
      !bounded(xml.files, 0, 25) ||
      !bounded(xml.skipped, 0, Number.MAX_SAFE_INTEGER) ||
      !Array.isArray(xml.errors) ||
      !xml.errors.every((e) => typeof e === 'string')
    )
      return false
  }
  const seen = new Set<string>()
  for (const page of data.pages) {
    if (!record(page)) return false
    const url = urlOf(page.url)
    if (!url || url.origin !== seed.origin || seen.has(url.href)) return false
    seen.add(url.href)
    if (!bounded(page.depth, 0, 9999) || (page.status !== null && !bounded(page.status, 100, 599)))
      return false
    if (
      typeof page.noindex !== 'boolean' ||
      (page.contentHash !== undefined &&
        (typeof page.contentHash !== 'string' || page.contentHash.length > 128)) ||
      (page.wordCount !== undefined && !bounded(page.wordCount, 0, Number.MAX_SAFE_INTEGER)) ||
      (page.linksTruncated !== undefined && typeof page.linksTruncated !== 'boolean')
    )
      return false
    if (
      !['title', 'description', 'canonical', 'redirect', 'contentType', 'error'].every(
        (k) => typeof page[k] === 'string',
      )
    )
      return false
    if ((page.canonical && !urlOf(page.canonical)) || (page.redirect && !urlOf(page.redirect)))
      return false
    if (!Array.isArray(page.h1) || page.h1.length > 50 || !page.h1.every((x) => typeof x === 'string'))
      return false
    if (
      !Array.isArray(page.links) ||
      page.links.length > 1000 ||
      !page.links.every((x) => urlOf(x)?.origin === seed.origin)
    )
      return false
  }
  return seen.has(seed.href)
}

async function loadCrawl(path: string, label: string) {
  const data = await jsonFile(path, 128 * 1024 * 1024, label)
  if (!isCrawl(data))
    throw new Error(label + ' invalide. Fournis une capture de crawl complète au format JSON.')
  return data
}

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

async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (!cmd || [cmd, ...args].some((arg) => arg === '--help' || arg === '-h')) return console.log(help)
  if (cmd === 'compare' || cmd === 'check') return compareFiles(cmd, args)
  if (cmd === 'providers') return console.log(JSON.stringify(await providers(), null, 2))
  if (cmd === 'insights') {
    if (args.length !== 1) throw new Error(help)
    const data = args[0] === '--demo' ? await demo() : await loadCrawl(args[0], 'Audit')
    return console.log(
      JSON.stringify(
        { seed: data.seed, created: data.created, truncated: data.truncated, ...insights(data) },
        null,
        2,
      ),
    )
  }
  if (cmd !== 'demo' && cmd !== 'crawl') throw new Error(help)
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { sitemap: { type: 'string' }, checkpoint: { type: 'string' } },
  })
  if (cmd === 'demo' && Object.keys(values).length) throw new Error(help)
  let data: Crawl
  if (cmd === 'demo') data = await demo()
  else {
    const seed = positionals.shift() ?? ''
    const limit = Number(positionals.shift() ?? 20)
    const sitemap = values.sitemap ? URL.parse(values.sitemap, seed)?.href : undefined
    if (values.sitemap !== undefined && !sitemap) throw new Error('URL du sitemap invalide.')
    if (values.checkpoint !== undefined && !values.checkpoint.trim())
      throw new Error('Chemin de reprise manquant.')
    const controller = new AbortController()
    const stop = () => controller.abort()
    process.once('SIGINT', stop)
    try {
      data = await crawl(seed, {
        limit,
        sitemap,
        checkpoint: values.checkpoint,
        signal: controller.signal,
      })
    } catch (e) {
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
  }
  if (!positionals.length) return console.log(JSON.stringify(data, null, 2))
  const question = positionals.join(' ')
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
