import { useEffect, useRef, useState } from 'react'
import { Check, Download, FileKey, FlaskConical, Info, Plus, Trash2 } from 'lucide-react'
import {
  eligiblePage,
  googlePeriod,
  googlePreview,
  inspectable,
  isDemo,
  mostSpeed,
  periodProblem,
} from '../src/google.ts'
import type {
  GoogleBridge,
  GoogleCommand,
  GoogleRequest,
  GoogleSource,
  GoogleState,
  GoogleView,
} from '../src/google-types.ts'
import { standalone } from '../src/technical-server.ts'
import type { Crawl } from '../src/types.ts'
import { GoogleResults } from './google-table.tsx'
import { useDraft } from './use-draft.ts'
import { useEscapeHold } from './use-escape.ts'
import './google.css'

type Props = { data: Crawl; id: number; inspect: (url: string) => void }
const day = (date: string) =>
  new Date(date + 'T12:00Z').toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
function Coverage({ name, source }: { name: string; source?: GoogleSource }) {
  if (!source) return null
  return (
    <div>
      <strong>{name}</strong> · {source.matched} URL rapprochées sur{' '}
      {source.received.toLocaleString('fr-FR')} reçues · {day(source.start)} – {day(source.end)}
    </div>
  )
}

function GoogleContent({ data, id, inspect }: Props) {
  const home = new URL(data.seed).origin + '/'
  const [state, setState] = useState<GoogleState>()
  const running = useRef(false)
  const form = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<GoogleCommand['action']>()
  const [period, setPeriod] = useDraft(id, 'google.period', googlePeriod)
  const [view, setView] = useDraft<GoogleView>(id, 'google.view', 'pages')
  const [picked, setPicked] = useDraft<string[]>(id, 'google.pages', [])
  const [device, setDevice] = useDraft<GoogleRequest['device']>(id, 'google.device', 'mobile')
  const [gsc, setGsc] = useDraft(id, 'google.gsc', home)
  const [ga4, setGa4] = useDraft(id, 'google.ga4', '')
  const [includeSearch, setIncludeSearch] = useDraft(id, 'google.search', false)
  const [includeGa, setIncludeGa] = useDraft(id, 'google.analytics', false)
  const [includeSpeed, setIncludeSpeed] = useDraft<boolean | undefined>(id, 'google.speed', undefined)
  const [includeIndex, setIncludeIndex] = useDraft<boolean | undefined>(id, 'google.index', undefined)
  const [filled, setFilled] = useDraft(id, 'google.filled', false)
  // Une fois les mesures reçues, le tableau prend la place du formulaire.
  const [folded, setFolded] = useDraft(id, 'google.folded', false)
  const [reached, setReached] = useState(0)
  const demo = isDemo(data)
  const report = state?.report
  const bridge: GoogleBridge = window.sillage
  function fail(error: unknown) {
    setError(String(error).split('Error: ').pop() || 'Impossible de récupérer les mesures.')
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
  useEffect(() => {
    if (reached) form.current?.focus()
  }, [reached])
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
      if (command.action === 'run' && next.message === 'Mesures reçues.') {
        const { stats, ga4, inspect, speed } = command.request
        setFolded(true)
        setPicked([])
        if (!stats && !ga4 && inspect.length + speed.length) setView('health')
      }
      if (command.action === 'clear') {
        setIncludeSearch(false)
        setIncludeGa(false)
        setIncludeSpeed(undefined)
        setIncludeIndex(undefined)
        setGa4('')
        setPicked([])
        setGsc(home)
        setView('pages')
        setFolded(false)
      }
    } catch (e) {
      fail(e)
    } finally {
      running.current = false
      setBusy(undefined)
    }
  }
  if (!state || !report) return <div role="status">{error || 'Chargement des mesures…'}</div>
  const received =
    !!report.gsc ||
    !!report.ga4 ||
    [...report.rows, ...report.outside].some((row) => row.index || row.mobile || row.desktop)

  const property = gsc.trim()
  const rows = new Map([...report.rows, ...report.outside].map((row) => [row.url, row]))
  const pages = picked.flatMap((url) => rows.get(url) ?? [])
  const canIndex = pages.filter((row) => inspectable(row.url, property)).map((row) => row.page)
  const canSpeed = pages
    .filter((row) => row.page >= 0 && eligiblePage(data.pages[row.page], data.seed))
    .map((row) => row.page)
  // Sans choix de la personne, l’indexation attend un accès et la vitesse reste à cinq pages.
  const index = includeIndex ?? state.credential !== 'none'
  const timed = includeSpeed ?? canSpeed.length <= mostSpeed
  const inspected = index ? canIndex : []
  const speed = timed ? canSpeed : []
  const stats = demo || includeSearch
  const request: GoogleRequest = {
    ...period,
    gsc: stats || inspected.length ? property : '',
    stats,
    inspect: inspected,
    ga4: includeGa ? ga4.trim() : '',
    speed,
    device,
  }
  const requested = stats || !!inspected.length || includeGa || !!speed.length
  const tooMany = `PageSpeed mesure ${mostSpeed} pages au plus par demande. Décoches-en ${canSpeed.length - mostSpeed}, ou demande seulement l’indexation.`
  const wrongPeriod = periodProblem(period, stats)
  const obstacle =
    wrongPeriod ??
    (!requested
      ? canSpeed.length > mostSpeed
        ? tooMany
        : 'Coche une source, ou des pages dans le tableau.'
      : !demo && state.credential === 'none' && (request.gsc || includeGa)
        ? 'Importe un accès pour les sources cochées.'
        : (stats && !property) || (includeGa && !request.ga4)
          ? 'Indique la propriété de chaque source cochée.'
          : speed.length > mostSpeed
            ? tooMany
            : '')
  const run = () => send({ action: 'run', request })
  function unfold() {
    setFolded(false)
    // Ce message répondait à la demande d’avant.
    setState((last) => last && { ...last, message: undefined })
  }
  const dates = (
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
      {demo ? (
        <button className="ggBtn" onClick={run} disabled={!!busy || !!obstacle}>
          Actualiser la démo
        </button>
      ) : (
        <span className="ggHint">La période concerne Search Console et GA4.</span>
      )}
    </div>
  )
  const check = (label: string, checked: boolean, change: (checked: boolean) => void) => (
    <label>
      <input
        disabled={!!busy}
        type="checkbox"
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
      {label}
    </label>
  )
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
          {folded && (
            <button className="ggBtn" disabled={!!busy} onClick={unfold}>
              <Plus size={14} />
              Nouvelle demande
            </button>
          )}
          <button
            className="ggBtn"
            aria-label="Exporter ce tableau en CSV"
            title="Le tableau affiché, sans paramètres d’URL"
            disabled={!received || !!busy}
            onClick={() => send({ action: 'export', format: 'csv', view })}
          >
            <Download size={14} />
            CSV
          </button>
          <button
            className="ggBtn"
            aria-label="Exporter toutes les mesures en JSON"
            title="Toutes les mesures, sans paramètres d’URL"
            disabled={!received || !!busy}
            onClick={() => send({ action: 'export', format: 'json' })}
          >
            <Download size={14} />
            JSON
          </button>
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
      {demo && dates}
      {!demo && !folded && (
        <div className="ggControls" ref={form} tabIndex={-1} aria-label="Demande à Google" role="group">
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
            {check('Search Console', includeSearch, setIncludeSearch)}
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
            {check('GA4', includeGa, setIncludeGa)}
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
          {dates}
          {pages.length ? (
            <div className="ggAccess">
              <strong>
                {pages.length} page{pages.length > 1 ? 's cochées' : ' cochée'}
              </strong>
              {check('Indexation, avec Search Console', index, setIncludeIndex)}
              {check('Vitesse, avec PageSpeed', timed, setIncludeSpeed)}
              <select
                className="ggField"
                disabled={!!busy || !timed}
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
            </div>
          ) : (
            <p className="ggHint">
              Coche des pages dans un tableau pour demander à Google si elles sont indexées, ou leur
              vitesse. PageSpeed fonctionne sans compte.
            </p>
          )}
          {requested && !wrongPeriod && (
            <div className="ggPreview" role="region" aria-label="Aperçu des demandes" tabIndex={0}>
              <strong>Aperçu des demandes</strong>
              <p>
                {googlePreview({
                  data,
                  report,
                  request,
                  service: state.credential === 'service',
                  key: state.apiKey,
                })}
              </p>
            </div>
          )}
          <div className="ggActions">
            {busy === 'run' ? (
              <button className="ggBtn" onClick={() => send({ action: 'cancel' })}>
                Arrêter la série
              </button>
            ) : (
              <button className="primary" disabled={!!busy || !!obstacle} onClick={run}>
                Vérifier et envoyer…
              </button>
            )}
            <span className="ggHint">
              {busy === 'run'
                ? 'Demande en cours…'
                : obstacle || 'Une confirmation est requise avant tout envoi.'}
            </span>
          </div>
        </div>
      )}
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
      <GoogleResults
        {...{ data, report, received, view, setView, inspect, property }}
        busy={!!busy}
        picked={demo ? undefined : picked}
        pick={setPicked}
        measure={() => {
          // Relire les statistiques n’apprendrait rien de plus sur ces pages.
          if (report.gsc) setIncludeSearch(false)
          if (report.ga4) setIncludeGa(false)
          unfold()
          setReached(reached + 1)
        }}
      />
      <div className="ggNotes">
        <Coverage name="Search Console" source={report.gsc} />
        <Coverage name="GA4" source={report.ga4} />
        <p>
          <Info size={13} /> Un tiret indique une mesure absente, un zéro une mesure reçue. La position
          est une moyenne. Une session peut concerner plusieurs pages. Google tait les requêtes trop
          rares.
        </p>
        <p>
          Les exports excluent les paramètres d’URL et les identifiants de propriété. Les chemins et les
          requêtes restent visibles.
        </p>
      </div>
    </div>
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
