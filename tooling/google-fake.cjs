// Google simulé, chargé avec -r avant une fenêtre d’essai. Aucune de ces demandes ne quitte le Mac.
// Il connaît seulement le site fictif de .claude/skills/verify et note ses demandes dans google.log.
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

const host = 'www.atelier.example'
const site = 'https://' + host
const properties = [site + '/', 'sc-domain:atelier.example', '123456789']

// Clics, impressions et position. /inconnue et /oubliee n’ont aucun lien, le crawl ne les trouve pas.
const now = {
  '/': [40, 900, 3.4],
  '/guide': [30, 800, 4.4],
  '/catalogue': [20, 700, 5.4],
  '/p1': [10, 600, 6.4],
  '/inconnue': [0, 500, 7.4],
}
const before = {
  '/': [38, 880, 3.5],
  '/guide': [90, 1500, 2.1],
  '/catalogue': [21, 720, 5.3],
  '/supprimee': [25, 300, 4.8],
  '/oubliee': [12, 140, 8.2],
}
const answers = { '/guide': [4, 120], '/': [1, 45] }
const queries = [
  ['/', 'atelier', 30, 300, 1.2],
  ['/guide', 'guide du bois', 5, 240, 12.4],
  ['/catalogue', 'guide du bois', 2, 160, 14.1],
  ['/p1', 'table en chêne', 1, 50, 11.5],
]
const visits = [
  [host + '/guide', 'chatgpt.com', 12],
  [host + '/guide', 'perplexity.ai', 3],
  [host + '/', 'chatgpt.com', 5],
]
const totals = [
  ['chatgpt.com', 14],
  ['perplexity.ai', 3],
]
const inspections = {
  '/guide': ['NEUTRAL', 'Explorée, actuellement non indexée'],
  '/brouillon': ['NEUTRAL', 'Exclue par la balise « noindex »', 'BLOCKED_BY_META_TAG'],
  '/oubliee': ['NEUTRAL', 'Google ne reconnaît pas cette URL'],
}

const refuse = (code) => Response.json({ error: { code, message: 'Refus simulé' } }, { status: code })
const reply = (value) => () => Response.json(value)
const byPage = (pages) =>
  Object.entries(pages).map(([path, [clicks, impressions, position]]) => ({
    keys: [site + path],
    ...{ clicks, impressions, position },
  }))
const byVisit = (rows) =>
  rows.map((row) => ({
    dimensionValues: row.slice(0, -1).map((value) => ({ value })),
    metricValues: [{ value: String(row.at(-1)) }],
  }))

let first
const services = {
  'oauth2.googleapis.com': (url, body) => ({
    label: 'OAuth',
    answer: () =>
      new URLSearchParams(body).get('assertion')?.split('.').length === 3
        ? Response.json({ access_token: 'jeton-fictif-du-compte', token_type: 'Bearer' })
        : refuse(400),
  }),
  'www.googleapis.com': (url, body) => {
    const property = decodeURIComponent(url.pathname.split('/')[4])
    const { dimensions, scope, startDate, endDate } = JSON.parse(body)
    const search = (name, rows) => ({
      label: ['Search Console', property, name].join(' · '),
      property,
      answer: reply({ rows }),
    })
    if (scope) return search('réponses des IA', byPage(answers))
    if (dimensions.length > 1)
      return search(
        'requêtes',
        queries.map(([path, query, clicks, impressions, position]) => ({
          keys: [site + path, query],
          ...{ clicks, impressions, position },
        })),
      )
    // La période d’avant finit la veille de celle demandée juste avant elle.
    if (Date.parse(endDate) + 86400000 === first) return search('période d’avant', byPage(before))
    first = Date.parse(startDate)
    return search('pages', byPage(now))
  },
  'searchconsole.googleapis.com': (url, body) => {
    const { inspectionUrl, siteUrl: property } = JSON.parse(body)
    const { pathname } = new URL(inspectionUrl)
    const [verdict, coverageState, indexingState = 'INDEXING_ALLOWED'] = inspections[pathname] ?? [
      'PASS',
      'URL envoyée et indexée',
    ]
    const indexStatusResult = {
      ...{ verdict, coverageState, indexingState },
      ...{ robotsTxtState: 'ALLOWED', pageFetchState: 'SUCCESSFUL' },
      lastCrawlTime: '2026-11-30T06:00:00Z',
      googleCanonical: verdict === 'PASS' ? inspectionUrl : undefined,
    }
    return {
      label: 'Indexation · ' + inspectionUrl,
      property,
      answer: reply({ inspectionResult: { indexStatusResult } }),
    }
  },
  'analyticsdata.googleapis.com': (url, body) => {
    const property = /properties\/(\d+):runReport$/.exec(url.pathname)?.[1]
    const { dimensions, dimensionFilter } = JSON.parse(body)
    const pages = Object.keys(now).map((path, i) => [host + path, 75 - 10 * i])
    const [name, rows] = !dimensionFilter
      ? ['pages', pages]
      : dimensions.length > 1
        ? ['assistants par page', visits]
        : ['assistants', totals]
    return {
      label: ['GA4', property, name].join(' · '),
      property,
      answer: reply({ rows: byVisit(rows) }),
    }
  },
  'pagespeedonline.googleapis.com': (url) => {
    const page = url.searchParams.get('url')
    const device = url.searchParams.get('strategy')
    const metric = (numericValue) => ({ numericValue })
    const lighthouseResult = {
      finalUrl: page,
      fetchTime: '2026-12-01T09:00:00.000Z',
      categories: { performance: { score: device === 'mobile' ? 0.62 : 0.91 } },
      audits: {
        'largest-contentful-paint': metric(2400),
        'cumulative-layout-shift': metric(0.02),
        'total-blocking-time': metric(130),
      },
    }
    // Trop peu de visites sur une page, et Google rend la mesure de tout le site.
    const loadingExperience = {
      overall_category: device === 'mobile' ? 'AVERAGE' : 'FAST',
      origin_fallback: page !== site + '/',
      metrics: {
        LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2700 },
        INTERACTION_TO_NEXT_PAINT: { percentile: 180 },
        CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5 },
      },
    }
    return {
      label: `PageSpeed · ${device} · ${page}`,
      answer: reply({ lighthouseResult, loadingExperience }),
      slow: true,
    }
  },
}

const real = globalThis.fetch
globalThis.fetch = async (target, init = {}) => {
  const url = new URL(target)
  // Le reste vise ce Mac, comme Ollama.
  if (!url.hostname.endsWith('.googleapis.com')) return real(target, init)
  const { label, property, answer, slow } = services[url.hostname](url, init.body)
  appendFileSync(join(process.env.TMPDIR, 'google.log'), label + '\n')
  // Le vrai PageSpeed répond en dizaines de secondes. Un arrêt coupe l’attente.
  await sleep(slow ? 1000 : 100, undefined, { signal: init.signal })
  const headers = new Headers(init.headers)
  if (property) {
    const token = headers.get('authorization') ?? ''
    if (!token.startsWith('Bearer jeton-fictif') || token.endsWith('expire')) return refuse(401)
    if (!properties.includes(property)) return refuse(403)
  }
  return headers.get('x-goog-api-key')?.includes('QUOTA') ? refuse(429) : answer()
}
