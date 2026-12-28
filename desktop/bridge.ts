import type { ProviderErrorKind } from '../src/provider-errors.ts'
import type { Mode } from '../src/session.ts'
import type { GoogleBridge } from '../src/google-types.ts'
import type { ReportOptions } from '../src/report.ts'
import type { Job, ScheduleAction } from '../src/schedule.ts'
import type { Crawl } from '../src/types.ts'
import type { Entry } from '../src/history.ts'
import type { ChatReply } from '../src/comparison-chat.ts'
import type { providers, Provider, modelCatalog } from '../src/providers.ts'
import type { Check, Rule, Comparison } from '../src/contracts.ts'

export type ChatFailure = { kind: ProviderErrorKind; message: string }
export type ScanConfig = {
  javascript: boolean
  sitemap?: string
  resources?: boolean
  /** Adresse saisie du serveur local ou de la préproduction à explorer à la place du site. */
  server?: string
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
  importHistory?(): Promise<number | null>
  saveReportFile(id: number, options: ReportOptions, format: 'html' | 'pdf'): Promise<boolean>
  schedule(input?: ScheduleAction): Promise<Job[]>
  onSchedule(cb: () => void): () => void
  mcpPaths(): Promise<{ server: string; history: string; node?: string }>
  ollamaModels(): Promise<string[]>
  list(): Promise<Entry[]>
  /** Audits de cette adresse dont les scripts ont été exécutés. */
  rendered(seed: string): Promise<number[]>
  open(id: number): Promise<Snapshot>
  differences(pair: Pair, check: Check): Promise<Comparison>
  saveRule(rule: Rule): Promise<boolean>
  loadRule(): Promise<Rule | null>
  saveReport(pair: Pair, rule: Rule, format: 'csv' | 'json', redact: boolean): Promise<boolean>
  remove(id: number): Promise<Entry[]>
  pending(): Promise<import('../src/checkpoint.ts').Pending | null>
  discard(): Promise<boolean>
  resume(): Promise<Snapshot>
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
  ): Promise<ChatReply | { failure: ChatFailure }>
  export(id: number): Promise<boolean>
  progress(cb: (total: number, url: string) => void): () => void
}
declare global {
  interface Window {
    sillage: Bridge
  }
}
