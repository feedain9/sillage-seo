import { wantsIdeas } from './link-questions.ts'
import { canonicalElsewhere } from './technical-server.ts'
import type { Crawl, Page } from './types.ts'

const uses = {
  'OAI-SearchBot': 'Recherche',
  'Claude-SearchBot': 'Recherche',
  PerplexityBot: 'Recherche',
  'ChatGPT-User': 'Visite demandée',
  'Claude-User': 'Visite demandée',
  'Perplexity-User': 'Visite demandée',
  GPTBot: 'Entraînement',
  ClaudeBot: 'Entraînement',
  'Google-Extended': 'Entraînement',
  '__usage_ai-training': 'Entraînement',
} as const
export type GeoBot = keyof typeof uses
export const geoBots = Object.keys(uses) as GeoBot[]
export const useOf = (bot: GeoBot) => uses[bot]
/** Préférence commune à plusieurs éditeurs. Les règles pour tous les robots ne la concernent pas. */
export const sharedPreference: GeoBot = '__usage_ai-training'
// Les seuls relevés avant la 0.5.0-beta.9. Les autres restent inconnus dans ces audits.
const firstBots: GeoBot[] = [
  'OAI-SearchBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'GPTBot',
  'ClaudeBot',
]
export const searchEngines = ['Googlebot', 'Bingbot'] as const
export type GeoDocument = {
  h2: number
  paragraphs: number
  passages: number
  sources: number
  jsonLd: number
  invalidJson: number
  limited: boolean
  types: string[]
  /** Propriétés exigées par Google et absentes, par exemple Product.name. Absent avant 0.5. */
  missing?: string[]
}
export type GeoPage = {
  bots: { [bot in GeoBot]?: { allowed: boolean; line: number | null } | null }
  document?: GeoDocument
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2097152
}
export function isGeo(value: unknown): value is GeoPage {
  if (!record(value) || !record(value.bots)) return false
  const { bots } = value
  if (!firstBots.every((agent) => Object.hasOwn(bots, agent))) return false
  for (const [agent, rule] of Object.entries(bots)) {
    if (!Object.hasOwn(uses, agent)) return false
    if (
      rule !== null &&
      (!record(rule) ||
        typeof rule.allowed !== 'boolean' ||
        (rule.line !== null && (!count(rule.line) || rule.line === 0)))
    )
      return false
  }
  const doc = value.document
  if (doc === undefined) return true
  return (
    record(doc) &&
    count(doc.h2) &&
    count(doc.paragraphs) &&
    count(doc.passages) &&
    doc.passages <= doc.paragraphs &&
    count(doc.sources) &&
    doc.sources <= 256 &&
    count(doc.jsonLd) &&
    count(doc.invalidJson) &&
    doc.invalidJson <= Math.min(16, doc.jsonLd) &&
    (doc.jsonLd <= 16 || doc.limited === true) &&
    typeof doc.limited === 'boolean' &&
    Array.isArray(doc.types) &&
    doc.types.length <= 12 &&
    doc.types.every((t) => typeof t === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(t)) &&
    (doc.missing === undefined ||
      (Array.isArray(doc.missing) &&
        doc.missing.length <= 24 &&
        doc.missing.every((m) => typeof m === 'string' && /^[a-zA-Z]+\.[a-zA-Z|]{1,64}$/.test(m))))
  )
}

export const indexLabels = {
  candidate: 'HTML 200 sans noindex',
  canonical: 'Canonique différente',
  noindex: 'Noindex',
  other: 'Hors HTML 200',
  unknown: 'Inconnu',
}

function indexSignal(
  page: Page,
  observed: boolean,
  elsewhere: ReturnType<typeof canonicalElsewhere>,
): keyof typeof indexLabels {
  if (!observed || page.error || !page.status) return 'unknown'
  if (page.status !== 200 || !/html/i.test(page.contentType)) return 'other'
  if (page.noindex) return 'noindex'
  if (elsewhere(page)) return 'canonical'
  return 'candidate'
}

export type GeoRow = {
  url: string
  status: number | null
  index: keyof typeof indexLabels
  bots: GeoPage['bots'] | null
  document: GeoDocument | null
}

export function geoAudit(data: Crawl) {
  const legacy = /^0\.[0-3](?:\.|$)/.test(data.rulesVersion ?? '')
  const elsewhere = canonicalElsewhere(data)
  const rows: GeoRow[] = data.pages.map((page) => {
    const geo = !legacy && isGeo(page.geo) ? page.geo : null
    const index = indexSignal(page, !!geo, elsewhere)
    const document = index === 'other' || index === 'unknown' ? null : (geo?.document ?? null)
    return { url: page.url, status: page.status, index, bots: geo?.bots ?? null, document }
  })
  const robots = geoBots.map((agent) => {
    let blocked = 0
    let allowed = 0
    for (const row of rows) {
      const rule = row.bots?.[agent]
      if (rule) rule.allowed ? allowed++ : blocked++
    }
    return { agent, purpose: useOf(agent), allowed, blocked, unknown: rows.length - allowed - blocked }
  })
  const docs = rows.flatMap((r) => (r.document ? [r.document] : []))
  const summary = {
    total: rows.length,
    observed: rows.filter((r) => r.bots).length,
    documents: docs.length,
    candidates: rows.filter((r) => r.index === 'candidate').length,
    searchBlocked: rows.filter(blockedForSearch).length,
    jsonLd: docs.filter((d) => d.jsonLd).length,
    invalidJson: docs.filter((d) => d.invalidJson).length,
    passages: docs.filter((d) => d.passages).length,
    sources: docs.filter((d) => d.sources).length,
    limited: docs.filter((d) => d.limited).length,
  }
  return { summary, robots, rows }
}

export function blockedForSearch(row: GeoRow) {
  return geoBots.some((agent) => useOf(agent) === 'Recherche' && row.bots?.[agent]?.allowed === false)
}

export function geoAdvice(row: GeoRow): string[] {
  const actions: string[] = []
  if (!row.bots) return ['Relancer le crawl avec les règles 0.4 pour collecter les signaux GEO.']
  if (blockedForSearch(row))
    actions.push(
      'Confirmer que la politique éditoriale prévoit ce refus de recherche avant de modifier robots.txt.',
    )
  if (row.index === 'noindex')
    actions.push('Vérifier si l’exclusion noindex est voulue avant de la retirer.')
  if (row.index === 'canonical')
    actions.push('Vérifier que la canonique désigne la version de référence.')
  const doc = row.document
  if (!doc) {
    actions.push('Contrôler la réponse HTTP et l’accès de Sillage avant de conclure sur le contenu.')
    return actions
  }
  if (doc.invalidJson)
    actions.push(
      'Corriger la syntaxe JSON des blocs concernés puis vérifier leur cohérence avec le contenu visible.',
    )
  if (doc.limited)
    actions.push('Examiner manuellement les blocs JSON-LD au-delà des limites de collecte.')
  if (doc.jsonLd && !doc.invalidJson && !doc.limited)
    actions.push('Comparer les données structurées au contenu visible de la page.')
  if (doc.paragraphs >= 3 && !doc.h2)
    actions.push('Vérifier si des intertitres clarifieraient les différentes idées.')
  if (!doc.passages)
    actions.push(
      'Si la page répond à une question, vérifier que la réponse se comprend dans son contexte.',
    )
  if (!doc.sources)
    actions.push(
      'Pour les affirmations vérifiables, rechercher la source primaire et la citer près du fait concerné.',
    )
  return actions
}

// The only GEO payload suitable for an external assistant. No user-controlled keys or text.
export function geoStats(data: Crawl): Record<string, number> {
  const { summary: s, robots } = geoAudit(data)
  if (!s.observed) return { 'URL sans collecte GEO': s.total }
  return {
    'URL avec collecte GEO': s.observed,
    'URL sans collecte GEO': s.total - s.observed,
    'Documents HTML analysés en GEO': s.documents,
    'HTML 200 sans noindex ni canonique différente': s.candidates,
    'URL refusées à un robot de recherche IA ou plus': s.searchBlocked,
    'Pages avec JSON-LD': s.jsonLd,
    'Pages avec erreur de syntaxe JSON': s.invalidJson,
    'Pages avec paragraphe de 20 à 120 mots': s.passages,
    'Pages avec référence externe potentielle': s.sources,
    // Un audit plus ancien ne connaît pas tous les robots. Un zéro dirait qu’ils entrent partout.
    ...Object.fromEntries(
      robots
        .filter((bot) => bot.allowed + bot.blocked > 0)
        .map((bot) => ['Refus robots.txt pour ' + bot.agent, bot.blocked]),
    ),
  }
}

export function geoAnswer(
  data: Crawl,
  question: string,
): { text: string; count: number; urls: string[] } | null {
  const q = question.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const compact = q.replace(/[ -]/g, '')
  if (wantsIdeas(q)) return null
  const agent = geoBots.find((a) => compact.includes(a.toLowerCase().replaceAll('-', '')))
  const json = /json[ -]?ld|donnees structurees/.test(q)
  const sources = /sources? externes?|references? externes?/.test(q)
  const passages = /passages?|paragraphes?/.test(q)
  if (!agent && !json && !sources && !passages && !/\bgeo\b|robots? (?:d.)?ia\b|recherche ia\b/.test(q))
    return null
  const { summary: s, rows } = geoAudit(data)
  const result = (matches: GeoRow[], message: string) => {
    const coverage = data.truncated ? ' Crawl partiel.' : ''
    return { text: message + coverage, count: matches.length, urls: matches.map((r) => r.url) }
  }
  if (!s.observed)
    return result(
      [],
      'Les signaux GEO sont inconnus pour cette capture. Relance le crawl avec les règles 0.4.',
    )
  if (agent) {
    const allow =
      /sans (?:blocage|refus)|non bloqu/.test(q) ||
      (/autoris|permis|accept|accessibles?/.test(q) && !/non autoris|bloqu|refus|inaccessible/.test(q))
    const filtered = rows.filter((r) => r.bots?.[agent]?.allowed === allow)
    const unknown = rows.filter((r) => !r.bots?.[agent]).length
    return result(
      filtered,
      `${agent} · ${useOf(agent)}. robots.txt ${allow ? 'autorise' : 'refuse'} ${filtered.length} URL. ${unknown} URL sans décision connue. L’accès réel reste à vérifier.`,
    )
  }
  if (json || sources || passages) {
    if (!s.documents)
      return result([], 'Aucun document HTML 200 analysé. Ces signaux restent inconnus.')
    const errors = json && /erreur|invalide|incorrect|mal forme|casse/.test(q)
    const key = json ? (errors ? 'invalidJson' : 'jsonLd') : sources ? 'sources' : 'passages'
    const missing = /sans |aucun|manqu|absence/.test(q)
    const filtered = rows.filter(
      (r) =>
        r.document &&
        (!errors || !missing || (r.document.jsonLd > 0 && !r.document.limited)) &&
        Boolean(r.document[key]) !== missing,
    )
    const label = {
      jsonLd: 'bloc JSON-LD',
      invalidJson: 'erreur de syntaxe JSON observée',
      sources: 'référence externe potentielle',
      passages: 'paragraphe de 20 à 120 mots',
    }[key]
    return result(
      filtered,
      `${filtered.length} URL ${missing ? 'sans' : 'avec'} ${label} sur ${s.documents} documents HTML examinés.`,
    )
  }
  if (/bloqu|interdi|refus|robots? /.test(q)) {
    if (
      /autoris|permis|accept|accessibles?/.test(q) &&
      !/non autoris|bloqu|refus|inaccessible/.test(q)
    ) {
      const filtered = rows.filter((row) =>
        geoBots.filter((a) => useOf(a) === 'Recherche').every((a) => row.bots?.[a]?.allowed),
      )
      return result(
        filtered,
        `${filtered.length} URL autorisées aux trois robots de recherche IA selon robots.txt. L’accès réel reste à vérifier.`,
      )
    }
    const filtered = rows.filter(blockedForSearch)
    return result(
      filtered,
      `${filtered.length} URL refusées à au moins un robot de recherche IA dans robots.txt. Vérifie que cette décision est voulue.`,
    )
  }
  return result(
    rows.filter((r) => r.document),
    `Sur ${s.observed} URL avec collecte GEO, ${s.searchBlocked} refusent au moins un robot de recherche IA. Sur ${s.documents} documents HTML, ${s.jsonLd} contiennent du JSON-LD et ${s.sources} une référence externe potentielle. Ces indices ne prédisent aucune citation.`,
  )
}
