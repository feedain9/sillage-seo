import type { ProviderErrorKind } from '../src/provider-errors.ts'
import type { ScopeOptions } from '../src/scope.ts'
import type { Mode } from '../src/session.ts'
import type { GoogleBridge } from '../src/google-types.ts'
import type { ReportOptions } from '../src/report.ts'
import type { ScheduleAction, Visit } from '../src/schedule.ts'
import type { Crawl } from '../src/types.ts'
import type { Entry, Reading } from '../src/history.ts'
import type { Evolution } from '../src/evolution.ts'
import type { Measure } from '../src/measure.ts'
import type { ChatReply } from '../src/comparison-chat.ts'
import type { providers, Provider, modelCatalog } from '../src/providers.ts'
import type { Check, Rule, Comparison } from '../src/contracts.ts'
import type { Triage } from '../src/triage.ts'

export type ChatFailure = { kind: ProviderErrorKind; message: string }
export type ScanConfig = {
  javascript: boolean
  sitemap?: string
  resources?: boolean
  /** Contrôler aussi les liens vers d’autres sites. */
  external?: boolean
  mobile?: boolean
  /** Chemins à lire, à laisser de côté et paramètres à ignorer. */
  scope?: ScopeOptions
  /** Adresse saisie du serveur local ou de la préproduction à explorer à la place du site. */
  server?: string
  /** identifiant:mot de passe d’un site protégé. Il reste en mémoire. */
  login?: string
}
export type { Mode } from '../src/session.ts'
export type Snapshot = {
  id: number
  data: Crawl
  report?: ReturnType<typeof import('../src/insights.ts').insights>
}
export type Pair = { a: number; b: number }
export type Bridge = GoogleBridge & {
  native?: true
  /** Copier l’historique, les planifications et le tri de Sillage classique. */
  importHistory?(): Promise<{ audits: number; plans: number; sites: number } | null>
  saveReportFile(
    id: number,
    options: ReportOptions,
    format: 'html' | 'pdf',
    triage?: Triage,
  ): Promise<boolean>
  /** Tri enregistré pour ce site, à vérifier avec parseTriage. Avec next, il est remplacé. */
  triage(seed: string, next?: Triage): Promise<unknown>
  schedule(input?: ScheduleAction): Promise<Visit[]>
  onSchedule(cb: () => void): () => void
  mcpPaths(): Promise<{ server: string; history: string; node?: string }>
  ollamaModels(): Promise<string[]>
  list(): Promise<Entry[]>
  /** Audits de cette adresse lus avec leurs scripts ou en version mobile. */
  modes(seed: string): Promise<Reading[]>
  open(id: number): Promise<Snapshot>
  /** Santé et constats de chaque audit, dans cet ordre. null pour celui qui n’existe plus. */
  measures(ids: number[], triage?: Triage): Promise<(Measure | null)[]>
  /** Défauts et pages qui ont changé d’un audit à l’autre. */
  evolution(pair: Pair, triage?: Triage): Promise<Evolution>
  differences(pair: Pair, check: Check): Promise<Comparison>
  saveRule(rule: Rule): Promise<boolean>
  loadRule(): Promise<Rule | null>
  saveReport(pair: Pair, rule: Rule, format: 'csv' | 'json', redact: boolean): Promise<boolean>
  remove(id: number): Promise<Entry[]>
  pending(): Promise<import('../src/checkpoint.ts').Pending | null>
  discard(): Promise<boolean>
  /** login est redemandé si le crawl en pause en avait un. */
  resume(login?: string): Promise<Snapshot>
  scan(seed: string, limit: number, config: ScanConfig): Promise<Snapshot>
  stop(): Promise<void>
  providers(): ReturnType<typeof providers>
  modelCatalog(provider: Provider, refresh?: boolean): ReturnType<typeof modelCatalog>
  ask(
    id: number,
    question: string,
    mode: Mode,
    model?: string,
    effort?: string,
    triage?: Triage,
  ): Promise<ChatReply | { failure: ChatFailure }>
  export(id: number): Promise<boolean>
  progress(cb: (total: number, url: string) => void): () => void
}
declare global {
  interface Window {
    sillage: Bridge
  }
}
