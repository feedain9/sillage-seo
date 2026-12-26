import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ChartNoAxesCombined,
  CalendarClock,
  FileText,
  Plug,
  ScanSearch,
  ListChecks,
  ArrowUpRight,
  Trash2,
} from 'lucide-react'
import { GeoPanel } from './geo.tsx'
import { TechnicalPanel } from './technical.tsx'
import { Mcp } from './mcp.tsx'
import { GooglePanel } from './google.tsx'
import { ReportPanel } from './report.tsx'
import type { Snapshot } from './bridge.ts'
import type { Entry } from '../src/history.ts'
import type { Job, Plan, ScheduleAction } from '../src/schedule.ts'
import './workspace.css'
const api = window.sillage
const modules = [
  ['geo', 'Audit GEO', ScanSearch],
  ['technical', 'Audit technique', ListChecks],
  ['google', 'Google', ChartNoAxesCombined],
  ['planner', 'Planification', CalendarClock],
  ['report', 'Rapports', FileText],
  ['mcp', 'Serveur MCP', Plug],
] as const
type Module = (typeof modules)[number][0]
type Props = {
  snapshot: Snapshot
  entries: Entry[]
  close: () => void
  inspect: (url: string) => void
  open: (id: number) => void
}
export function Workspace({ snapshot, entries, close, inspect, open }: Props) {
  const [active, setActive] = useState<Module>('geo')
  const props = { ...snapshot, inspect }
  const site = new URL(snapshot.data.seed).hostname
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
        {modules.map(([key, label, Icon]) =>
          api.native && (key === 'google' || key === 'planner') ? null : (
            <button
              key={key}
              aria-current={key === active ? 'page' : undefined}
              onClick={() => setActive(key)}
            >
              <Icon size={17} />
              {label}
            </button>
          ),
        )}
        {api.native && (
          <p className="nativeTools">
            Google, la planification et l’export PDF restent disponibles dans Sillage classique.
          </p>
        )}
      </nav>

      <div className="toolScroll" key={active}>
        <div className="toolBody">
          {active === 'geo' && <GeoPanel {...props} />}
          {active === 'technical' && <TechnicalPanel key={snapshot.id} {...props} />}
          {active === 'google' && <GooglePanel {...props} />}
          {active === 'planner' && <Planner snapshot={snapshot} entries={entries} open={open} />}
          {active === 'report' && <ReportPanel {...props} />}
          {active === 'mcp' && <Mcp key={snapshot.id} snapshot={snapshot} />}
        </div>
      </div>
    </div>
  )
}

function tomorrow() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(8, 0, 0, 0)
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const date = (t: number) =>
  new Date(t).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
function Planner({ snapshot, open, entries }: Pick<Props, 'snapshot' | 'open' | 'entries'>) {
  const { data, id } = snapshot
  const [seed, setSeed] = useState(id ? data.seed : '')
  const [limit, setLimit] = useState(id ? (data.limit ?? 20) : 20)
  const [cadence, setCadence] = useState<Plan['cadence']>('daily')
  const [when, setWhen] = useState(tomorrow)
  const [jobs, setJobs] = useState<Job[]>([])
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(0)
  const [busy, setBusy] = useState(false)
  const [javascript, setJs] = useState(!!id && !!data.javascript)
  const [sitemap, setSitemap] = useState(id ? (data.sitemap?.url ?? '') : '')
  const running = jobs.some((j) => j.state === 'running')
  useEffect(() => {
    const load = () => void api.schedule().then(setJobs)
    load()
    return api.onSchedule(load)
  }, [])
  async function update(input: ScheduleAction) {
    setError('')
    setBusy(true)
    setConfirm(0)
    try {
      setJobs(await api.schedule(input))
    } catch (e) {
      setError(String(e).split('Error: ').pop() ?? 'Erreur locale.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="integration">
      <h1>Planification</h1>
      <p>
        Sillage vérifie les visites toutes les 30 secondes tant que la fenêtre reste ouverte. À la
        réouverture, une seule visite en retard est rattrapée par planification.
      </p>
      <form
        className="planner"
        onSubmit={(e) => {
          e.preventDefault()
          void update({
            action: 'add',
            plan: {
              seed: seed.trim(),
              limit,
              cadence,
              start: +new Date(when),
              javascript,
              sitemap: sitemap.trim() || undefined,
            },
          })
        }}
      >
        <label>
          Adresse à surveiller
          <input
            required
            type="url"
            placeholder="https://exemple.fr/"
            value={seed}
            onChange={(e) => {
              setSeed(e.target.value)
              setSitemap('')
            }}
          />
        </label>
        <label>
          Limite d’URL
          <input
            required
            type="number"
            min={1}
            max={10000}
            value={limit || ''}
            onChange={(e) => setLimit(+e.target.value)}
          />
        </label>
        <label>
          Fréquence
          <select value={cadence} onChange={(e) => setCadence(e.target.value as Plan['cadence'])}>
            <option value="daily">Chaque jour</option>
            <option value="weekly">Chaque semaine</option>
          </select>
        </label>
        <label>
          Première visite · heure locale
          <input
            type="datetime-local"
            required
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </label>
        <label>
          Adresse du sitemap (facultatif)
          <input
            placeholder="/sitemap.xml"
            value={sitemap}
            onChange={(e) => setSitemap(e.target.value)}
          />
        </label>
        <label className="jsOption">
          <input type="checkbox" checked={javascript} onChange={(e) => setJs(e.target.checked)} />
          Rendu JavaScript
        </label>
        <button type="submit" className="scheduleButton" disabled={busy}>
          Planifier
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <h2>Visites enregistrées · {jobs.length}</h2>
      {!jobs.length && (
        <p>
          Les résultats apparaîtront dans l’historique, avec le nombre de nouveaux liens vers des 404
          ici dès la deuxième visite.
        </p>
      )}
      {jobs.map((j) => (
        <div key={j.id} className="job">
          <div>
            <h3>{j.seed}</h3>
            <span>
              {j.cadence === 'daily' ? 'Chaque jour' : 'Chaque semaine'} · {j.limit} URL ·{' '}
              {j.javascript ? 'JavaScript' : 'HTML'}
              {j.sitemap ? ' + XML' : ''}
            </span>
          </div>
          <p>{j.enabled ? 'Prochaine visite le ' + date(j.next) : 'En pause'}</p>
          {j.last && (
            <p role="status">
              {date(j.last)} · {j.message}
            </p>
          )}
          <div className="jobButtons">
            {j.state === 'running' ? (
              <button className="plainAction" onClick={() => api.stop()}>
                Arrêter la visite
              </button>
            ) : (
              <>
                {j.auditId && entries.some((e) => e.id === j.auditId) && (
                  <button className="plainAction" onClick={() => open(j.auditId!)}>
                    Ouvrir l’audit <ArrowUpRight size={14} />
                  </button>
                )}
                <button
                  disabled={busy || running}
                  className="plainAction"
                  onClick={() => update({ action: 'run', id: j.id })}
                >
                  Exécuter maintenant
                </button>
                <button
                  disabled={busy}
                  className="plainAction"
                  onClick={() => update({ action: j.enabled ? 'pause' : 'enable', id: j.id })}
                >
                  {j.enabled ? 'Mettre en pause' : 'Réactiver'}
                </button>
                <button
                  disabled={busy}
                  className="plainAction"
                  onClick={() =>
                    confirm === j.id ? update({ action: 'remove', id: j.id }) : setConfirm(j.id)
                  }
                >
                  <Trash2 size={14} />
                  {confirm === j.id ? 'Confirmer la suppression' : 'Supprimer'}
                </button>
                {confirm === j.id && <button onClick={() => setConfirm(0)}>Annuler</button>}
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}
