import { ModelMenu, ModelTrigger, useModelPicker } from './model-picker.tsx'
import { SessionHelp, useSessions } from './sessions.tsx'
import { ChatMarkdown, CopyText } from './markdown.tsx'
import { extendedEffort } from '../src/model-options.ts'
import { agentNames as agents } from '../src/session.ts'
import { Workspace, type Tool } from './workspace.tsx'
import { PanelsTopLeft, Sun, Moon } from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Search,
  Play,
  Square,
  ChevronDown,
  ChevronRight,
  ArrowUp,
  ArrowUpRight,
  ArrowDownToLine,
  PanelRight,
  Globe2,
  Server,
  Trash2,
  RotateCw,
  X,
  Sparkles,
  Link2Off,
  Link2,
  CornerDownRight,
  AlertCircle,
  ShieldCheck,
  Layers3,
  CircleCheck,
  History,
  MessagesSquare,
  FlaskConical,
  Bot,
  LoaderCircle,
  ArrowRight,
  SlidersHorizontal,
  ArrowRightLeft,
  MousePointer2,
  FileSearch,
  GitCompareArrows,
  ListChecks,
  Network,
  Settings2,
  Pause,
  ChevronLeft,
  Route,
  Copy,
  ListTree,
  TrendingUp,
  TriangleAlert,
} from 'lucide-react'
import {
  badges,
  choicesOf,
  ScanOptions,
  siteKeys,
  typed,
  untouched,
  without,
  type Choices,
  type Login,
  type SiteKey,
} from './scan-options.tsx'
import { MapScreen } from './map.tsx'
import type { Pending } from '../src/checkpoint.ts'
import { mapLabels, type MapTab } from '../src/insight-chat.ts'
import { ComparisonScreen } from './comparison.tsx'
import { SavedAudits } from './history.tsx'
import { PageProblems } from './page-problems.tsx'
import { useTriage } from './use-triage.ts'
import { checkByFilter, type Focus, type ChatReply } from '../src/comparison-chat.ts'
import type { Track } from '../src/evolution-chat.ts'
import { failure as problemOf, partialReasons } from '../src/coverage.ts'
import { alertTitle } from '../src/outcome.ts'
import { opening } from '../src/reference.ts'
import { entries as lines, listLimit, readScope, scopeNotes } from '../src/scope.ts'
import { accessNotes, servedBy } from '../src/technical-server.ts'
import { mapping, typedUrl } from '../src/urls.ts'
import { agentVisits } from '../src/agents.ts'
import { audit, labels, keys, type Filter } from '../src/audit.ts'
import type { Entry } from '../src/history.ts'
import type { Visit } from '../src/schedule.ts'
import type { Page } from '../src/types.ts'
import type { Mode, Snapshot, ChatFailure } from './bridge.ts'
import './ui.css'
import './chat-menu.css'
import './markdown.css'

const api = window.sillage
function initialTheme() {
  try {
    return localStorage.getItem('sillage.theme') === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}
document.documentElement.dataset.theme = initialTheme()
const questions = [
  'Quelles pages pointent vers des 404 ?',
  'Quels liens vers des 404 sont nouveaux ?',
  'Y a-t-il des contenus dupliqués ?',
  'Quelles URL sont en noindex ?',
  'Qu’est-ce qui a changé ?',
]
const glyphs = [Link2Off, GitCompareArrows, Copy, FileSearch, TrendingUp]
type Message = ChatReply & { question: string; mode: Mode; generation?: string }
function errorText(e: unknown) {
  return (
    String(e)
      .split('Error: ')
      .pop()
      ?.replace('AbortError: The operation was aborted', 'Opération annulée.') || 'Erreur.'
  )
}
/** Ce qui vient d’arriver de Sillage classique. */
function imported(audits: number, plans: number, sites: number) {
  const copied = [
    audits > 0 && (audits > 1 ? `${audits} audits importés.` : 'Un audit importé.'),
    plans > 0 &&
      (plans > 1 ? `${plans} visites planifiées copiées` : 'Une visite planifiée copiée') +
        ', en pause dans Outils → Planification.',
    sites > 0 && (sites > 1 ? `Tri de ${sites} sites copié.` : 'Tri d’un site copié.'),
  ].filter(Boolean)
  return copied.join(' ') || 'Rien de nouveau à importer.'
}
/** Le site attend un mot de passe, ou refuse celui qu’il vient de recevoir. */
const isLocked = (message: string) => /\(HTTP 401\)/.test(message)
const pretty = (url: string) => {
  const u = new URL(url)
  try {
    return decodeURI(u.pathname + u.search)
  } catch {
    return u.pathname + u.search
  }
}
function Badge({ p }: { p: Page }) {
  const status = p.status
  const cls = !status ? 'gray' : status >= 400 ? 'red' : status >= 300 ? 'amber' : 'green'
  return (
    <span className={'badge ' + cls}>{status ?? (p.error === 'robots' ? 'Bloquée' : 'Échec')}</span>
  )
}

function PageLinks({
  title,
  urls,
  pages,
  inspect,
}: {
  title: string
  urls: string[]
  pages: Map<string, Page>
  inspect: (p: Page) => void
}) {
  const [cursor, setCursor] = useState(0)
  return (
    <div>
      <h3>
        {title} · {urls.length}
      </h3>
      {urls.slice(cursor, cursor + 50).map((url) => {
        const target = pages.get(url)
        return (
          <button
            className="target"
            key={url}
            disabled={!target}
            onClick={() => target && inspect(target)}
          >
            <Link2 size={14} />
            <span>{pretty(url)}</span>
            {target ? <Badge p={target} /> : <small>Non explorée</small>}
          </button>
        )
      })}
      {urls.length > 50 && (
        <footer>
          <button disabled={cursor === 0} onClick={() => setCursor(cursor - 50)}>
            Précédent
          </button>
          {cursor + 1}–{Math.min(cursor + 50, urls.length)}
          <button disabled={cursor + 50 >= urls.length} onClick={() => setCursor(cursor + 50)}>
            Suivant
          </button>
        </footer>
      )}
    </div>
  )
}
function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const sorting = useTriage(snapshot)
  const [entries, setEntries] = useState<Entry[]>([])
  // Un agent ajoute ses visites depuis un autre processus. La lecture commencée en dernier l’emporte.
  const reading = useRef(0)
  async function refresh(list = api.list()) {
    const turn = ++reading.current
    const items = await list
    if (turn === reading.current)
      setEntries((shown) => (JSON.stringify(shown) === JSON.stringify(items) ? shown : items))
    return items
  }
  const [address, setAddress] = useState('')
  const [limit, setLimit] = useState(20)
  /** turn change à chaque demande. Elle ramène au bon onglet, même si elle est la même. */
  const [tools, setTools] = useState<Tool & { turn: number }>()
  const openTool = (tool: Tool) => setTools((open) => ({ ...tool, turn: (open?.turn ?? 0) + 1 }))
  const [visits, setVisits] = useState<Visit[]>([])
  const planned = visits.find((visit) => visit.state === 'running')
  // Une visite en cours dira elle-même où en est le site.
  const alerts = visits
    .filter(({ alert, state }) => alert && state !== 'running')
    .sort((x, y) => (y.last ?? 0) - (x.last ?? 0))
  const session = useSessions()
  const { mode, model } = session
  const [theme, setTheme] = useState(initialTheme)
  const [failure, setFailure] = useState<ChatFailure & { mode: Mode }>()
  function switchTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    setTheme(next)
    try {
      localStorage.setItem('sillage.theme', next)
    } catch {
      /* Memory only. */
    }
  }
  const picker = useModelPicker(mode)
  const [evidence, setEvidence] = useState<ChatReply['evidence']>()
  const [map, setMap] = useState<{ tab: MapTab; url?: string }>()
  const [paused, setPaused] = useState<Pending | null>(null)
  const [config, setConfig] = useState<Choices>({ javascript: false, scope: {} })
  // Réglages repris d’un audit, et son site. Avec une autre adresse, ils ne servent plus.
  const [inherited, setInherited] = useState<{ origin: string; keys: readonly SiteKey[] }>()
  const elsewhere = inherited && URL.parse(typedUrl(address))?.origin !== inherited.origin
  const choices = elsewhere ? without(config, inherited.keys) : config
  const { server } = choices
  const [login, setLogin] = useState<Login>()
  const secret = (origin?: string, access = login) =>
    access?.password && access.origin === origin ? access.user + ':' + access.password : undefined
  const contacted = URL.parse(server ?? typedUrl(address))?.origin
  const marks = badges(choices, !!secret(contacted))
  const waiting = paused?.server?.origin ?? (paused ? new URL(paused.seed).origin : undefined)
  const [settings, setSettings] = useState<boolean | 'login'>(false)
  const [cursor, setCursor] = useState(0)
  const size = 100
  const [busy, setBusy] = useState<'scan' | 'ask' | 'import' | null>(null)
  const [progress, setProgress] = useState({ total: 0, url: '' })
  const [notice, setNotice] = useState('')
  const [panel, setPanel] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [term, setTerm] = useState('')
  const [selected, setSelected] = useState<Page>()
  const [question, setQuestion] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [options, setOptions] = useState(false)
  const [comparison, setComparison] = useState<Focus>()
  // Un écran remplace toute la fenêtre. À sa fermeture, le clavier revient au bouton qui l’ouvre.
  const screen = tools ? 'tools' : map ? 'map' : comparison && 'comparison'
  const left = useRef(screen)
  useEffect(() => {
    if (screen) left.current = screen
  }, [screen])
  const input = useRef<HTMLInputElement>(null)
  const chat = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setFailure(undefined)
  }, [session.choice, picker.saved, model])
  const alternative =
    failure && ['quota', 'billing', 'rate_limit', 'unavailable', 'access'].includes(failure.kind)
      ? session.sessions.find((s) => s.id !== failure.mode && s.connected)?.id
      : undefined
  const data = snapshot?.data
  const results = useMemo(() => data && audit(data), [data])
  const pages = useMemo(() => new Map(data?.pages.map((p) => [p.url, p])), [data])
  const match = useMemo(() => {
    const q = term.trim().toLowerCase()
    const rows = evidence
      ? evidence.urls.flatMap((url) => pages.get(url) ?? [])
      : (results?.groups[filter] ?? [])
    return q ? rows.filter((p) => (p.url + ' ' + p.title).toLowerCase().includes(q)) : rows
  }, [term, results, filter, evidence, pages])
  function view(f: Filter, subset?: ChatReply['evidence']) {
    setEvidence(subset)
    setCursor(0)
    setTerm('')
    setSelected(undefined)
    setFilter(f)
    list.current?.scrollTo(0, 0)
  }
  // Le premier audit s’affiche un peu après la fenêtre. Il ne remplace rien de ce qui a été saisi ou
  // demandé entre-temps.
  const edited = useRef(false)
  const latest = useRef(0)
  function show(s: Snapshot, first = false) {
    latest.current++
    setSnapshot(s)
    if (first && edited.current) return
    setConfig(choicesOf(s))
    setInherited({ origin: new URL(s.data.seed).origin, keys: siteKeys })
    if (s.id && s.data.limit && !s.data.agent) setLimit(s.data.limit)
    setAddress(s.id ? s.data.seed : '')
    if (first) return
    view('all')
    setMessages([])
    setFailure(undefined)
    setOptions(false)
    setQuestion('')
    setNotice('')
  }
  /** Rend vrai si cet audit s’affiche. */
  async function load(id: number, first = false) {
    const turn = ++latest.current
    try {
      const next = await api.open(id)
      if (turn !== latest.current) return false
      show(next, first)
      return true
    } catch (e) {
      if (turn === latest.current) setNotice(errorText(e))
      return false
    }
  }
  function dismiss({ id }: Visit) {
    void api
      .schedule({ action: 'seen', id })
      .then(setVisits)
      .catch((e) => setNotice(errorText(e)))
  }
  /** Montrer ce qu’une alerte a trouvé. Une fois vue, elle disparaît. */
  async function consult(visit: Visit) {
    const pair = visit.alert?.pair
    try {
      // Affichée dès la fin de la visite, l’alerte peut précéder l’audit dans la liste.
      const items = await refresh()
      const kept = (wanted: number) => items.some(({ id }) => id === wanted)
      if (!pair || !kept(pair.a) || !kept(pair.b)) openTool({ module: 'planner' })
      else if (snapshot?.id === pair.b || (await load(pair.b))) openTool({ module: 'tracking', pair })
      else return
      dismiss(visit)
    } catch (e) {
      setNotice(errorText(e))
    }
  }
  async function importHistory() {
    if (busy || !api.importHistory) return
    setBusy('import')
    try {
      const copied = await api.importHistory()
      if (copied) {
        setNotice(imported(copied.audits, copied.plans, copied.sites))
        sorting.reload()
      }
    } catch (error) {
      setNotice(errorText(error))
    } finally {
      setBusy(null)
      void refresh().catch((e) => setNotice(errorText(e)))
    }
  }
  useEffect(() => {
    void api
      .pending()
      .then(setPaused)
      .catch((e) => setNotice(errorText(e)))
    void refresh()
      .then((items) => {
        // Un audit demandé entre-temps passe avant.
        if (!latest.current) void load(opening(items)?.id ?? 0, true)
      })
      .catch((e) => setNotice(errorText(e)))
    const onKey = (e: KeyboardEvent) => {
      // Dans un écran ouvert par-dessus, Échap y a déjà servi. La fiche reste pour le retour.
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setOptions(false)
        setSelected(undefined)
      }
      if (e.metaKey && e.key === 'l') {
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    // Un échec est déjà signalé au démarrage. La lecture suivante le corrige.
    const reread = () => void refresh().catch(() => {})
    const updated = () => {
      void api
        .schedule()
        .then(setVisits)
        .catch(() => {})
      reread()
    }
    const unsubscribe = api.onSchedule(updated)
    updated()
    // Seule Sillage Native reçoit les visites des agents.
    const timer = api.native && setInterval(() => document.hidden || reread(), 5000)
    if (api.native) {
      window.addEventListener('focus', reread)
      document.addEventListener('visibilitychange', reread)
    }
    const off = api.progress((total, url) => setProgress({ total, url }))
    return () => {
      unsubscribe()
      off()
      clearInterval(timer)
      window.removeEventListener('focus', reread)
      document.removeEventListener('visibilitychange', reread)
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  useEffect(() => {
    const pane = chat.current
    if (!pane) return
    pane.scrollTop = pane.scrollHeight
    // Keep the beginning of a long answer in view, even on a short screen.
    const answer = pane.querySelector('.turn:last-child .aiHeading')
    if (answer) {
      const offset = answer.getBoundingClientRect().top - pane.getBoundingClientRect().top
      if (offset < 12) pane.scrollTop += offset - 12
    }
  }, [messages, busy, panel])
  async function start(resume = false, access = login) {
    if (busy) return
    if (!resume && paused) {
      setNotice(
        `${paused.outdated ? 'Supprime' : 'Reprends ou supprime'} le crawl en pause avant une nouvelle visite.`,
      )
      return
    }
    const value = (resume ? paused?.seed : address)?.trim()
    if (!value) {
      input.current?.focus()
      setNotice('Saisis l’adresse du site ou du serveur à explorer.')
      return
    }
    const seed = typedUrl(value)
    const xml = choices.sitemap ? URL.parse(choices.sitemap, seed) : undefined
    const origins = [seed, server].map((url) => url && URL.parse(url)?.origin)
    if (!resume && choices.sitemap && (!xml || !origins.includes(xml.origin))) {
      setNotice('Le sitemap doit avoir la même origine que le site. Vérifie les options du crawl.')
      return
    }
    let scope: ReturnType<typeof readScope>
    try {
      if (!resume) scope = readScope(choices.scope, seed, server)
    } catch (e) {
      setNotice(errorText(e))
      return
    }
    if (resume && paused) {
      setLimit(paused.limit)
      setAddress(paused.seed)
      const { javascript, sitemap, resources, external, mobile, server, scope } = paused
      const served = servedBy(paused.seed, server?.origin)
      const same = { javascript, sitemap, resources, external, mobile, scope: typed(scope) }
      setConfig({ ...same, server: served && server?.origin })
      setInherited({ origin: new URL(paused.seed).origin, keys: siteKeys })
    }
    edited.current = true
    setBusy('scan')
    setProgress(
      resume && paused
        ? { total: paused.total, url: paused.server?.origin ?? seed }
        : { total: 0, url: server ?? seed },
    )
    setNotice('')
    setSelected(undefined)
    try {
      const next = resume
        ? await api.resume(secret(waiting, access))
        : await api.scan(seed, limit, {
            ...choices,
            sitemap: xml?.href,
            scope,
            login: secret(contacted, access),
          })
      show(next)
      setNotice(problemOf(next.data) ?? '')
      await refresh()
    } catch (e) {
      const problem = errorText(e)
      // Refusé, le mot de passe est à ressaisir. L’identifiant reste.
      if (isLocked(problem)) setLogin(access && { ...access, password: '' })
      setNotice(problem === 'Crawl suspendu.' ? '' : problem)
    } finally {
      try {
        setPaused(await api.pending())
      } catch (e) {
        setNotice(errorText(e))
      }
      setBusy(null)
    }
  }
  function toggleMenu() {
    if (!options) {
      void session.refresh()
      if (mode === 'ollama') void session.refreshModels()
    }
    setOptions(!options)
  }
  async function ask(raw: string, localOnly = false) {
    const target = localOnly ? 'local' : mode
    const q = raw.trim()
    if (!q || !snapshot || busy) return
    if (!localOnly && (picker.problem || (mode === 'ollama' && !model))) return
    setBusy('ask')
    setFailure(undefined)
    setQuestion('')
    setOptions(false)
    try {
      const item = await api.ask(
        snapshot.id,
        q,
        target,
        target === 'ollama' ? model : localOnly ? '' : picker.options.model,
        localOnly ? '' : picker.options.effort,
        sorting.triage,
      )
      if ('failure' in item) {
        setQuestion(q)
        if (item.failure.kind !== 'cancelled') {
          setFailure({ ...item.failure, mode: target })
          if (item.failure.kind === 'auth') void session.refresh()
        }
        return
      }
      setMessages((items) => [
        ...items,
        {
          ...item,
          question: q,
          mode: target,
          generation: picker.provider ? picker.caption : mode === 'ollama' ? model : undefined,
        },
      ])
      if (!item.focus && !item.map && !item.track) view(item.filter, item.evidence)
    } catch (e) {
      setQuestion(q)
      setFailure({ mode: target, kind: 'unknown', message: errorText(e) })
    } finally {
      setBusy(null)
    }
  }
  async function remove(id: number) {
    try {
      const after = await api.remove(id)
      if (id === snapshot?.id && !after.some((e) => e.id === id)) await load(opening(after)?.id ?? 0)
      await refresh()
    } catch (e) {
      setNotice(errorText(e))
    }
  }
  function follow({ part, baseline }: Track) {
    const pair = snapshot && baseline !== undefined ? { a: baseline, b: snapshot.id } : undefined
    openTool({ module: 'tracking', part, pair })
  }
  // Les visites d’agents en trop s’effacent, même celle qui est affichée. Une visite tout juste finie
  // manque aussi à la liste, mais aucune n’est plus récente.
  const erased =
    !!snapshot?.id &&
    !entries.some(({ id }) => id === snapshot.id) &&
    entries.some(({ id }) => id > snapshot.id)
  const filters = ['all', 'broken', 'redirects', 'noindex', 'robots', 'failed'] as const
  const column = (f: Filter) => (
    <button key={f} className={'navitem ' + (f === filter ? 'chosen' : '')} onClick={() => view(f)}>
      <span className={'dot ' + f} />
      <span>{labels[f]}</span>
      <b>{results?.groups[f].length ?? 0}</b>
    </button>
  )
  const count = data?.pages.length || 0
  const good = results?.groups.success.length || 0
  const metrics = [
    { label: 'URL recensées', n: count, icon: Layers3, style: 'teal', key: 'all' },
    { label: 'Succès 2xx', n: good, icon: CircleCheck, style: 'green', key: 'success' },
    {
      label: 'Redirections',
      n: results?.groups.redirects.length || 0,
      icon: ArrowRightLeft,
      style: 'amber',
      key: 'redirects',
    },
    {
      label: 'Erreurs HTTP',
      n: results?.groups.broken.length || 0,
      icon: AlertCircle,
      style: 'red',
      key: 'broken',
    },
  ] as const
  const domain = data ? new URL(data.seed).host : ''
  const served = data && servedBy(data.seed, data.server?.origin)
  const limits = data ? accessNotes(data) : []
  const notes = data ? scopeNotes(data) : []
  const items = match.slice(cursor, cursor + size)
  if (tools && snapshot)
    return (
      <Workspace
        key={tools.turn}
        initial={tools}
        snapshot={snapshot}
        entries={entries}
        sorting={sorting}
        close={() => setTools(undefined)}
        inspect={(url) => {
          setTools(undefined)
          setSelected(pages.get(url))
        }}
        open={(id) => {
          setTools(undefined)
          void load(id)
        }}
        consult={(visit) => void consult(visit)}
      />
    )
  if (map && data)
    return (
      <MapScreen
        data={data}
        id={snapshot.id}
        sorting={sorting}
        nativeReport={snapshot?.report}
        initial={map.tab}
        startUrl={map.url}
        close={() => setMap(undefined)}
        inspect={(url) => {
          setMap(undefined)
          setSelected(pages.get(url))
        }}
        measure={() => {
          setMap(undefined)
          openTool({ module: 'google' })
        }}
      />
    )
  if (comparison && snapshot)
    return (
      <ComparisonScreen
        active={snapshot}
        entries={entries}
        focus={comparison}
        close={() => setComparison(undefined)}
      />
    )
  return (
    <div className={'app ' + (panel ? '' : 'wide')}>
      {settings && (
        <ScanOptions
          choices={choices}
          address={address}
          login={login}
          locked={settings === 'login'}
          save={(next, access, site) => {
            edited.current = true
            setSettings(false)
            setConfig(next)
            setLogin(access)
            setAddress(address.trim() || site)
            // Un réglage choisi ici vaut pour toute adresse saisie. Les autres restent ceux de l’audit.
            setInherited(inherited && { ...inherited, keys: untouched(choices, next, inherited.keys) })
            const { length } = lines(next.scope.list ?? '')
            if (length) setLimit(Math.max(limit, listLimit(length)))
            setNotice('')
          }}
          close={() => setSettings(false)}
        />
      )}
      <header>
        <div className="brand">
          <img src="./icon.svg" width="31" alt="" />
          Sillage
        </div>
        <form
          className="launch"
          onChange={() => (edited.current = true)}
          onSubmit={(e) => {
            e.preventDefault()
            void start()
          }}
        >
          <div className="urlinput">
            <Globe2 size={16} />
            <input
              ref={input}
              aria-label="Adresse du site"
              value={address}
              disabled={!!busy}
              spellCheck={false}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="votre-site.fr ou localhost:3000"
            />
            {server && (
              <span
                className="served"
                role="group"
                aria-label={'Serveur ' + server}
                title={'Les pages sont demandées à ' + server}
              >
                <Server size={13} />
                <span>sur {URL.parse(server)?.host ?? server}</span>
                <button
                  type="button"
                  aria-label="Retirer le serveur"
                  title="Retirer le serveur et explorer le site en ligne"
                  disabled={!!busy}
                  onClick={() => setConfig({ ...config, server: undefined })}
                >
                  <X size={13} />
                </button>
              </span>
            )}
            <label className="limit">
              <select
                aria-label="Limite du crawl"
                disabled={!!busy}
                value={limit}
                onChange={(e) => setLimit(+e.target.value)}
              >
                {[...new Set([1, 10, 20, 50, 100, 500, 1000, 5000, 10000, limit])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString('fr-FR')} URL
                    </option>
                  ))}
              </select>
              <ChevronDown size={13} />
            </label>
          </div>
          <button
            type="button"
            className={'configure' + (marks.length ? ' on' : '')}
            aria-label="Options du crawl"
            title={
              'Options du crawl · ' + (marks.join(', ') || 'Pages, rendu, serveur et mot de passe')
            }
            disabled={!!busy}
            onClick={() => setSettings(true)}
          >
            <Settings2 size={17} />
            {marks.slice(0, 2).map((mark) => (
              <span key={mark}>{mark}</span>
            ))}
            {marks.length > 2 && <span>+{marks.length - 2}</span>}
          </button>
          {busy === 'scan' ? (
            <button className="primary" type="button" onClick={() => api.stop()}>
              <Pause size={13} />
              Suspendre
            </button>
          ) : (
            <button className="primary" disabled={!!busy}>
              <Play size={13} fill="currentColor" />
              Lancer le crawl
            </button>
          )}
        </form>
        <button
          className="compareLink"
          autoFocus={left.current === 'map'}
          disabled={!!busy || !data}
          onClick={() => setMap({ tab: 'graph' })}
        >
          <Network size={16} /> Maillage
        </button>
        <button
          className="compareLink"
          autoFocus={left.current === 'comparison'}
          disabled={!!busy || !snapshot}
          onClick={() => setComparison({ check: 'links404' })}
        >
          <GitCompareArrows size={16} /> Comparer
        </button>
        <button
          className="compareLink"
          autoFocus={left.current === 'tools'}
          disabled={!!busy || !snapshot}
          onClick={() => openTool({ module: 'geo' })}
        >
          <PanelsTopLeft size={16} /> Outils
        </button>
        <button
          className="toolbar"
          title={theme === 'dark' ? 'Activer le thème clair' : 'Activer le thème sombre'}
          aria-label={theme === 'dark' ? 'Activer le thème clair' : 'Activer le thème sombre'}
          onClick={switchTheme}
        >
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
        <button
          className="toolbar"
          title="Afficher ou masquer le chat"
          aria-label="Afficher ou masquer le chat"
          onClick={() => setPanel(!panel)}
        >
          <PanelRight size={19} />
        </button>
      </header>
      <aside className="nav">
        <div className="navscroll">
          <h4>Exploration</h4>
          {filters.map(column)}
          <h4>Contenu</h4>
          {(['title', 'description', 'h1', 'duplicate', 'canonical'] as Filter[]).map(column)}
          <h4>Analyse du site</h4>
          {(
            [
              ['links', 'Liens à ajouter', Link2],
              ['chains', 'Chaînes et boucles', Route],
              ['duplicates', 'Contenus dupliqués', Copy],
              ['sitemap', 'Sitemap', ListTree],
            ] as const
          ).map(([tab, label, Icon]) => (
            <button
              className="navitem"
              key={tab}
              disabled={!!busy || !data}
              onClick={() => setMap({ tab })}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
          <h4>
            <History size={13} />
            Historique
          </h4>
          <button
            className={'navitem ' + (snapshot?.id === 0 ? 'chosen' : '')}
            disabled={!!busy}
            onClick={() => load(0)}
          >
            <FlaskConical size={15} />
            Démonstration
          </button>
          {api.importHistory && (
            <button
              className="navitem"
              disabled={!!busy}
              onClick={importHistory}
              title="Copier les audits, les visites planifiées et le tri de Sillage classique, sans modifier les originaux"
            >
              <ArrowDownToLine size={15} />
              {busy === 'import' ? 'Import en cours…' : 'Importer les audits'}
            </button>
          )}
          <SavedAudits
            entries={entries}
            current={snapshot?.id}
            busy={!!busy}
            open={(id) => void load(id)}
            remove={(id) => void remove(id)}
          />
        </div>
        <div className="local">
          <ShieldCheck size={16} />
          {api.native ? 'Rust · Bêta locale' : 'Stockage local'}
        </div>
      </aside>
      <main>
        {planned && (
          <div className="notice" role="status">
            <LoaderCircle className="spin" size={16} />
            <strong>
              {planned.read ?? 0} / {planned.limit}
            </strong>
            <span>Visite planifiée de {new URL(planned.seed).host}</span>
            <button
              className="reply"
              disabled={!snapshot}
              onClick={() => openTool({ module: 'planner' })}
            >
              Voir
            </button>
          </div>
        )}
        {alerts.slice(0, 1).map((visit) => (
          <div key={visit.id} className="notice warn" role="status">
            <TriangleAlert size={16} />
            <strong>{alertTitle(visit)}</strong>
            <span title={visit.alert?.text}>
              {[
                visit.alert?.text,
                visit.alert?.pair && visit.state === 'failed' && 'Dernière visite en échec',
                alerts.length > 1 && 'Autres alertes · ' + (alerts.length - 1),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <button
              className="reply"
              disabled={!!busy || !snapshot}
              onClick={() => void consult(visit)}
            >
              Voir
            </button>
            <button aria-label="Fermer l’alerte" onClick={() => dismiss(visit)}>
              <X size={15} />
            </button>
          </div>
        ))}
        {busy === 'scan' && (
          <div className="notice" role="status">
            <LoaderCircle className="spin" size={16} />
            <strong>
              {progress.total} / {limit}
            </strong>
            <span>{progress.url}</span>
          </div>
        )}
        {paused && busy !== 'scan' && (
          <div className="notice paused" role="status">
            <Pause size={15} />
            <span title={paused.seed}>
              {paused.outdated
                ? `Le crawl en pause de ${new URL(paused.seed).host} vient d’une autre version de Sillage. Il ne peut pas reprendre.`
                : [
                    'En pause',
                    `${paused.total} / ${paused.limit} URL`,
                    [new URL(paused.seed).host, servedBy(paused.seed, paused.server?.origin)]
                      .filter(Boolean)
                      .join(' sur '),
                    badges(paused).join(', '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
            {!paused.outdated &&
              (paused.login && !secret(waiting) ? (
                <form
                  title={'Envoyés seulement à ' + waiting}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const [user, password] = new FormData(e.currentTarget).values()
                    const access = { origin: waiting!, user: String(user), password: String(password) }
                    setLogin(access)
                    void start(true, access)
                  }}
                >
                  <input
                    name="user"
                    aria-label="Identifiant"
                    placeholder="Identifiant"
                    defaultValue={login?.origin === waiting ? login?.user : ''}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={400}
                    pattern="[^:]+"
                    required
                  />
                  <input
                    name="password"
                    type="password"
                    aria-label="Mot de passe"
                    placeholder="Mot de passe"
                    autoComplete="off"
                    maxLength={400}
                    required
                  />
                  <button className="reply" disabled={!!busy}>
                    <Play size={13} /> Reprendre
                  </button>
                </form>
              ) : (
                <button className="reply" disabled={!!busy} onClick={() => void start(true)}>
                  <Play size={13} /> Reprendre
                </button>
              ))}
            <button
              className={paused.outdated && 'reply'}
              disabled={!!busy}
              aria-label="Supprimer la progression"
              onClick={() =>
                void api
                  .discard()
                  .then((ok) => {
                    if (ok) {
                      setPaused(null)
                      setNotice('')
                    }
                  })
                  .catch((e) => setNotice(errorText(e)))
              }
            >
              <Trash2 size={14} /> {paused.outdated && 'Supprimer'}
            </button>
          </div>
        )}
        {notice && (
          <div role="alert" className="notice warn">
            <AlertCircle size={16} />
            <span>{notice}</span>
            {isLocked(notice) && !paused?.login && (
              <button className="reply" onClick={() => setSettings('login')}>
                Indiquer le mot de passe
              </button>
            )}
            <button aria-label="Fermer" onClick={() => setNotice('')}>
              <X size={15} />
            </button>
          </div>
        )}
        <div className="heading">
          <div>
            <h1>{domain}</h1>
            {snapshot?.id === 0 && <span className="demo">Démo</span>}
            {data?.server && (
              <span className="demo">
                {data.server.network === 'local' ? 'Serveur local' : 'Préproduction'}
              </span>
            )}
          </div>
          <button
            className="export"
            disabled={!snapshot}
            onClick={() => snapshot && api.export(snapshot.id).catch((e) => setNotice(errorText(e)))}
          >
            <ArrowDownToLine size={15} />
            Exporter
          </button>
        </div>
        <div className="subtitle">
          {snapshot?.id === 0 ? 'Site fictif · Données de démonstration' : data?.seed}
          {served ? ' · Servi par ' + data?.server?.origin : ''}
          {data?.agent ? ' · Via ' + data.agent : ''}
          {data?.javascript ? ' · Rendu JavaScript' : ''}
          {data?.sitemap ? ' · Sitemap XML' : ''}
        </div>
        {notes.length > 0 && (
          <div className="subtitle" title={notes.join(' ')}>
            {notes.join(' ')}
          </div>
        )}
        {data?.truncated && (
          <div className="partialReasons">
            <AlertCircle size={13} />
            <span>Analyse partielle{partialReasons(data) ? ' · ' + partialReasons(data) : ''}</span>
          </div>
        )}
        {erased && (
          <div className="partialReasons">
            <AlertCircle size={13} />
            <span>
              Cet audit n’est plus dans l’historique. Sillage garde les {agentVisits} dernières visites
              d’agents. Ouvres-en un autre pour poser une question, le comparer ou l’exporter.
            </span>
          </div>
        )}
        {limits.length > 0 && (
          <div className="partialReasons">
            <AlertCircle size={13} />
            <span>{limits.join(' ')}</span>
          </div>
        )}
        <section className="metrics">
          {metrics.map((m) => (
            <button key={m.key} onClick={() => view(m.key)}>
              <span>
                <m.icon size={15} className={m.style} />
                {m.label}
              </span>
              <b>{m.n}</b>
            </button>
          ))}
        </section>
        <div className="tableTools">
          {evidence ? (
            <button
              className="selectionReset"
              onClick={() => view('all')}
              title="Retirer le filtre de la réponse"
            >
              <span>
                {evidence.label} · {evidence.urls.length}
              </span>
              <X size={14} />
            </button>
          ) : (
            <label className="selectfilter">
              <SlidersHorizontal size={15} />
              <select
                aria-label="Filtre"
                value={filter}
                onChange={(e) => view(e.target.value as Filter)}
              >
                {keys.map((f) => (
                  <option key={f} value={f}>
                    {labels[f]}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
          )}
          <label className="search">
            <Search size={15} />
            <input
              aria-label="Rechercher"
              type="search"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value)
                setCursor(0)
                list.current?.scrollTo(0, 0)
              }}
              placeholder="Rechercher une URL ou un titre"
            />
          </label>
        </div>
        <div ref={list} className="table">
          <div className="row cols">
            <span>Chemin</span>
            <span>Statut</span>
            <span>Titre de page</span>
            <span title="Profondeur">Prof.</span>
            <span />
          </div>
          {items.map((p) => (
            <button key={p.url} className="row" onClick={() => setSelected(p)}>
              <span title={p.url}>{pretty(p.url)}</span>
              <span>
                <Badge p={p} />
              </span>
              <span title={p.title}>{p.title || '—'}</span>
              <span>{p.depth}</span>
              <ChevronRight size={14} />
            </button>
          ))}
          {!items.length && (
            <div className="empty">
              <FileSearch size={24} />
              <p>Aucune URL pour cette sélection.</p>
              <button onClick={() => view('all')}>Réinitialiser les filtres</button>
            </div>
          )}
        </div>
        <footer>
          <span>
            {match.length} sur {count} URL
          </span>
          {match.length > size ? (
            <span className="paginate">
              <button
                aria-label="Page précédente"
                disabled={cursor === 0}
                onClick={() => {
                  setCursor(cursor - size)
                  list.current?.scrollTo(0, 0)
                }}
              >
                <ChevronLeft size={15} />
              </button>
              {cursor + 1}–{Math.min(cursor + size, match.length)}
              <button
                aria-label="Page suivante"
                disabled={cursor + size >= match.length}
                onClick={() => {
                  setCursor(cursor + size)
                  list.current?.scrollTo(0, 0)
                }}
              >
                <ChevronRight size={15} />
              </button>
            </span>
          ) : (
            <span>
              <MousePointer2 size={13} />
              Sélectionne une ligne pour voir ses liens
            </span>
          )}
        </footer>
        {selected && results && (
          <div className="veil" onClick={() => setSelected(undefined)}>
            <section
              key={selected.url}
              className="detail"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-label="Détail de la page"
            >
              <div className="detailHead">
                <Badge p={selected} />
                <button aria-label="Fermer la fiche" onClick={() => setSelected(undefined)}>
                  <X size={18} />
                </button>
              </div>
              <h2>{pretty(selected.url)}</h2>
              <p>{selected.url}</p>
              {served && data && (
                <p>
                  Servie par {mapping(new URL(data.seed).origin, data.server).address(selected.url)}
                </p>
              )}
              {selected.error && (
                <p>
                  {selected.error === 'robots'
                    ? 'Exploration interdite par robots.txt.'
                    : selected.error === 'render'
                      ? 'Rendu JavaScript incomplet. Essaie le HTML initial.'
                      : selected.error === 'tls'
                        ? 'Certificat HTTPS non vérifiable.'
                        : selected.error === 'size'
                          ? 'Page de plus de 2 Mio, la limite de lecture de Sillage.'
                          : 'Ressource inaccessible ou trop volumineuse.'}
                </p>
              )}
              {selected.redirect && <p>Redirection vers {selected.redirect}</p>}
              <button
                className="export"
                onClick={() => {
                  setSelected(undefined)
                  setMap({ tab: 'graph', url: selected.url })
                }}
              >
                <Network size={15} />
                Voir le maillage
              </button>
              <dl>
                {[
                  ['Titre', selected.title],
                  ['Description', selected.description],
                  ['H1', selected.h1.join(' · ')],
                  ['Canonique', selected.canonical],
                  ['Mots', selected.wordCount?.toLocaleString('fr-FR')],
                  [
                    'Noindex',
                    selected.status === null ? 'Inconnu' : selected.noindex ? 'Oui' : 'Non détecté',
                  ],
                ].map(([label, v]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{v || '—'}</dd>
                  </div>
                ))}
              </dl>
              {data && (
                <PageProblems
                  data={data}
                  url={selected.url}
                  sorting={sorting}
                  open={(code) => openTool({ module: 'technical', code })}
                />
              )}
              {[
                { title: 'Liens cassés', urls: selected.links.filter((l) => results.brokenSet.has(l)) },
                { title: 'Pages sources', urls: results.sources.get(selected.url) || [] },
                { title: 'Liens internes', urls: selected.links },
              ].map((block) => (
                <PageLinks
                  key={block.title}
                  title={block.title}
                  urls={block.urls}
                  pages={pages}
                  inspect={setSelected}
                />
              ))}
            </section>
          </div>
        )}
      </main>
      {panel && (
        <aside className="assistant">
          <div className="chatHead">
            <MessagesSquare size={17} />
            <strong>Assistant</strong>
            <button
              title="Nouvelle discussion"
              aria-label="Nouvelle discussion"
              disabled={!!busy}
              onClick={() => {
                setMessages([])
                setFailure(undefined)
                setQuestion('')
                setOptions(false)
              }}
            >
              <RotateCw size={15} />
            </button>
          </div>
          <div ref={chat} className="chat" aria-live="polite">
            {!messages.length && (
              <div className="welcome">
                <div className="spark">
                  <Sparkles size={24} />
                </div>
                <h2>Interroge ton crawl</h2>
                <p>Retrouve les pages à corriger et ouvre les URL qui justifient chaque résultat.</p>
                {questions.map((q, i) => {
                  const Icon = glyphs[i]
                  return (
                    <button
                      disabled={!!busy || (mode === 'ollama' && !model) || !!picker.problem}
                      key={q}
                      className="suggest"
                      onClick={() => ask(q)}
                    >
                      <Icon size={16} />
                      <span>{q}</span>
                      <ArrowUpRight size={14} />
                    </button>
                  )
                })}
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className="turn">
                <div className="bubble">{m.question}</div>
                <p className="by">
                  <Sparkles size={14} />
                  Analyse locale
                </p>
                <p>{m.text}</p>
                <button
                  className="evidence"
                  disabled={!!busy}
                  onClick={() =>
                    m.map
                      ? setMap({ tab: m.map })
                      : m.track
                        ? follow(m.track)
                        : m.focus
                          ? setComparison(m.focus)
                          : view(m.filter, m.evidence)
                  }
                >
                  <CornerDownRight size={15} />
                  {m.map
                    ? mapLabels[m.map]
                    : m.track
                      ? 'Voir le suivi'
                      : m.focus
                        ? 'Voir la comparaison'
                        : (m.evidence?.label ?? labels[m.filter]) + ' · ' + m.count}
                  <ArrowRight size={14} />
                </button>
                {!m.focus && checkByFilter[m.filter] && (
                  <button
                    className="toRule"
                    disabled={!!busy}
                    onClick={() => setComparison({ check: checkByFilter[m.filter]! })}
                  >
                    <ListChecks size={15} /> Créer une règle
                  </button>
                )}
                {m.explanation && (
                  <>
                    <p className="by aiHeading">
                      <Bot size={15} />
                      {agents[m.mode]} · Interprétation IA
                      <CopyText value={m.explanation} label="Copier la réponse en Markdown" />
                    </p>
                    {m.generation && <p className="responseModel">{m.generation}</p>}
                    <ChatMarkdown text={m.explanation} />
                  </>
                )}
              </div>
            ))}
            {busy === 'ask' && (
              <p className="by">
                <LoaderCircle className="spin" size={15} />
                Analyse en cours…
              </p>
            )}
          </div>
          <div className="composer">
            {options && <ModelMenu session={session} picker={picker} close={() => setOptions(false)} />}
            {!options && failure && (
              <div className="chatFailure" role="alert" data-kind={failure.kind}>
                <div>
                  <AlertCircle size={15} />
                  <strong>{agents[failure.mode]}</strong>
                  <button
                    type="button"
                    aria-label="Fermer le message"
                    onClick={() => setFailure(undefined)}
                  >
                    <X size={14} />
                  </button>
                </div>
                <p>{failure.message}</p>
                <div className="recover">
                  {failure.mode !== 'local' && (
                    <button
                      type="button"
                      disabled={!!busy || !question.trim()}
                      onClick={() => void ask(question, true)}
                    >
                      Analyse locale
                    </button>
                  )}
                  {alternative ? (
                    <button
                      type="button"
                      onClick={() => {
                        session.select(alternative)
                        setFailure(undefined)
                      }}
                    >
                      Passer à {agents[alternative]}
                    </button>
                  ) : (
                    <button type="button" onClick={toggleMenu}>
                      Changer de modèle
                    </button>
                  )}
                </div>
              </div>
            )}
            {!options && !failure && picker.problem && picker.catalog && (
              <p className="modelProblem" role="alert">
                {picker.problem}
              </p>
            )}
            {!options &&
              !failure &&
              !picker.problem &&
              picker.catalog &&
              picker.catalog.source !== 'cli' && (
                <p className="modelProblem">
                  Catalogue indisponible.{' '}
                  {picker.catalog.source === 'aliases'
                    ? 'Vérifie les alias dans Claude Code.'
                    : 'Réglages par défaut du CLI.'}
                </p>
              )}
            {!options && mode === 'ollama' && !model && (
              <p className="login">Démarre Ollama, installe un modèle et actualise les modèles.</p>
            )}
            {!options && session.missing && !failure && (
              <SessionHelp key={session.missing} id={session.missing} state={session} />
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void ask(question)
              }}
            >
              <textarea
                maxLength={1500}
                aria-label="Question"
                aria-describedby="chat-destination"
                rows={2}
                placeholder="Pose une question sur ce crawl…"
                value={question}
                disabled={busy === 'ask'}
                onChange={(e) => {
                  setQuestion(e.target.value)
                  setFailure(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (!e.repeat) void ask(question)
                  }
                }}
              />
              <div>
                <ModelTrigger
                  session={session}
                  picker={picker}
                  open={options}
                  disabled={!!busy}
                  toggle={toggleMenu}
                />
                {busy === 'ask' ? (
                  <button
                    type="button"
                    aria-label="Arrêter"
                    className="send"
                    onClick={() => api.stop()}
                  >
                    <Square size={14} />
                  </button>
                ) : (
                  <button
                    aria-label="Envoyer"
                    className="send"
                    disabled={
                      !!busy || (mode === 'ollama' && !model) || !!picker.problem || !question.trim()
                    }
                  >
                    <ArrowUp size={18} />
                  </button>
                )}
              </div>
            </form>
            <small
              id="chat-destination"
              title={
                picker.provider
                  ? extendedEffort(picker.options.effort)
                    ? 'Ce niveau de réflexion peut prendre plus de temps et consommer davantage de quota.'
                    : 'Chaque envoi peut consommer le quota de ton compte.'
                  : undefined
              }
            >
              {session.checking && !session.sessions.length && session.choice === 'auto'
                ? 'Vérification des sessions du Mac…'
                : mode === 'local'
                  ? 'Sans IA · Aucune donnée envoyée'
                  : mode === 'ollama'
                    ? 'Ollama · traitement sur ce Mac'
                    : 'Question et compteurs envoyés à ' + agents[mode]}
            </small>
          </div>
        </aside>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
