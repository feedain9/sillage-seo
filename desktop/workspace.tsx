import { useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ChartNoAxesCombined,
  CalendarClock,
  FileText,
  Plug,
  ScanSearch,
  ListChecks,
  TrendingUp,
} from 'lucide-react'
import { GeoPanel } from './geo.tsx'
import { TechnicalPanel } from './technical.tsx'
import { Tracking, type Start } from './tracking.tsx'
import { Mcp } from './mcp.tsx'
import { GooglePanel } from './google.tsx'
import { Planner } from './planner.tsx'
import { ReportPanel } from './report.tsx'
import type { Snapshot } from './bridge.ts'
import type { Entry } from '../src/history.ts'
import type { Visit } from '../src/schedule.ts'
import { servedBy } from '../src/technical-server.ts'
import { useEscape } from './use-escape.ts'
import type { Sorting } from './use-triage.ts'
import './workspace.css'
const modules = [
  ['geo', 'Audit GEO', ScanSearch],
  ['technical', 'Audit technique', ListChecks],
  ['tracking', 'Suivi', TrendingUp],
  ['google', 'Google', ChartNoAxesCombined],
  ['planner', 'Planification', CalendarClock],
  ['report', 'Rapports', FileText],
  ['mcp', 'Serveur MCP', Plug],
] as const
export type Module = (typeof modules)[number][0]
/** Écrans dont les résultats dépendent du tri. */
const sorted: Module[] = ['technical', 'tracking', 'report']
/** Onglet à montrer d’abord, avec le contrôle à ouvrir ou les audits à comparer. */
export type Tool = Start & { module: Module; code?: string }
type Props = {
  initial: Tool
  snapshot: Snapshot
  entries: Entry[]
  sorting: Sorting
  close: () => void
  inspect: (url: string) => void
  open: (id: number) => void
  /** Montrer ce qu’une visite planifiée a trouvé de nouveau. */
  consult: (visit: Visit) => void
}
export function Workspace(props: Props) {
  const { initial, snapshot, entries, sorting, close, inspect, open, consult } = props
  const [{ module: active, code }, go] = useState<Pick<Tool, 'module' | 'code'>>(initial)
  useEscape(close)
  const shared = { ...snapshot, inspect }
  const reading = sorted.includes(active) && sorting.loading
  const { seed, server } = snapshot.data
  const site = [new URL(seed).host, servedBy(seed, server?.origin)].filter(Boolean).join(' sur ')
  return (
    <div className="workspace">
      <header>
        <button onClick={close}>
          <ArrowLeft size={16} />
          Retour au crawl
        </button>
        <strong>Outils</strong>
        <span>
          {site} · {snapshot.id ? 'Audit n° ' + snapshot.id : 'Démonstration'}
        </span>
      </header>
      <nav aria-label="Outils du crawl">
        {modules.map(([key, label, Icon]) => (
          <button
            key={key}
            aria-current={key === active ? 'page' : undefined}
            onClick={() => go({ module: key })}
          >
            <Icon size={17} />
            {label}
          </button>
        ))}
      </nav>

      <div className="toolScroll" key={active}>
        <div className="toolBody">
          {sorted.includes(active) && sorting.error && (
            <p role="alert" className="triageError">
              <AlertCircle size={15} />
              <span>
                {sorting.error} {!sorting.ready && 'Les résultats s’affichent sans ton tri.'}
              </span>
            </p>
          )}
          {reading && <p role="status">Lecture du tri de ce site…</p>}
          {active === 'geo' && <GeoPanel {...shared} />}
          {active === 'technical' && !reading && (
            <TechnicalPanel key={snapshot.id} {...shared} sorting={sorting} code={code} />
          )}
          {active === 'tracking' && !reading && (
            <Tracking
              key={snapshot.id}
              snapshot={snapshot}
              entries={entries}
              triage={sorting.triage}
              start={initial}
              inspect={inspect}
              open={open}
              go={(module, code) => go({ module, code })}
            />
          )}
          {active === 'google' && <GooglePanel {...shared} />}
          {active === 'planner' && (
            <Planner
              key={snapshot.id}
              snapshot={snapshot}
              entries={entries}
              open={open}
              consult={consult}
            />
          )}
          {active === 'report' && !reading && <ReportPanel {...shared} triage={sorting.triage} />}
          {active === 'mcp' && <Mcp key={snapshot.id} snapshot={snapshot} />}
        </div>
      </div>
    </div>
  )
}
