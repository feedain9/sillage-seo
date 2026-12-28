import type { Crawl, Page } from './types.ts'

/** Ce que les mesures Google lisent d’un audit. google.rs n’en garde rien d’autre en mémoire. */
export type GoogleAudit = Pick<Crawl, 'seed' | 'server'> & {
  pages: Pick<Page, 'url' | 'status' | 'error' | 'contentType'>[]
}
export type GoogleDevice = 'mobile' | 'desktop'
export type GooglePeriod = { start: string; end: string }
export type GoogleRequest = GooglePeriod & {
  gsc: string
  ga4: string
  pages: number[]
  device: GoogleDevice | 'both'
}
export type GoogleCommand =
  | { action: 'status' | 'clear' | 'auth' | 'key' | 'cancel' }
  | { action: 'run'; request: GoogleRequest }
  | { action: 'export'; format: 'json' | 'csv' }

export type GoogleLab = {
  score: number
  lcpMs: number | null
  cls: number | null
  tbtMs: number | null
  at: string
  redirected: boolean
}
export type GoogleRow = {
  page: number
  url: string
  status: number | null
  clicks?: number
  impressions?: number
  position?: number
  sessions?: number
  mobile?: GoogleLab
  desktop?: GoogleLab
}
export type GoogleSource = GooglePeriod & {
  property: string
  received: number
  matched: number
  limited: boolean
}
export type GoogleReport = {
  demo: boolean
  rows: GoogleRow[]
  gsc?: GoogleSource
  ga4?: GoogleSource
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
}
