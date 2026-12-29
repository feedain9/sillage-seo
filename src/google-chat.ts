// Réponses du chat tirées des mesures Google, sans nouvelle demande.
import { googleViews } from './google.ts'
import { googleHelp, googleNeeds, googleTable, isLimited } from './google-insights.ts'
import type { GoogleAudit, GoogleReport, GoogleRow, GoogleSource, GoogleView } from './google-types.ts'
import { wantsFewLinks, wantsIdeas } from './link-questions.ts'

const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format
const value = (n: number | string) => (typeof n === 'number' ? number(n) : n)
const range = ({ start, end }: GoogleSource) => `du ${start} au ${end}`

/** Résumé pour un assistant externe : des comptes, jamais une adresse ni une requête. */
export function describeGoogle(data: GoogleAudit, report: GoogleReport) {
  const { gsc, ga4, rows, demo, errors } = report
  const messages = [demo ? 'Données fictives.' : 'Mesures Google de cet audit.']
  if (gsc) messages.push(`Search Console ${range(gsc)}, ${gsc.matched} URL rapprochées.`)
  if (ga4) messages.push(`GA4 ${range(ga4)}, ${ga4.matched} URL rapprochées.`)
  let partial = errors.length > 0
  for (const view of Object.keys(googleViews) as GoogleView[]) {
    const table = googleTable(data, report, view)
    if (!table) continue
    messages.push(`${googleViews[view]} · ${value(table.value)} ${table.note}.`)
    partial ||= isLimited(table)
  }
  for (const [device, name] of [
    ['mobile', 'mobile'],
    ['desktop', 'bureau'],
  ] as const) {
    const scores = rows.flatMap((row) => row[device]?.score ?? [])
    if (scores.length) messages.push(`Score PageSpeed ${name} minimum ${Math.min(...scores)}/100.`)
  }
  if (partial) messages.push('Résultats partiels.')
  return messages.join(' ')
}

const traffic = 'clics?|trafic|visites?|visiteurs?|sessions?'
const down = 'perd(?:u|us|ue|ues|ent|re)?|pertes?|baiss\\w*|recul\\w*|chut\\w*'
const shown = /(?:connues?|montrees?|vues?) (?:de|par) google/
// L’accès des robots, lui, se lit dans l’audit GEO.
const access = /\brobots?\b|\b\w+[ -]?(?:user|bot)\b|bloqu|refus|interdi|autoris/
const intents: [GoogleView, RegExp][] = [
  ['ai', /ai overviews?|\bmode ia\b|(?:reponses?|assistants?) (?:des |de l.|d.)?ia\b/],
  ['ai', new RegExp(`(?:${traffic}).*\\b(?:chatgpt|gemini|copilot|perplexity|claude|ia)\\b`)],
  ['rivals', /cannibal|concurrence|memes? requetes?/],
  [
    'almost',
    /(?:presque|encore|proches?) (?:en |de )?(?:la )?premiere|(?:deuxieme|seconde) page|page 2\b/,
  ],
  ['ctr', /taux de clics?|\bctr\b|(?:peu|mal) cliquee?s?/],
  ['lost', new RegExp(`\\b(?:${down})\\b.*(?:${traffic}|position|google)`)],
  ['lost', new RegExp(`(?:${traffic}|position).*\\b(?:${down})\\b`)],
  ['gaps', /hors (?:du )?crawl|sans impressions?/],
  ['gaps', shown],
  ['health', /(?:pas|non|vraiment|deja) indexee?s?|indexee?s? (?:par|dans|sur|chez) google/],
]

function viewAnswer(data: GoogleAudit, report: GoogleReport, view: GoogleView) {
  const table = googleTable(data, report, view)
  if (!table) return { text: googleNeeds(view, report), urls: [] }
  // Une page sans impression n’est pas un écart à corriger en premier.
  const lines = table.lines.filter(({ row }) => view !== 'gaps' || row.impressions)
  const urls = (inside: boolean) => [
    ...new Set(lines.filter(({ row }) => row.page >= 0 === inside).map(({ row }) => row.url)),
  ]
  const outside = urls(false).length
  const asked = table.columns.findIndex(({ label }) => label === 'Requête')
  const queries = asked < 0 ? [] : [...new Set(lines.map(({ cells }) => `« ${cells[asked]} »`))]
  const parts = [`${value(table.value)} ${table.note}.`]
  if (queries.length) parts.push(`D’abord ${queries.slice(0, 3).join(', ')}.`)
  parts.push(googleHelp[view])
  if (isLimited(table)) parts.push('Google n’a pas tout renvoyé, des lignes peuvent manquer.')
  if (outside)
    parts.push(
      `Hors du crawl, ${outside} page${outside > 1 ? 's' : ''} à voir dans Outils, puis Google.`,
    )
  return { text: parts.join(' '), urls: urls(true) }
}

export function googleLocalAnswer(
  data: GoogleAudit,
  report: GoogleReport | undefined,
  question: string,
) {
  const q = question.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  // « Les plus vues par Google » est un classement. « Vues par Google » seul cherche ce que le crawl ignore.
  const viewed = /google|search console/.test(q)
    ? q.match(
        /\b(pas (?:(?:si|aussi|vraiment|toujours|encore|parmi|les) ){0,2})?(plus|moins|mieux|tres|bien|peu|souvent|beaucoup|assez) (?:vues?|montrees?|affichees?)\b/,
      )
    : null
  /** « Peu vues » ou « pas très vues ». Le reste de la question peut dire « moins » d’autre chose. */
  const rarely = !!viewed && /moins|peu/.test(viewed[2]) !== !!viewed[1]
  const view = intents.find(
    ([view, pattern]) =>
      pattern.test(q) && !(view === 'ai' && access.test(q)) && !(pattern === shown && viewed),
  )?.[0]
  // Une vue vise des pages précises. Un simple classement laisse la place à l’écran des liens à ajouter.
  if (wantsIdeas(q) || (wantsFewLinks(q) && (!view || view === 'gaps'))) return undefined
  const opportunity = /opportunit/.test(q)
  const traffic = /fort trafic|trafic eleve|plus de trafic|plus visite/.test(q)
  const speed = /page\s?speed|lighthouse|score mobile|score bureau|score desktop|\bpsi\b/.test(q)
  const ga = /\bga4\b|analytics|sessions/.test(q) || (traffic && !!report?.ga4?.matched)
  const search =
    traffic ||
    !!viewed ||
    /search console|\bgsc\b|impressions?|position moyenne/.test(q) ||
    (/\bclics?\b/.test(q) && !/profondeur|\d+ clics?/.test(q))
  if (!view && !opportunity && !speed && !ga && !search) return undefined
  const label = view
    ? googleViews[view]
    : opportunity
      ? 'Opportunités SEO'
      : speed
        ? 'PageSpeed Insights'
        : ga
          ? 'Sessions GA4'
          : 'Search Console'
  const textPrefix = report?.demo ? 'Données fictives. ' : ''
  const empty = (hint: string) => ({ text: textPrefix + hint, urls: [] as string[], label })
  if (!report) return empty('Ouvre les mesures Google de cet audit pour consulter ces résultats.')
  if (view) {
    const { text, urls } = viewAnswer(data, report, view)
    return { text: textPrefix + text, urls, label }
  }
  const device = /bureau|desktop/.test(q) ? 'desktop' : 'mobile'
  const field = ga
    ? 'sessions'
    : viewed || q.includes('impression')
      ? 'impressions'
      : q.includes('position')
        ? 'position'
        : 'clicks'
  const measure = (row: GoogleRow) =>
    opportunity ? row.impressions : speed ? row[device]?.score : row[field]
  const rows = report.rows.filter((row) => measure(row) !== undefined)
  if (!rows.length)
    return empty('Aucune mesure correspondante. Vérifie la source et la période dans Google.')
  if (opportunity) {
    const candidates = rows
      .filter(
        (row) =>
          row.impressions! > 0 && row.position !== undefined && row.position >= 4 && row.position <= 15,
      )
      .sort((a, b) => b.impressions! - a.impressions!)
      .slice(0, 10)
    if (!candidates.length)
      return empty(
        'Aucune page avec impressions et position moyenne entre 4 et 15 dans les données disponibles.',
      )
    const first = candidates[0]
    return {
      text:
        textPrefix +
        'Pages en position moyenne de 4 à 15, classées par impressions décroissantes. La première totalise ' +
        first.impressions +
        ' impressions et ' +
        first.clicks +
        ' clics. Vérifie les requêtes et le titre avant de modifier la page.' +
        (report.gsc ? ' Période ' + range(report.gsc) + '.' : ''),
      urls: candidates.map((row) => row.url),
      label,
    }
  }
  const low =
    (speed && !/meilleur|plus rapide|plus haut|plus eleve/.test(q)) ||
    field === 'position' ||
    (viewed && field === 'impressions' ? rarely : /moins|faible/.test(q))
  const top = rows.sort((a, b) => (low ? 1 : -1) * (measure(a)! - measure(b)!)).slice(0, 10)
  const unit = speed
    ? '/100 ' + (device === 'mobile' ? 'sur mobile' : 'sur ordinateur')
    : ga
      ? ' sessions'
      : field === 'impressions'
        ? ' impressions'
        : field === 'position'
          ? ' de position moyenne'
          : ' clics'
  const period = speed ? undefined : ga ? report.ga4 : report.gsc
  return {
    text:
      textPrefix +
      (period ? 'Du ' + period.start + ' au ' + period.end + ' · ' : '') +
      'Les ' +
      top.length +
      ' premiers résultats par ordre ' +
      (low ? 'croissant' : 'décroissant') +
      '. Première page · ' +
      number(measure(top[0])!) +
      unit +
      '.',
    urls: top.map((row) => row.url),
    label,
  }
}

/** Ce que le chat sait des mesures de l’audit. Le résumé seul part chez un assistant externe. */
export const googleForChat = (
  data: GoogleAudit,
  report: GoogleReport | undefined,
  question: string,
) => ({
  report,
  answer: () => googleLocalAnswer(data, report, question),
  summary: () =>
    report && (report.gsc || report.ga4 || googleTable(data, report, 'health'))
      ? describeGoogle(data, report)
      : undefined,
})
