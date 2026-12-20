import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileCode2,
  Globe,
  House,
  Info,
  MousePointer2,
  Network,
  Route,
  Search,
  X,
} from 'lucide-react'
import { graphIndex, insights } from '../src/insights.ts'
import type { Crawl, Page } from '../src/types.ts'
import './map.css'

const modes = {
  graph: ['Maillage', Network],
  chains: ['Chaînes et boucles', Route],
  duplicates: ['Contenus dupliqués', Copy],
  sitemap: ['Sitemap', FileCode2],
} as const
type Mode = keyof typeof modes
type Props = {
  data: Crawl
  nativeReport?: ReturnType<typeof insights>
  initial?: Mode
  startUrl?: string
  close: () => void
  inspect: (url: string) => void
}
type Shared = {
  graph: ReturnType<typeof graphIndex>
  report: ReturnType<typeof insights>
  inspect: Props['inspect']
  center: (url: string) => void
}
const format = new Intl.NumberFormat('fr-FR').format
const percent = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 2 }).format
const quantity = (n: number, singular: string, plural = singular + 's') =>
  format(n) + ' ' + (n > 1 ? plural : singular)
const short = (url: string) => {
  const parsed = URL.parse(url)
  return parsed ? parsed.pathname + parsed.search : url
}
const match = (url: string, query: string, pages: Map<string, Page>) =>
  url.toLowerCase().includes(query) || pages.get(url)?.title?.toLowerCase().includes(query)

function caption(page?: Page) {
  if (!page) return 'Hors échantillon'
  if (page.error === 'robots') return 'Exclue par robots.txt'
  if (page.error || !page.status) return 'Non vérifiée'
  if (page.redirect) {
    const sameOrigin = URL.parse(page.redirect)?.origin === URL.parse(page.url)?.origin
    return 'Redirection vers ' + (sameOrigin ? short(page.redirect) : page.redirect)
  }
  if (page.status === 404) return 'Page introuvable'
  if (page.status >= 400) return 'Erreur HTTP'
  return page.title || (/html/i.test(page.contentType) ? 'Sans titre' : page.contentType || 'Ressource')
}

function Code({ page }: { page?: Page }) {
  const n = page?.status
  const color = !n ? 'gray' : n >= 400 ? 'red' : n >= 300 ? 'amber' : ''
  return (
    <span
      className={'badge ' + color}
      title={page?.error === 'robots' ? 'Bloquée par robots.txt' : n ? 'HTTP ' + n : 'Non vérifiée'}
    >
      {n || (page?.error === 'robots' ? 'Robots' : '—')}
    </span>
  )
}

function Pager({
  page,
  count,
  size,
  change,
  label,
}: {
  page: number
  count: number
  size: number
  change: (n: number) => void
  label: string
}) {
  const total = Math.ceil(count / size)
  if (total < 2) return null
  return (
    <div className="mapPager">
      <button
        aria-label={'Page précédente · ' + label}
        disabled={!page}
        onClick={() => change(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      <span>
        {page + 1}/{total}
      </span>
      <button
        aria-label={'Page suivante · ' + label}
        disabled={page + 1 >= total}
        onClick={() => change(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  )
}

function Query({
  value,
  change,
  label = 'Rechercher une URL ou un titre',
  enter,
}: {
  value: string
  change: (value: string) => void
  label?: string
  enter?: () => void
}) {
  return (
    <label className="search">
      <Search size={15} />
      <input
        type="search"
        aria-label={label}
        placeholder="Rechercher par URL ou titre"
        value={value}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') enter?.()
        }}
      />
    </label>
  )
}

function AddressBook({
  graph,
  center,
  current,
}: {
  graph: Shared['graph']
  center: Shared['center']
  current: string
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const urls = useMemo(() => {
    const term = query.trim().toLowerCase()
    return [...graph.pages.keys()].filter((url) => !term || match(url, term, graph.pages))
  }, [graph, query])
  const size = 40
  return (
    <aside className="mapRail">
      <Query
        value={query}
        change={(q) => {
          setQuery(q)
          setPage(0)
        }}
        enter={() => {
          if (urls[0]) center(urls[0])
        }}
      />
      <div className="mapCount">
        {format(urls.length)} URL
        <Pager label="URL" page={page} count={urls.length} size={size} change={setPage} />
      </div>
      <div className="mapList" key={page + query}>
        {urls.slice(page * size, (page + 1) * size).map((url) => (
          <button
            key={url}
            title={url}
            aria-label={'Voir ' + short(url)}
            aria-pressed={url === current}
            onClick={() => center(url)}
          >
            <div>
              <strong>{short(url)}</strong>
              <small>{caption(graph.pages.get(url))}</small>
            </div>
            <Code page={graph.pages.get(url)} />
          </button>
        ))}
        {!urls.length && <p className="empty">Aucune URL trouvée</p>}
      </div>
    </aside>
  )
}

const neighborsPerPage = 6
function Neighbors({
  incoming,
  urls,
  graph,
  center,
}: Pick<Shared, 'graph' | 'center'> & { incoming: boolean; urls: string[] }) {
  const [page, setPage] = useState(0)
  const [active, setActive] = useState('')
  const label = incoming ? 'Liens entrants' : 'Liens sortants'
  const slice = urls.slice(page * neighborsPerPage, (page + 1) * neighborsPerPage)
  return (
    <section className={'mapSide ' + (incoming ? 'mapIn' : 'mapOut')} aria-label={label}>
      <div className="mapCount">
        <span>
          {label} <b>{format(urls.length)}</b>
        </span>
        <Pager page={page} count={urls.length} size={neighborsPerPage} change={setPage} label={label} />
      </div>
      <div className="mapNodes">
        <svg className="mapWires" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          {slice.map((url, i) => {
            const y = ((i + 0.5) * 100) / slice.length
            const start = incoming ? y : 50
            const end = incoming ? 50 : y
            return (
              <path
                key={url}
                className={url === active ? 'highlight' : ''}
                d={`M0,${start} C48,${start} 52,${end} 100,${end}`}
              />
            )
          })}
        </svg>
        {slice.map((url) => {
          const page = graph.pages.get(url)
          return (
            <button
              key={url}
              className="mapNode"
              title={url}
              aria-label={'Recentrer sur ' + short(url)}
              onMouseEnter={() => setActive(url)}
              onMouseLeave={() => setActive('')}
              onFocus={() => setActive(url)}
              onBlur={() => setActive('')}
              onClick={() => center(url)}
            >
              <div>
                <strong>{short(url)}</strong>
                <small>{caption(page)}</small>
              </div>
              <Code page={page} />
            </button>
          )
        })}
        {!urls.length && (
          <p className="mapNone">{incoming ? 'Aucune source connue' : 'Aucune destination connue'}</p>
        )}
      </div>
    </section>
  )
}

function Graph({
  current,
  seed,
  back,
  graph,
  center,
  inspect,
}: Shared & { current: string; seed: string; back?: () => void }) {
  const page = graph.pages.get(current)
  const incoming = graph.incoming.get(current) ?? []
  const outgoing = graph.outgoing.get(current) ?? []
  const self = outgoing.includes(current)
  return (
    <>
      <AddressBook graph={graph} center={center} current={current} />
      <section className="mapMain mapGraph">
        <div className="mapHistory">
          <button
            title="Page précédente"
            aria-label="Revenir à la page précédente"
            onClick={back}
            disabled={!back}
          >
            <ArrowLeft size={16} />
          </button>
          <button
            title="URL de départ"
            aria-label="Revenir au départ"
            onClick={() => center(seed)}
            disabled={seed === current}
          >
            <House size={16} />
          </button>
          <span title={current} aria-live="polite">
            {current}
          </span>
        </div>
        <div className="mapCanvas" key={current}>
          <Neighbors
            incoming
            urls={incoming.filter((u) => u !== current)}
            graph={graph}
            center={center}
          />
          <div className="mapCenter">
            <div>
              <Globe size={17} />
              Page centrale
              <Code page={page} />
            </div>
            <h2 title={current}>{short(current) === '/' ? 'Accueil' : short(current)}</h2>
            <p>{caption(page)}</p>
            {page && (
              <button onClick={() => inspect(current)}>
                Inspecter la page
                <ArrowUpRight size={15} />
              </button>
            )}
          </div>
          <Neighbors
            incoming={false}
            urls={outgoing.filter((u) => u !== current)}
            graph={graph}
            center={center}
          />
        </div>
        <footer>
          <span>
            <MousePointer2 size={14} />
            Sélectionne une page pour recentrer le graphe.
          </span>
          <span>
            {self ? 'Un lien vers elle-même · ' : ''}
            {page?.linksTruncated
              ? 'Liens partiels'
              : page
                ? 'Profondeur ' + page.depth
                : 'Hors échantillon'}
          </span>
        </footer>
      </section>
    </>
  )
}

function Blank({ title, body }: { title: string; body: string }) {
  return (
    <div className="mapBlank">
      <Info size={24} />
      <h2>{title}</h2>
      <p>{body}</p>
    </div>
  )
}

function Records({
  urls,
  graph,
  center,
  inspect,
  hops,
  errors = false,
  search = false,
}: Shared & { urls: readonly string[]; hops?: number; errors?: boolean; search?: boolean }) {
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const filtered = term ? urls.filter((url) => match(url, term, graph.pages)) : urls
  const size = 40
  return (
    <>
      <div className="mapCount">
        <span>
          {errors
            ? quantity(filtered.length, 'message')
            : hops
              ? quantity(filtered.length, 'étape')
              : format(filtered.length) + ' URL'}
        </span>
        {search && (
          <Query
            value={query}
            change={(q) => {
              setQuery(q)
              setPage(0)
            }}
          />
        )}
        <Pager label="Résultats" page={page} count={filtered.length} size={size} change={setPage} />
      </div>
      <div className="mapRecords" key={query + page}>
        {filtered.slice(page * size, (page + 1) * size).map((url, i) => {
          const p = graph.pages.get(url)
          const index = page * size + i
          const label = p ? short(url) : url
          if (errors)
            return (
              <p className="mapError" key={index}>
                {url}
              </p>
            )
          return (
            <div className="mapRecord" key={index}>
              {hops !== undefined && (
                <span className="mapStep">{index === urls.length - 1 ? hops + 1 : index + 1}</span>
              )}
              <Code page={p} />
              <div>
                <strong title={url}>{label}</strong>
                <small>{caption(p)}</small>
              </div>
              {p?.noindex && <span className="badge gray">Noindex</span>}
              {p && (
                <>
                  <button
                    title="Voir le maillage"
                    aria-label={'Maillage de ' + label}
                    onClick={() => center(url)}
                  >
                    <Network size={16} />
                  </button>
                  <button
                    title="Inspecter la page"
                    aria-label={'Inspecter ' + label}
                    onClick={() => inspect(url)}
                  >
                    <ArrowUpRight size={17} />
                  </button>
                </>
              )}
            </div>
          )
        })}
        {!filtered.length && <p className="empty">Aucun résultat</p>}
      </div>
    </>
  )
}

const endings = {
  ok: 'Arrivée vérifiée',
  error: 'Erreur HTTP',
  unknown: 'Arrivée non vérifiée',
  external: 'Destination externe',
}
function Groups(props: Shared & { copies: boolean }) {
  const { copies, report } = props
  const [loops, setLoops] = useState(!report.chains.length && !!report.loops.length)
  const [index, setIndex] = useState(0)
  const [page, setPage] = useState(0)
  const size = 40
  const groups = useMemo(() => {
    if (copies)
      return report.duplicates.map((group) => ({
        urls: group.urls,
        hops: undefined,
        title: format(group.urls.length) + ' pages au texte identique',
        info: group.wordCount === null ? 'Même texte' : quantity(group.wordCount, 'mot'),
        description:
          'Le texte normalisé est identique. Vérifie les URL canoniques et les différences utiles avant de regrouper ces pages.',
      }))
    if (loops)
      return report.loops.map((urls) => ({
        urls,
        hops: urls.length - 1,
        title: 'Boucle de redirection',
        info: urls.length - 1 + ' URL',
        description:
          'La dernière destination ramène à la première URL. Corrige la redirection qui ferme la boucle.',
      }))
    return report.chains.map((chain) => ({
      urls: chain.urls,
      hops: chain.hops,
      title: 'Chaîne de ' + format(chain.hops) + ' redirections',
      info: endings[chain.end] + (chain.status ? ' · ' + chain.status : ''),
      description: chain.truncated
        ? 'Seuls les 32 premiers départs et la dernière destination sont affichés.'
        : 'Chaque passage ajoute une requête. Vérifie la destination finale avant de raccourcir ce trajet.',
    }))
  }, [copies, report, loops])
  const selected = groups[index]
  return (
    <>
      <aside className="mapRail">
        {copies ? (
          <div className="mapHelp">{quantity(report.hashed, 'page')} avec une empreinte de texte.</div>
        ) : (
          <div className="mapToggle">
            {['Chaînes', 'Boucles'].map((name, i) => (
              <button
                key={name}
                aria-label={name}
                aria-pressed={loops === !!i}
                onClick={() => {
                  setLoops(!!i)
                  setPage(0)
                  setIndex(0)
                }}
              >
                {name} <b>{i ? report.loops.length : report.chains.length}</b>
              </button>
            ))}
          </div>
        )}
        <div className="mapCount">
          {copies ? quantity(groups.length, 'groupe') : format(groups.length) + ' parcours'}
          <Pager
            label="Groupes"
            page={page}
            count={groups.length}
            size={size}
            change={(n) => {
              setPage(n)
              setIndex(n * size)
            }}
          />
        </div>
        <div className="mapList" key={page + String(loops)}>
          {groups.slice(page * size, (page + 1) * size).map((group, i) => {
            const n = page * size + i
            return (
              <button key={n} aria-pressed={index === n} onClick={() => setIndex(n)}>
                <div>
                  <strong title={group.urls[0]}>{short(group.urls[0])}</strong>
                  <small>{group.info}</small>
                </div>
                <span className="badge">
                  {copies ? group.urls.length : group.hops} {copies ? 'URL' : <ArrowRight size={12} />}
                </span>
              </button>
            )
          })}
        </div>
      </aside>
      {selected ? (
        <section className="mapMain">
          <h2>{selected.title}</h2>
          <p className="mapHelp">{selected.description}</p>
          <Records {...props} key={String(loops) + index} urls={selected.urls} hops={selected.hops} />
        </section>
      ) : (
        <Blank
          title={
            copies
              ? 'Aucun groupe détecté'
              : loops
                ? 'Aucune boucle détectée'
                : 'Aucune chaîne détectée'
          }
          body={
            copies
              ? report.hashed
                ? 'Aucun texte normalisé identique parmi les pages analysées.'
                : 'Aucune empreinte disponible. Relance le crawl pour comparer les textes.'
              : loops
                ? 'Aucune redirection observée ne revient sur elle-même.'
                : 'Seuls les parcours de deux redirections ou plus sont comptés.'
          }
        />
      )}
    </>
  )
}

function Sitemap(props: Shared & { data: Crawl }) {
  const source = props.data.sitemap
  const map = props.report.sitemap
  const [index, setIndex] = useState(0)
  if (!map || !source)
    return (
      <Blank
        title="Sitemap non chargé"
        body="Relance le crawl avec un sitemap XML pour vérifier sa couverture et rechercher les pages sans lien entrant."
      />
    )
  const groups = [
    [
      'URL déclarées',
      [...new Set(source.urls)],
      'Chaque URL du sitemap est comptée une seule fois. La couverture mesure les réponses HTTP obtenues.',
    ],
    [
      'Sans lien entrant',
      map.orphans,
      'Candidates orphelines. Ces pages HTML 200 du sitemap ne reçoivent aucun lien depuis une autre page explorée. Un crawl partiel peut manquer des liens.',
    ],
    [
      'Non vérifiées',
      map.unverified,
      'Aucune réponse HTTP exploitable pour ces URL déclarées. Vérifie les exclusions et les limites du crawl.',
    ],
    [
      'À examiner',
      map.issues,
      'Ces URL déclarées renvoient une redirection, une erreur HTTP ou une directive noindex.',
    ],
    [
      'Hors sitemap',
      map.outside,
      'Pages HTML 200 découvertes dans le crawl mais absentes des URL lues dans le sitemap.',
    ],
    ['Erreurs de lecture', map.errors, 'Ces problèmes ont limité la lecture du sitemap.'],
  ] as const
  const [label, urls, help] = groups[index]
  return (
    <>
      <aside className="mapRail">
        <div className="mapGauge">
          <strong>{map.total ? percent(map.covered / map.total) : '—'}</strong> de couverture
          <progress value={map.covered} max={map.total || 1} aria-label="Couverture du sitemap" />
          <span>
            {quantity(map.covered, 'URL vérifiée')} sur {format(map.total)}
          </span>
        </div>
        <div className="mapList">
          {groups.map(([name, items], i) => (
            <button key={name} aria-label={name} aria-pressed={index === i} onClick={() => setIndex(i)}>
              {name}
              <b>{format(items.length)}</b>
            </button>
          ))}
        </div>
      </aside>
      <section className="mapMain">
        <h2>{label}</h2>
        <p className="mapHelp">{help}</p>
        <div className="mapSource">
          <FileCode2 size={15} />
          <span title={source.url}>{source.url}</span>
          <small>
            {quantity(map.files, 'fichier')} ·{' '}
            {quantity(map.skipped, 'entrée ignorée', 'entrées ignorées')}
          </small>
        </div>
        <Records {...props} key={index} urls={urls} search={index !== 5} errors={index === 5} />
      </section>
    </>
  )
}

export function MapScreen({ data, nativeReport, initial = 'graph', startUrl, close, inspect }: Props) {
  const graph = useMemo(() => graphIndex(data), [data])
  const report = useMemo(() => nativeReport ?? insights(data, graph), [data, graph, nativeReport])
  const [mode, setMode] = useState<Mode>(initial)
  const [trail, setTrail] = useState([startUrl || data.seed])
  const current = trail.at(-1)!
  const center = (url: string) => {
    setMode('graph')
    if (url !== current) setTrail((old) => [...old.slice(-99), url])
  }
  useEffect(() => {
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement && event.target.value))
        close()
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [close])
  const shared = { graph, report, inspect, center }
  return (
    <div className="app atlas">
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
          <Network size={17} />
          Exploration du site
        </span>
        <button className="toolbar" aria-label="Fermer l’exploration" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="mapTop">
        <div>
          <h1>{new URL(data.seed).host}</h1>
          <div className="subtitle">
            {format(graph.pages.size)} URL · {quantity(report.links, 'lien interne', 'liens internes')}
            {data.truncated ? ' · Crawl partiel' : ''}
          </div>
        </div>
        <nav className="mapToggle" aria-label="Vues du site">
          {(Object.keys(modes) as Mode[]).map((id) => {
            const [name, Icon] = modes[id]
            return (
              <button key={id} aria-pressed={id === mode} onClick={() => setMode(id)}>
                <Icon size={15} />
                {name}
              </button>
            )
          })}
        </nav>
      </div>
      {mode === 'graph' ? (
        <Graph
          {...shared}
          current={current}
          seed={data.seed}
          back={trail.length > 1 ? () => setTrail((old) => old.slice(0, -1)) : undefined}
        />
      ) : mode === 'sitemap' ? (
        <Sitemap {...shared} data={data} />
      ) : (
        <Groups key={mode} {...shared} copies={mode === 'duplicates'} />
      )}
    </div>
  )
}
