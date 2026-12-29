// Mesures inventées pour un domaine .test. Elles suivent le rang des pages, donc ne changent jamais.
import {
  eligiblePage,
  emptyGoogleReport,
  GoogleError,
  googlePeriod,
  isDemo,
  searchPeriods,
} from './google.ts'
import type {
  GoogleAudit,
  GoogleField,
  GoogleIndex,
  GoogleLab,
  GooglePeriod,
  GoogleQuery,
  GoogleReport,
  GoogleRow,
  GoogleStats,
} from './google-types.ts'

const sum = <T>(items: T[], read: (item: T) => number) =>
  items.reduce((total, item) => total + read(item), 0)
/** Part des clics à une position. */
const rate = (position: number) => 0.28 / position

/** Ce que cherchent les visiteurs d’une page, d’après son chemin. */
function subject(address: string) {
  const { hostname, pathname } = new URL(address)
  const last = pathname.split('/').filter(Boolean).pop() ?? hostname.split('.').slice(-2)[0]
  return last.replace(/\.\w+$/, '').replaceAll('-', ' ')
}

/** Mesures chargées pour cet audit. Un site fictif a toujours les siennes. */
export const knownMeasures = (data: GoogleAudit, report?: GoogleReport | null) =>
  report ?? (isDemo(data) ? demoGoogleReport(data) : undefined)

export function demoGoogleReport(data: GoogleAudit, asked: GooglePeriod = googlePeriod()) {
  if (!isDemo(data)) throw new GoogleError('Exemple disponible uniquement pour les domaines .test.')
  const report = emptyGoogleReport(data)
  const { now: period, before, ai } = searchPeriods(asked)
  const weeks = (1 + (Date.parse(period.end) - Date.parse(period.start)) / 86400000) / 7
  const at = period.end + 'T12:00:00.000Z'
  const home = new URL(data.seed).origin
  const pages = report.rows.filter(({ page }) => {
    const seen = data.pages[page]
    return eligiblePage(seen, data.seed) && !seen.noindex
  })

  const ask = (row: GoogleRow, query: string, position: number, shown: number, appeal = 1) => {
    const impressions = Math.round(shown * weeks)
    const clicks = Math.round(impressions * rate(position) * appeal)
    report.queries.push({ page: row.page, query, position, impressions, clicks })
  }
  pages.forEach((row, i) => {
    if (i % 9 === 8) return
    const name = subject(row.url)
    const place = 1.1 + ((i * 37) % 83) / 10
    const shown = 60 + ((i * 197) % 260)
    // Une page bien placée dont le titre n’attire personne.
    const appeal = i % 7 === 3 ? 0.25 : 1 + (((i * 13) % 5) - 2) / 20
    ask(row, name, place, shown, appeal)
    ask(row, name + ' prix', place + 3.4, shown * 0.6, appeal)
    ask(row, name + ' sur mesure', place + 8.2, shown * 0.45)
    // Deux pages pour la même requête.
    const next = pages[i + 1]
    if (next && i % 4 === 2) ask(next, name + ' prix', place + 4.9, shown * 0.4)
  })
  const total = ({ page }: GoogleRow): GoogleStats => {
    const queries = report.queries.filter((query) => query.page === page)
    const impressions = sum(queries, (query) => query.impressions)
    const places = sum(queries, (query) => query.impressions * query.position)
    // Google tait les requêtes rares, mais les compte dans le total de la page.
    return {
      clicks: Math.round(sum(queries, (query) => query.clicks) * 1.12),
      impressions: Math.round(impressions * 1.2),
      position: impressions && Math.round((10 * places) / impressions) / 10,
    }
  }
  pages.forEach((row, i) => {
    const stats = total(row)
    const { clicks, impressions, position } = stats
    // Une page peut n’avoir aucune impression.
    if (impressions) Object.assign(row, stats)
    if (before && impressions)
      row.before =
        i % 5 === 1
          ? {
              clicks: Math.round(clicks * 1.5 + 2 * weeks),
              impressions: Math.round(impressions * 1.5),
              position: i % 2 ? position : Math.max(1, position - 2.1),
            }
          : { ...stats, clicks: Math.round(clicks * (0.7 + ((i * 7) % 4) / 10)) }
    if (ai && impressions && i % 3 !== 1) {
      const answers = Math.round(impressions * (0.07 + (i % 4) * 0.05))
      row.ai = { impressions: answers, clicks: Math.round(answers * 0.03) }
    }
    row.sessions = clicks + Math.round(weeks * (14 + ((i * 11) % 40)))
    if (i % 4 === 0)
      row.assistants = [
        { source: 'ChatGPT', sessions: 3 + Math.round(weeks * (1 + (i % 5))) },
        { source: i % 8 ? 'Perplexity' : 'Gemini', sessions: 1 + Math.round(weeks / 2) },
      ]
    const lab = (offset: number, field?: GoogleField): GoogleLab => ({
      score: Math.min(100, 47 + ((i * 19) % 45) + offset),
      lcpMs: Math.max(850, 3950 - ((i * 253) % 2400) - offset * 53),
      tbtMs: Math.max(20, 390 - ((i * 17) % 260) - offset * 6),
      cls: ((i * 23) % 18) / 100,
      at,
      redirected: false,
      field,
    })
    const slow = i % 3 === 0
    row.mobile = lab(0, {
      category: slow ? 'SLOW' : 'AVERAGE',
      lcpMs: slow ? 4300 : 2900,
      inpMs: slow ? 260 : 170,
      cls: 0.06,
      origin: i > 3,
    })
    row.desktop = lab(15)
  })
  // Des pages que Google montre encore, alors que le crawl y relève un problème.
  const inspect = (row: GoogleRow, coverage: string, verdict: GoogleIndex['verdict'] = 'NEUTRAL') => {
    row.index = {
      ...{ verdict, coverage, robots: 'ALLOWED', fetch: 'SUCCESSFUL' },
      indexing: data.pages[row.page].noindex ? 'BLOCKED_BY_META_TAG' : 'INDEXING_ALLOWED',
      crawledAt: period.start + 'T06:00:00Z',
      canonical: verdict === 'PASS' ? row.url : undefined,
      at,
    }
  }
  report.rows.forEach((row) => {
    const { noindex } = data.pages[row.page]
    if (noindex) inspect(row, 'Exclue par la balise « noindex »')
    else if (row.clicks !== undefined && row.page % 4 === 0)
      inspect(row, 'URL envoyée et indexée', 'PASS')
    else if (row.clicks !== undefined && row.page % 7 === 3)
      inspect(row, 'Explorée, actuellement non indexée')
    if ((row.status ?? 0) < 400 && !(row.status === 301 && row.page % 2)) return
    const impressions = Math.round((9 + ((row.page * 7) % 30)) * weeks)
    Object.assign(row, { impressions, clicks: Math.round(impressions * 0.04), position: 8.6 })
    if (before)
      row.before = {
        impressions: impressions * 3,
        clicks: 12 + Math.round(impressions / 4),
        position: 4.2,
      }
  })
  // Et d’autres que le crawl n’a pas trouvées.
  const add = (url: string, stats: Partial<GoogleRow>) =>
    report.outside.push({ page: -1 - report.outside.length, url, status: null, ...stats })
  const shown = Math.round(70 * weeks)
  add(home + '/guide-des-essences', {
    ...{ impressions: shown, clicks: Math.round(shown * 0.05), position: 6.4 },
    before: before && { impressions: shown, clicks: Math.round(shown * 0.045), position: 6.8 },
  })
  if (pages[1])
    add(pages[1].url + '?tri=prix', { impressions: Math.round(shown / 4), clicks: 1, position: 18.3 })
  if (before)
    add(home + '/catalogue-hiver', {
      before: { impressions: shown * 2, clicks: Math.round(shown * 0.12), position: 5.1 },
    })

  const matched = report.rows.filter((row) => row.clicks !== undefined).length
  const source = { ...period, received: matched + 2, matched, limited: false }
  report.gsc = {
    ...source,
    property: home + '/',
    before: before && { ...before, limited: false },
    ai: ai && { ...ai, limited: false },
    queries: { limited: false },
  }
  const visits = pages.flatMap((row) => row.assistants ?? [])
  const names = [...new Set(visits.map((visit) => visit.source))]
  report.ga4 = {
    ...source,
    received: pages.length,
    matched: pages.length,
    property: 'Exemple',
    assistants: {
      visits: names.map((name) => ({
        source: name,
        sessions: sum(
          visits.filter((visit) => visit.source === name),
          (visit) => visit.sessions,
        ),
      })),
      limited: false,
    },
  }
  return report
}
