import type { Crawl, Page } from './types.ts'

type Read =
  'url' | 'status' | 'error' | 'contentType' | 'title' | 'h1' | 'noindex' | 'canonical' | 'redirect'
/** Ce que les mesures Google lisent d’un audit. google.rs n’en garde rien d’autre en mémoire. */
export type GoogleAudit = Pick<Crawl, 'seed' | 'server' | 'truncated' | 'scope'> & {
  pages: Pick<Page, Read>[]
}

export type GoogleDevice = 'mobile' | 'desktop'
export type GooglePeriod = { start: string; end: string }
export type GoogleRequest = GooglePeriod & {
  /** Propriété Search Console, pour ses statistiques comme pour l’indexation. Vide sinon. */
  gsc: string
  /** Demander les statistiques de cette propriété. */
  stats: boolean
  /** Pages dont demander l’indexation. Leur numéro est celui de leur ligne. */
  inspect: number[]
  ga4: string
  /** Pages à mesurer avec PageSpeed. */
  speed: number[]
  device: GoogleDevice | 'both'
}
/** Tableaux tirés des mesures. Voir google-insights.ts. */
export type GoogleView = 'pages' | 'ai' | 'almost' | 'ctr' | 'rivals' | 'lost' | 'gaps' | 'health'
export type GoogleCommand =
  | { action: 'status' | 'clear' | 'auth' | 'key' | 'cancel' }
  | { action: 'run'; request: GoogleRequest }
  | { action: 'export'; format: 'json' }
  | { action: 'export'; format: 'csv'; view: GoogleView }

/** Vrais visiteurs de Chrome sur 28 jours, au 75e centile. */
export type GoogleField = {
  category: 'FAST' | 'AVERAGE' | 'SLOW'
  lcpMs: number | null
  inpMs: number | null
  cls: number | null
  /** Trop peu de visites sur cette page. La mesure porte sur tout le site. */
  origin: boolean
}
export type GoogleLab = {
  score: number
  lcpMs: number | null
  cls: number | null
  tbtMs: number | null
  at: string
  redirected: boolean
  field?: GoogleField
}
/** Codes de l’API d’inspection. Un code inconnu reste absent. */
export type GoogleIndex = {
  verdict: 'PASS' | 'PARTIAL' | 'FAIL' | 'NEUTRAL' | 'VERDICT_UNSPECIFIED'
  /** Phrase de Google, dans la langue de Sillage. */
  coverage: string
  robots?: string
  indexing?: string
  fetch?: string
  crawledAt?: string
  /** Page que Google a retenue comme principale. */
  canonical?: string
  at: string
}
export type GoogleStats = { clicks: number; impressions: number; position: number }
export type GoogleRow = Partial<GoogleStats> & {
  /** Rang dans l’audit. Négatif pour une page que le crawl n’a pas trouvée. */
  page: number
  url: string
  status: number | null
  /** Période d’avant, de même durée. */
  before?: GoogleStats
  /** AI Overviews et Mode IA. Google n’en donne pas la position. */
  ai?: { clicks: number; impressions: number }
  sessions?: number
  assistants?: GoogleVisits[]
  index?: GoogleIndex
  mobile?: GoogleLab
  desktop?: GoogleLab
}
export type GoogleQuery = GoogleStats & { page: number; query: string }
/** Sessions venues d’un assistant, comme ChatGPT. */
export type GoogleVisits = { source: string; sessions: number }

type Part = GooglePeriod & { limited: boolean }
export type GoogleSource = Part & { property: string; received: number; matched: number }
export type GoogleReport = {
  demo: boolean
  rows: GoogleRow[]
  /** Pages que Google connaît et que le crawl n’a pas trouvées. */
  outside: GoogleRow[]
  queries: GoogleQuery[]
  /** Sans before, ai ou queries, cette partie est inconnue. */
  gsc?: GoogleSource & { before?: Part; ai?: Part; queries?: { limited: boolean } }
  ga4?: GoogleSource & { assistants?: { visits: GoogleVisits[]; limited: boolean } }
  errors: string[]
}
export type GoogleState = {
  credential: 'none' | 'service' | 'token'
  apiKey: boolean
  report: GoogleReport
  message?: string
}
export type GoogleBridge = {
  google(id: number, command: GoogleCommand): Promise<GoogleState>
  /** Mesures déjà chargées pour cet audit. Les lire n’oublie pas celles d’un autre. */
  googleReport(id: number): Promise<GoogleReport | null | undefined>
}
