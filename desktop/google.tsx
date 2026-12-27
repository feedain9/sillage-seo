import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileKey,
  FlaskConical,
  Gauge,
  Info,
  Search,
  Trash2,
} from 'lucide-react'
import { eligiblePage, googleMetrics, googlePeriod, googlePreview, isDemo } from '../src/google.ts'
import type {
  GoogleBridge,
  GoogleCommand,
  GoogleLab,
  GoogleRequest,
  GoogleRow,
  GoogleSource,
  GoogleState,
} from '../src/google-types.ts'
import { standalone } from '../src/technical-server.ts'
import type { Crawl } from '../src/types.ts'
import { useDraft } from './use-draft.ts'
import { useEscapeHold } from './use-escape.ts'
import './google.css'

type Props = { data: Crawl; id: number; inspect: (url: string) => void }
const format = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format
const day = (date: string) =>
  new Date(date + 'T12:00Z').toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
const short = (url: string) => {
  const u = new URL(url)
  return u.pathname + u.search
}
const number = (value?: number | null) => (value === undefined || value === null ? '—' : format(value))
const columns = {
  clicks: 'Clics',
  impressions: 'Impressions',
  position: 'Position',
  sessions: 'Sessions',
  mobile: 'Mobile',
  desktop: 'Bureau',
} as const
type SortKey = keyof typeof columns
const score = (row: GoogleRow, key: SortKey) =>
  key === 'mobile' || key === 'desktop' ? row[key]?.score : row[key]
function labInfo(lab: GoogleLab) {
  return [
    'LCP ' + number(lab.lcpMs) + ' ms',
    'CLS ' + number(lab.cls),
    'TBT ' + number(lab.tbtMs) + ' ms',
    new Date(lab.at).toLocaleString('fr-FR'),
    lab.redirected ? 'URL finale différente' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function Score({ lab }: { lab?: GoogleLab }) {
  if (!lab) return <>—</>
  return (
    <span
      className={'ggScore ' + (lab.score >= 90 ? 'good' : lab.score >= 50 ? 'mid' : 'low')}
      title={labInfo(lab)}
    >
      {lab.score}
      {lab.redirected ? '*' : ''}
    </span>
  )
}
function Coverage({ name, source }: { name: string; source?: GoogleSource }) {
  if (!source) return null
  return (
    <div>
      <strong>{name}</strong> · {source.matched} URL rapprochées sur {format(source.received)} reçues ·{' '}
      {day(source.start)} – {day(source.end)}{' '}
      {source.limited ? '· Rapport limité par Google ou par le plafond de lignes.' : ''}
    </div>
  )
}

function GoogleContent({ data, id, inspect }: Props) {
  const [state, setState] = useState<GoogleState>()
  const running = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<GoogleCommand['action']>()
  const [period, setPeriod] = useDraft(id, 'google.period', googlePeriod)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('clicks')
  const [desc, setDesc] = useState(true)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useDraft<number[]>(id, 'google.pages', [])
  const [device, setDevice] = useDraft<GoogleRequest['device']>(id, 'google.device', 'mobile')
  const [gsc, setGsc] = useDraft(id, 'google.gsc', new URL(data.seed).origin + '/')
  const [ga4, setGa4] = useDraft(id, 'google.ga4', '')
  const [includeSearch, setIncludeSearch] = useDraft(id, 'google.search', false)
  const [includeGa, setIncludeGa] = useDraft(id, 'google.analytics', false)
  const [filled, setFilled] = useDraft(id, 'google.filled', false)
  const [showLab, setShowLab] = useState(false)
  const [filters, setFilters] = useState(false)
  const demo = isDemo(data)
  const report = state?.report
  const metrics = useMemo(() => report && googleMetrics(report), [report])
  const request: GoogleRequest = {
    ...period,
    gsc: demo || includeSearch ? gsc.trim() : '',
    ga4: includeGa ? ga4.trim() : '',
    device,
    pages,
  }
  const bridge: GoogleBridge = window.sillage
  function fail(error: unknown) {
    setError(
      error instanceof Error
        ? error.message.replace(/^.*?Error: /, '')
        : 'Impossible de récupérer les mesures.',
    )
  }
  useEffect(() => {
    let current = true
    bridge
      .google(id, { action: 'status' })
      .then((next) => {
        if (!current) return
        setState(next)
        // Le rapport remplit le formulaire une seule fois. Ensuite, la saisie passe avant.
        if (filled) return
        setFilled(true)
        const { gsc, ga4 } = next.report
        if (gsc) setGsc(gsc.property)
        if (ga4 && !next.report.demo) setGa4(ga4.property)
        const range = gsc ?? ga4
        if (range) setPeriod({ start: range.start, end: range.end })
      })
      .catch((e) => {
        if (current) fail(e)
      })
    return () => {
      current = false
      if (running.current) void bridge.google(id, { action: 'cancel' }).catch(() => {})
    }
  }, [id, bridge])
  useEscapeHold(!!busy)
  async function send(command: GoogleCommand) {
    setError('')
    if (command.action === 'cancel') {
      try {
        await bridge.google(id, command)
      } catch (e) {
        fail(e)
      }
      return
    }
    setBusy(command.action)
    running.current = command.action === 'run'
    try {
      const next = await bridge.google(id, command)
      setState(next)
      if (command.action === 'clear') {
        setIncludeSearch(false)
        setIncludeGa(false)
        setGa4('')
        setPages([])
        setGsc(new URL(data.seed).origin + '/')
        setFilters(false)
      }
    } catch (e) {
      fail(e)
    } finally {
      running.current = false
      setBusy(undefined)
    }
  }
  const visible = useMemo(() => {
    const text = search.trim().toLowerCase()
    return (report?.rows ?? [])
      .filter(
        (row) =>
          (!text || row.url.toLowerCase().includes(text)) && (!filters || pages.includes(row.page)),
      )
      .sort((a, b) => {
        const x = score(a, sort),
          y = score(b, sort)
        if (x === undefined) return y === undefined ? 0 : 1
        if (y === undefined) return -1
        return (desc ? -1 : 1) * (x - y)
      })
  }, [report, search, sort, desc, filters, pages])
  const size = 25
  const total = Math.max(1, Math.ceil(visible.length / size))
  const current = Math.min(total - 1, page)
  if (!state || !metrics || !report)
    return <div role="status">{error || 'Chargement des mesures…'}</div>
  const hasData = !!report.gsc || !!report.ga4 || !!metrics.labPages
  const needAuth = (includeGa || includeSearch) && state.credential === 'none'
  const disabled =
    !!busy ||
    !period.start ||
    !period.end ||
    needAuth ||
    (!demo && !includeGa && !includeSearch && !pages.length) ||
    (includeGa && !ga4.trim()) ||
    (includeSearch && !gsc.trim())
  return (
    <div className="googlePanel">
      <div className="ggTop">
        <h1>Mesures Google</h1>
        {demo ? (
          <div className="ggDemo">
            <FlaskConical size={15} />
            <strong>Données fictives</strong> · Aucun envoi à Google
          </div>
        ) : (
          <span className="ggHint">Accès en mémoire pour cet audit.</span>
        )}
        <div className="ggActions">
          {(['csv', 'json'] as const).map((format) => (
            <button
              className="ggBtn"
              key={format}
              aria-label={'Exporter les mesures ' + format.toUpperCase()}
              title="Export local sans paramètres d’URL"
              disabled={!hasData || !!busy}
              onClick={() => send({ action: 'export', format })}
            >
              <Download size={14} />
              {format.toUpperCase()}
            </button>
          ))}
          {!demo && (
            <button
              className="ggBtn"
              onClick={() => send({ action: 'clear' })}
              disabled={!!busy}
              title="Oublier les accès et les mesures de cet audit"
            >
              <Trash2 size={14} />
              Déconnecter
            </button>
          )}
        </div>
      </div>
      <div className="ggControls">
        <div className="ggActions">
          {(['start', 'end'] as const).map((field) => (
            <label className="ggDate" key={field}>
              {field === 'start' ? 'Du' : 'au'}
              <input
                type="date"
                disabled={!!busy}
                aria-label={field === 'start' ? 'Début des mesures' : 'Fin des mesures'}
                value={period[field]}
                onChange={(e) => setPeriod({ ...period, [field]: e.target.value })}
              />
            </label>
          ))}
          {!demo && <span className="ggHint">La période concerne Search Console et GA4.</span>}
          {demo && (
            <button
              className="ggBtn"
              onClick={() => send({ action: 'run', request })}
              disabled={disabled}
            >
              Actualiser la démo
            </button>
          )}
        </div>
        {!demo && (
          <>
            <div className="ggAccess">
              <button className="ggBtn" disabled={!!busy} onClick={() => send({ action: 'auth' })}>
                <FileKey size={14} />
                {state.credential === 'none' ? 'Importer un accès Google' : 'Remplacer l’accès'}
              </button>
              <span className="ggHint">
                {state.credential === 'service'
                  ? 'Compte de service chargé'
                  : state.credential === 'token'
                    ? 'Jeton OAuth chargé'
                    : 'Compte de service JSON ou jeton OAuth temporaire dans un fichier texte.'}
              </span>
            </div>
            <div className="ggProps">
              <label>
                <input
                  disabled={!!busy}
                  type="checkbox"
                  checked={includeSearch}
                  onChange={(e) => setIncludeSearch(e.target.checked)}
                />
                Search Console
              </label>
              <input
                disabled={!!busy}
                aria-label="Propriété Search Console"
                className="ggField"
                value={gsc}
                onChange={(e) => {
                  setGsc(e.target.value)
                  setIncludeSearch(true)
                }}
                placeholder="Préfixe d’URL ou sc-domain:exemple.fr"
              />
              <label>
                <input
                  disabled={!!busy}
                  type="checkbox"
                  checked={includeGa}
                  onChange={(e) => setIncludeGa(e.target.checked)}
                />
                GA4
              </label>
              <input
                disabled={!!busy}
                aria-label="Numéro de propriété GA4"
                className="ggField"
                value={ga4}
                onChange={(e) => {
                  setGa4(e.target.value)
                  setIncludeGa(true)
                }}
                placeholder="N° de propriété"
              />
            </div>
            <div className="ggAccess">
              <Gauge size={16} /> <strong>PageSpeed Insights</strong>
              <select
                className="ggField"
                disabled={!!busy}
                aria-label="Profil PageSpeed"
                value={device}
                onChange={(e) => setDevice(e.target.value as GoogleRequest['device'])}
              >
                <option value="mobile">Mobile</option>
                <option value="desktop">Bureau</option>
                <option value="both">Mobile et bureau</option>
              </select>
              <button className="ggBtn" disabled={!!busy} onClick={() => send({ action: 'key' })}>
                {state.apiKey ? <Check size={14} /> : <FileKey size={14} />}
                {state.apiKey ? 'Clé API chargée' : 'Clé API facultative'}
              </button>
              <span className="ggHint">{pages.length}/5 URL cochées</span>
            </div>
            <p className="ggHint">
              Coche les pages à mesurer dans le tableau. PageSpeed teste les pages HTML en 200 sans
              paramètres, au moment de la demande.
            </p>
            {(request.gsc || request.ga4 || pages.length > 0) && (
              <div className="ggPreview">
                <strong>Aperçu des demandes</strong>
                <p>{googlePreview(data, request, state.credential === 'service', state.apiKey)}</p>
              </div>
            )}
            <div className="ggActions">
              {busy === 'run' ? (
                <button className="ggBtn" onClick={() => send({ action: 'cancel' })}>
                  Arrêter la série
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={disabled}
                  onClick={() => send({ action: 'run', request })}
                >
                  Vérifier et envoyer…
                </button>
              )}
              <span className="ggHint">
                {needAuth
                  ? 'Importe un accès pour les sources cochées.'
                  : busy === 'run'
                    ? 'Demande en cours…'
                    : 'Une confirmation est requise avant tout envoi.'}
              </span>
            </div>
          </>
        )}
      </div>
      {!!error && (
        <p role="alert" className="ggError">
          {error}
        </p>
      )}
      {!error && !busy && state.message && (
        <p className="ggMessage" role="status">
          {state.message}
        </p>
      )}
      {!!report.errors.length && (
        <div role="alert" className="ggError">
          {report.errors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
        </div>
      )}
      {hasData && (
        <div className="ggStats">
          <div>
            <span>Clics</span>
            <strong>{number(metrics.clicks)}</strong>
            <small>Search Console</small>
          </div>
          <div>
            <span>Impressions</span>
            <strong>{number(metrics.impressions)}</strong>
            <small>{metrics.searchPages} URL rapprochées</small>
          </div>
          <div>
            <span>Sessions max. par URL</span>
            <strong>{number(metrics.bestSessions?.sessions)}</strong>
            <small>GA4 · {metrics.gaPages} URL</small>
          </div>
          <div>
            <span>
              {metrics.slowDesktop && !metrics.slowMobile
                ? 'Score bureau minimum'
                : 'Score mobile minimum'}
            </span>
            <strong>
              {number(metrics.slowMobile?.mobile?.score ?? metrics.slowDesktop?.desktop?.score)}
              <small> / 100</small>
            </strong>
            <small>PageSpeed · laboratoire</small>
          </div>
        </div>
      )}
      <div className="ggTools">
        <label className="search">
          <Search size={14} />
          <input
            aria-label="Rechercher une URL Google"
            type="search"
            placeholder="Rechercher une URL"
            value={search}
            onChange={(e) => {
              setPage(0)
              setSearch(e.target.value)
            }}
          />
        </label>
        <span className="ggHint">{format(visible.length)} URL</span>
        {!demo && (
          <button
            className="ggBtn"
            aria-pressed={filters}
            onClick={() => {
              setFilters(!filters)
              setPage(0)
            }}
          >
            Sélection ({pages.length})
          </button>
        )}
        <button className="ggBtn" aria-pressed={showLab} onClick={() => setShowLab(!showLab)}>
          <Gauge size={14} />
          Détail PageSpeed
        </button>
        {total > 1 && (
          <div className="ggActions">
            <button
              aria-label="URL précédentes"
              disabled={!current}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            {current + 1}/{total}
            <button
              aria-label="URL suivantes"
              disabled={current >= total - 1}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      <div className="ggScroll">
        <table aria-label="Mesures Google par URL">
          <thead>
            <tr>
              <th>Page du crawl</th>
              <th>HTTP</th>
              {(Object.keys(columns) as SortKey[]).map((key) => (
                <th key={key} aria-sort={sort !== key ? 'none' : desc ? 'descending' : 'ascending'}>
                  <button
                    onClick={() => {
                      setPage(0)
                      setSort(key)
                      setDesc(sort === key ? !desc : key !== 'position')
                    }}
                  >
                    {columns[key]}
                    {sort === key && (desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.slice(current * size, (current + 1) * size).map((row) => (
              <GoogleLine
                key={row.page}
                row={row}
                inspect={inspect}
                demo={demo}
                showLab={showLab}
                checked={pages.includes(row.page)}
                disabled={
                  !!busy ||
                  (!pages.includes(row.page) && pages.length >= 5) ||
                  !eligiblePage(data.pages[row.page], data.seed)
                }
                select={() =>
                  setPages(
                    pages.includes(row.page)
                      ? pages.filter((n) => n !== row.page)
                      : [...pages, row.page],
                  )
                }
              />
            ))}
          </tbody>
        </table>
        {!visible.length && <p className="ggMessage">Aucune URL ne correspond à cette sélection.</p>}
      </div>
      <div className="ggNotes">
        <Coverage name="Search Console" source={report.gsc} />
        <Coverage name="GA4" source={report.ga4} />
        <p>
          <Info size={13} /> Un tiret indique une mesure absente. La position est une moyenne. Une
          session peut concerner plusieurs pages. Les scores PageSpeed sont sur 100. Un astérisque
          indique une URL finale différente.
        </p>
        <p>
          Les exports excluent les paramètres d’URL et les identifiants de propriété. Les chemins
          restent visibles.
        </p>
      </div>
    </div>
  )
}

function GoogleLine({
  row,
  inspect,
  demo,
  showLab,
  checked,
  disabled,
  select,
}: {
  row: GoogleRow
  inspect: Props['inspect']
  demo: boolean
  showLab: boolean
  checked: boolean
  disabled: boolean
  select: () => void
}) {
  const address = short(row.url)
  return (
    <>
      <tr>
        <td>
          <div className="ggUrl">
            {!demo && (
              <input
                type="checkbox"
                aria-label={'Mesurer ' + address}
                checked={checked}
                disabled={disabled}
                onChange={select}
              />
            )}
            <button
              aria-label={'Inspecter ' + address}
              title={row.url}
              onClick={() => inspect(row.url)}
            >
              <span>{address}</span>
            </button>
          </div>
        </td>
        <td>{row.status ?? '—'}</td>
        <td>{number(row.clicks)}</td>
        <td>{number(row.impressions)}</td>
        <td>{number(row.position)}</td>
        <td>{number(row.sessions)}</td>
        <td>
          <Score lab={row.mobile} />
        </td>
        <td>
          <Score lab={row.desktop} />
        </td>
      </tr>
      {showLab && (row.mobile || row.desktop) && (
        <tr>
          <td className="ggLab" colSpan={8}>
            {row.mobile && <p>Mobile · {labInfo(row.mobile)}</p>}
            {row.desktop && <p>Bureau · {labInfo(row.desktop)}</p>}
          </td>
        </tr>
      )}
    </>
  )
}

export function GooglePanel(props: Props) {
  const { data, id } = props
  if (standalone(data))
    return (
      <div className="googlePanel">
        <div className="ggTop">
          <h1>Mesures Google</h1>
        </div>
        <p className="ggHint">
          Google mesure seulement les sites en ligne. Cet audit porte sur {data.server?.origin}, sans
          adresse publique connue. Saisis celle du site, choisis ce serveur dans les options du crawl,
          puis relance.
        </p>
      </div>
    )
  return <GoogleContent key={id} {...props} />
}
