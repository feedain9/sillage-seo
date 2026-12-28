import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Download,
  FileUp,
  FlaskConical,
  GitCompareArrows,
  Save,
  CheckCircle2,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  X,
  Link2,
  AlertCircle,
} from 'lucide-react'
import {
  checks,
  defaultRule,
  isLinkCheck,
  parseRule,
  type Change,
  type Check,
  type Rule,
  type Comparison,
} from '../src/contracts.ts'
import { evaluate } from '../src/compare.ts'
import type { Entry } from '../src/history.ts'
import { followers, latest, pickReference } from '../src/reference.ts'
import { servedBy } from '../src/technical-server.ts'
import type { Snapshot } from './bridge.ts'
import { useEscape, useEscapeDetail } from './use-escape.ts'
import type { Focus } from '../src/comparison-chat.ts'
import './comparison.css'

const api = window.sillage
const states: Record<Change, string> = {
  new: 'Nouveaux',
  persistent: 'Persistants',
  resolved: 'Résolus',
  unknown: 'Non vérifiés',
}
const order = Object.keys(states) as Change[]
const outcomes = { fail: 'Régression détectée', pass: 'Contrôle réussi', unknown: 'Résultat incertain' }
const icons = { fail: ShieldAlert, pass: ShieldCheck, unknown: ShieldQuestion }
const date = (v: string | null) =>
  v
    ? new Date(v).toLocaleString('fr-FR', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Date inconnue'
const path = (v: string) => {
  const u = new URL(v)
  return u.pathname + u.search
}
const stamp = (e: Entry) =>
  ['#' + e.id, date(e.created), e.total + ' URL', e.agent && 'via ' + e.agent]
    .filter(Boolean)
    .join(' · ')
// Le serveur vient avant la date. À la fin, le menu fermé le couperait.
const named = (e: Entry) =>
  [new URL(e.seed).host, servedBy(e.seed, e.server)].filter(Boolean).join(' sur ')
const status = (n: number | null) => (n === null ? '—' : String(n))
const makeRule = (check: Check): Rule =>
  check === 'links404'
    ? defaultRule
    : { version: 1, name: checks[check] + ' · non-régression', check, threshold: 0 }
const errorText = (e: unknown) =>
  String(e).split('Error: ').pop() || 'Impossible de terminer cette action.'

const withModes = (entries: Entry[], rendered: number[] = []) =>
  entries.map((e) => ({ ...e, javascript: rendered.includes(e.id) }))

type Props = { active: Snapshot; entries: Entry[]; focus: Focus; close: () => void }
type Choice = { a?: number; b: number }
export function ComparisonScreen({ active, entries, focus, close }: Props) {
  const [start, setStart] = useState<Choice>({ a: focus.baseline, b: active.id })
  const [chosen, setChosen] = useState<Choice>()
  const { a, b } = chosen ?? start
  const [modes, setModes] = useState<{ seed: string; rendered: number[] }>()
  const [rule, setRule] = useState(() => makeRule(focus.check))
  const [threshold, setThreshold] = useState(String(rule.threshold))
  const [loaded, setLoaded] = useState<{ a: number; b: number; data: Comparison }>()
  const [selected, setSelected] = useState<Change | 'all'>('all')
  const [open, setOpen] = useState<number>()
  const [term, setTerm] = useState('')
  const [redact, setRedact] = useState(true)
  const [alert, setAlert] = useState('')
  const [completed, setCompleted] = useState('')
  const [page, setPage] = useState(0)
  const isDemo = b === 0
  const position = entries.findIndex((e) => e.id === b)
  const seed = isDemo ? 'https://maison-orme.test/' : entries[position]?.seed || active.data.seed
  // Deux modes de rendu ne se comparent pas. Ceux des audits d’une adresse arrivent un peu après la liste.
  const rendered = modes?.seed === seed ? modes.rendered : undefined
  const javascript = !!rendered?.includes(b)
  const audits = withModes(entries, rendered)
  // Native sorts by visit date. Imported audits can have newer identifiers.
  const earlier = audits.filter(
    (e, index) => e.seed === seed && (api.native ? position >= 0 && index > position : e.id < b),
  )
  const older = earlier.filter((e) => e.javascript === javascript)
  const { server, total = 0 } = entries[position] ?? {}
  // Un audit d’un autre serveur n’est jamais choisi d’office.
  const reference = rendered && pickReference(older, { total, server, javascript })
  const before = isDemo ? -1 : (a ?? reference?.id)
  const fixed = isDemo || !older.length
  const later = before === undefined && followers(audits, b).length > 0
  // Never render an earlier response with the columns or verdict of a new selection.
  const report =
    loaded && loaded.a === before && loaded.b === b && loaded.data.check === rule.check
      ? loaded.data
      : undefined
  const countPerPage = 50
  const valid =
    Boolean(rule.name.trim()) &&
    !/[\u0000-\u001f]/.test(rule.name) &&
    /^\d+$/.test(threshold) &&
    Number.isSafeInteger(Number(threshold))
  const currentRule = { ...rule, threshold: Number(threshold) }
  function reset() {
    setSelected('all')
    setTerm('')
    setPage(0)
    setOpen(undefined)
    setCompleted('')
    setAlert('')
  }
  useEscape(close)
  useEscapeDetail(open !== undefined, () => setOpen(undefined))
  useEffect(() => {
    let cancelled = false
    void api
      .rendered(seed)
      .then((rendered) => {
        if (cancelled) return
        // Le premier audit d’un site n’a pas de référence. Il en sert alors à la visite d’un agent.
        if (!modes && focus.baseline === undefined) {
          const visits = followers(withModes(entries, rendered), active.id)
          const next = latest(visits.filter((e) => e.agent))
          if (next) setStart({ a: active.id, b: next.id })
        }
        setModes({ seed, rendered })
      })
      .catch(() => {
        // Sans les modes, tout reste au choix. Deux audits incomparables donnent leur propre erreur.
        if (!cancelled) setModes({ seed, rendered: [] })
      })
    return () => {
      cancelled = true
    }
  }, [seed, entries])
  useEffect(() => {
    let cancelled = false
    reset()
    if (b === start.b && before === start.a && rule.check === focus.check && focus.change)
      setSelected(focus.change)
    setLoaded(undefined)
    if (before !== undefined)
      void api
        .differences({ a: before, b }, rule.check)
        .then((d) => {
          if (!cancelled) setLoaded({ a: before, b, data: d })
        })
        .catch((e) => {
          if (!cancelled) setAlert(errorText(e))
        })
    return () => {
      cancelled = true
    }
  }, [b, before, rule.check])
  const counts = useMemo(
    () =>
      order.map((change) => {
        const rows = report?.rows.filter((row) => row.change === change) ?? []
        return { change, n: rows.length, targets: new Set(rows.map((r) => r.target)).size }
      }),
    [report],
  )
  const display = useMemo(() => {
    const q = term.trim().toLowerCase()
    return (report?.rows ?? [])
      .filter(
        (r) =>
          (selected === 'all' || r.change === selected) &&
          (!q || (r.target + ' ' + r.source).toLowerCase().includes(q)),
      )
      .sort((x, y) => order.indexOf(x.change) - order.indexOf(y.change))
  }, [report, selected, term])
  const verdict = report && valid && rule.check === report.check ? evaluate(report, currentRule) : null
  const Icon = verdict && icons[verdict.status]
  const links = isLinkCheck(rule.check)
  const unit = (n: number) => (links ? 'lien' : 'page') + (n === 1 ? '' : 's')
  function choose(f: Change | 'all') {
    setSelected(f)
    setPage(0)
    setOpen(undefined)
    setTerm('')
  }
  function apply(next: Rule) {
    setRule(next)
    setThreshold(String(next.threshold))
    reset()
  }
  async function file(action: 'load' | 'save' | 'csv' | 'json') {
    setAlert('')
    setCompleted('')
    try {
      if (action === 'load') {
        const loaded = await api.loadRule()
        if (loaded) apply(loaded)
      } else if (action === 'save') {
        if (await api.saveRule(parseRule(currentRule))) setCompleted('Règle enregistrée')
      } else if (before !== undefined && report) {
        if (await api.saveReport({ a: before, b }, parseRule(currentRule), action, redact))
          setCompleted('Rapport ' + action.toUpperCase() + ' exporté')
      }
    } catch (error) {
      setAlert(errorText(error))
    }
  }
  return (
    <div className="app comparisons">
      <header>
        <div className="brand">
          <img src="./icon.svg" width="31" alt="" />
          Sillage
        </div>
        <button className="return" onClick={close}>
          <ArrowLeft size={16} />
          Retour au crawl
        </button>
        <span className="sectionTitle">
          <GitCompareArrows size={17} />
          Comparaison
        </span>
        <button className="toolbar" aria-label="Fermer la comparaison" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <main>
        <div className="heading">
          <div>
            <h1>{new URL(seed).host}</h1>
            {isDemo && <span className="demo">Démo</span>}
            {server && (
              <span className="demo servedBy" title={server}>
                {new URL(server).host}
              </span>
            )}
          </div>
          {path(seed) !== '/' && (
            <span className="scope" title={seed}>
              {path(seed)}
            </span>
          )}
        </div>
        <div className="pair">
          <label>
            <span>Avant · référence</span>
            <div>
              <select
                aria-label="Crawl de référence"
                value={before ?? ''}
                disabled={fixed}
                onChange={(e) => setChosen({ a: Number(e.target.value), b })}
              >
                {isDemo ? (
                  <option value="-1">{date(report?.before ?? null)} · 24 URL</option>
                ) : (
                  <>
                    {before === undefined && (
                      <option value="">
                        {rendered && (older.length ? 'Choisir un audit' : 'Aucun audit comparable')}
                      </option>
                    )}
                    {earlier.map((e) => (
                      <option key={e.id} value={e.id} disabled={e.javascript !== javascript}>
                        {e.server && new URL(e.server).host + ' · '}
                        {stamp(e)}
                        {e.javascript !== javascript &&
                          (e.javascript ? ' · Rendu JavaScript' : ' · HTML initial')}
                      </option>
                    ))}
                  </>
                )}
              </select>
              {!fixed && <ChevronDown size={14} />}
            </div>
          </label>
          <ArrowRight size={18} />
          <label>
            <span>Après · audit à contrôler</span>
            <div>
              <select
                aria-label="Crawl à contrôler"
                value={b}
                onChange={(e) => setChosen({ b: Number(e.target.value) })}
              >
                <option value="0">
                  Démo · {isDemo ? date(report?.after ?? null) : 'Maison Orme'}
                  {isDemo ? ' · 24 URL' : ''}
                </option>
                {entries.map((e) => (
                  <option key={e.id} value={e.id}>
                    {named(e)} · {stamp(e)}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
          </label>
        </div>
        {alert && (
          <div role="alert" className="notice warn">
            <AlertCircle size={16} />
            {alert}
            <button aria-label="Fermer le message" onClick={() => setAlert('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {before === undefined && rendered ? (
          <div className="needsPair">
            <GitCompareArrows size={33} />
            <h2>
              {position < 0
                ? 'Cet audit n’est plus dans l’historique'
                : older.length
                  ? 'Choisis l’audit de référence'
                  : later
                    ? 'Aucun audit comparable avant celui-ci'
                    : 'Un deuxième crawl est nécessaire'}
            </h2>
            <p>
              {position < 0
                ? 'Choisis-en un autre dans le menu « Après ».'
                : older.length
                  ? 'Les audits précédents viennent d’un autre serveur. Pour comparer quand même, choisis-en un dans le menu « Avant ».'
                  : (earlier.length ? 'Les audits précédents n’ont pas le même mode de rendu. ' : '') +
                    (later
                      ? 'Choisis un audit plus récent dans le menu « Après », ou relance le crawl depuis la même adresse de départ.'
                      : (server
                          ? 'Explore d’abord le site en ligne, puis relance le crawl de ce serveur. '
                          : 'Relance le crawl depuis la même adresse de départ. ') +
                        'Choisis ensuite l’audit le plus récent dans le menu « Après ».')}
            </p>
            <code>{seed}</code>
            <div>
              <button className="primary" onClick={close}>
                Retour au site
              </button>
              <button className="export" onClick={() => setChosen({ b: 0 })}>
                <FlaskConical size={15} />
                Essayer la démo
              </button>
            </div>
          </div>
        ) : (
          report && (
            <>
              <div className="summary">
                {counts.map(({ change, n, targets }) => (
                  <button
                    key={change}
                    className={change}
                    aria-pressed={selected === change}
                    onClick={() => choose(selected === change ? 'all' : change)}
                  >
                    <span>
                      <i />
                      {states[change]}
                    </span>
                    <div>
                      <strong>{n}</strong>
                      {links && (
                        <small>
                          {targets} cible{targets === 1 ? '' : 's'}
                        </small>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              {report.notes.length > 0 && (
                <div className="coverage">
                  <AlertCircle size={15} />
                  <span>{report.notes.join(' ')}</span>
                </div>
              )}
              <div className="tableTools">
                <div className="resultTitle">
                  <h3>{selected === 'all' ? checks[rule.check] : states[selected]}</h3>
                  <span>{display.length}</span>
                  {selected !== 'all' && <button onClick={() => choose('all')}>Tout voir</button>}
                </div>
                <label className="search">
                  <Search size={15} />
                  <input
                    aria-label="Rechercher une différence"
                    placeholder="Filtrer par URL"
                    value={term}
                    type="search"
                    onChange={(e) => {
                      setTerm(e.target.value)
                      setOpen(undefined)
                      setPage(0)
                    }}
                  />
                </label>
              </div>
              <div
                className={'diffTable ' + (links ? 'links' : 'pages')}
                key={page + ':' + selected + ':' + rule.check + ':' + term}
              >
                <div className="diffGrid gridHead">
                  <span>Évolution</span>
                  {links && <span>Source</span>}
                  <span>{links ? 'Cible' : 'Page'}</span>
                  <span>HTTP avant / après</span>
                  <span />
                </div>
                {display.slice(page * countPerPage, (page + 1) * countPerPage).map((r, index) => (
                  <div className="diffRow" key={JSON.stringify([r.source, r.target])}>
                    <button
                      className="diffGrid"
                      aria-expanded={index === open}
                      onClick={() => setOpen(open === index ? undefined : index)}
                    >
                      <span className={'state ' + r.change}>
                        {
                          {
                            new: 'Nouveau',
                            persistent: 'Persistant',
                            resolved: 'Résolu',
                            unknown: 'Non vérifié',
                          }[r.change]
                        }
                      </span>
                      {links && <span title={r.source}>{path(r.source)}</span>}
                      <span title={r.target}>{path(r.target)}</span>
                      <span className="codes">
                        <span>{status(r.before)}</span>
                        <ArrowRight size={13} />
                        <span>{status(r.after)}</span>
                      </span>
                      {index === open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    {index === open && (
                      <div className="proof">
                        <strong>{r.reason}</strong>
                        <p>
                          {r.source && (
                            <>
                              <Link2 size={13} />
                              {r.source}
                              <ArrowRight size={14} />
                            </>
                          )}
                          {r.target}
                        </p>
                        <small>
                          {date(report.before)} · {r.before ?? 'Statut inconnu'} &nbsp; → &nbsp;{' '}
                          {date(report.after)} · {r.after ?? 'Statut inconnu'}
                        </small>
                      </div>
                    )}
                  </div>
                ))}
                {!display.length && (
                  <div className="empty">
                    {term
                      ? 'Aucune URL ne correspond à la recherche.'
                      : 'Aucune observation pour cette sélection.'}
                  </div>
                )}
              </div>
              <footer>
                <span>
                  {display.length} {unit(display.length)} ·{' '}
                  {links ? 'Statut HTTP de la cible' : 'Statut HTTP de la page'}
                </span>
                {display.length > countPerPage ? (
                  <span>
                    <button
                      aria-label="Page précédente"
                      disabled={page === 0}
                      onClick={() => {
                        setOpen(undefined)
                        setPage(page - 1)
                      }}
                    >
                      <ArrowLeft size={15} />
                    </button>{' '}
                    {page + 1} / {Math.ceil(display.length / countPerPage)}{' '}
                    <button
                      aria-label="Page suivante"
                      disabled={(page + 1) * countPerPage >= display.length}
                      onClick={() => {
                        setOpen(undefined)
                        setPage(page + 1)
                      }}
                    >
                      <ArrowRight size={15} />
                    </button>
                  </span>
                ) : (
                  <span>Ouvre une ligne pour voir le détail</span>
                )}
              </footer>
            </>
          )
        )}
      </main>
      <aside className="rulePanel">
        <h2>Test de non-régression</h2>
        <p>Le contrôle compte uniquement les nouveaux problèmes depuis l’audit de référence.</p>
        <label>
          Contrôle
          <div className="selectBox">
            <select
              aria-label="Contrôle SEO"
              value={rule.check}
              onChange={(e) => apply(makeRule(e.target.value as Check))}
            >
              {Object.entries(checks).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={15} />
          </div>
        </label>
        <label>
          Nom de la règle
          <input
            value={rule.name}
            maxLength={120}
            onChange={(e) => {
              setRule({ ...rule, name: e.target.value })
              setCompleted('')
            }}
          />
        </label>
        <label>
          Nombre maximal de {links ? 'nouveaux liens' : 'nouvelles pages'}
          <input
            type="number"
            min={0}
            step={1}
            value={threshold}
            onChange={(e) => {
              setThreshold(e.target.value)
              setCompleted('')
            }}
          />
        </label>
        {!valid ? (
          <p role="alert">Saisis un nom et un seuil entier positif ou nul.</p>
        ) : (
          verdict &&
          Icon && (
            <div role="status" className={'result ' + verdict.status}>
              <strong>
                <Icon size={19} />
                {outcomes[verdict.status]}
              </strong>
              <p>
                {verdict.count} {unit(verdict.count)} · seuil de {verdict.threshold}
              </p>
              {verdict.status === 'unknown' && (
                <small>Certaines observations manquent. Vérifie la couverture.</small>
              )}
            </div>
          )
        )}
        <div className="actions">
          <button className="primary" onClick={() => file('save')} disabled={!valid}>
            <Save size={15} />
            Enregistrer la règle
          </button>
          <button className="export" onClick={() => file('load')}>
            <FileUp size={15} />
            Charger
          </button>
        </div>
        <div className="downloads">
          <h3>Rapport complet</h3>
          <label>
            <input
              type="checkbox"
              checked={redact}
              onChange={() => {
                setRedact(!redact)
                setCompleted('')
              }}
            />
            Masquer les paramètres des URL
          </label>
          <div className="actions">
            <button className="export" disabled={!verdict} onClick={() => file('csv')}>
              <Download size={15} />
              CSV
            </button>
            <button className="export" disabled={!verdict} onClick={() => file('json')}>
              <Download size={15} />
              JSON
            </button>
          </div>
          {completed && (
            <p role="status">
              <CheckCircle2 size={15} />
              {completed}
            </p>
          )}
        </div>
      </aside>
    </div>
  )
}
