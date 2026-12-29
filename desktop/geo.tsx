import { useMemo, useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import {
  geoAdvice,
  geoAudit,
  geoBots,
  indexLabels,
  useOf,
  type GeoBot,
  type GeoRow,
} from '../src/geo.ts'
import { scopeNotes } from '../src/scope.ts'
import { accessNotes } from '../src/technical-server.ts'
import type { Crawl } from '../src/types.ts'
import './geo.css'

type Props = { data: Crawl; id: number; inspect: (url: string) => void }
const filters = {
  all: 'Toutes les URL',
  blocked: 'Refus du robot choisi',
  allowed: 'Accord du robot choisi',
  unknown: 'Règle inconnue',
  candidate: 'HTML sans exclusion repérée',
  json: 'Avec JSON-LD',
  invalid: 'Syntaxe JSON incorrecte',
  limited: 'Lecture JSON-LD partielle',
  passages: 'Avec passage repéré',
  sources: 'Avec référence externe',
  noContent: 'Contenu non évalué',
}
type Filter = keyof typeof filters
function match(row: GeoRow, agent: GeoBot, filter: Filter) {
  const access = row.bots?.[agent]
  const doc = row.document
  switch (filter) {
    case 'all':
      return true
    case 'blocked':
      return access?.allowed === false
    case 'allowed':
      return access?.allowed === true
    case 'unknown':
      return !access
    case 'candidate':
      return row.index === 'candidate'
    case 'json':
      return !!doc?.jsonLd
    case 'invalid':
      return !!doc?.invalidJson
    case 'limited':
      return !!doc?.limited
    case 'passages':
      return !!doc?.passages
    case 'sources':
      return !!doc?.sources
    case 'noContent':
      return !doc
  }
}

function Rule({ row, agent, proof = false }: { row: GeoRow; agent: GeoBot; proof?: boolean }) {
  const rule = row.bots?.[agent]
  return (
    <span className={'geoRule ' + (!rule ? '' : rule.allowed ? 'geoYes' : 'geoNo')}>
      {!rule ? 'Inconnu' : rule.allowed ? 'Accord' : 'Refus'}
      {proof && rule && (rule.line ? ' · ligne ' + rule.line : ' · par défaut')}
    </span>
  )
}

function Evidence({ row, agent, inspect }: { row: GeoRow; agent: GeoBot; inspect: Props['inspect'] }) {
  const doc = row.document
  const actions = geoAdvice(row)
  return (
    <div className="geoEvidence">
      <div className="geoLine">
        <h3>Preuves par URL</h3>
        <button onClick={() => inspect(row.url)}>
          Fiche URL <ArrowUpRight size={14} />
        </button>
      </div>
      <p className="geoAddress">{row.url}</p>
      <p>
        {row.status ? 'HTTP ' + row.status : 'Sans statut HTTP'} · {indexLabels[row.index]}
      </p>
      <h3>Accès selon robots.txt</h3>
      {geoBots.map((bot) => (
        <div key={bot} className={'geoPolicy' + (agent === bot ? ' geoChosen' : '')}>
          <span>
            {bot} <small>{useOf(bot)}</small>
          </span>
          <Rule row={row} agent={bot} proof />
        </div>
      ))}
      <h3>Structure du document</h3>
      {doc ? (
        <div className="geoFacts">
          <p>
            Blocs JSON-LD · <b>{doc.jsonLd}</b> · Erreurs JSON · <b>{doc.invalidJson}</b>
          </p>
          {!!doc.types.length && <p>Types déclarés · {doc.types.join(', ')}</p>}
          {doc.limited && <p>Analyse JSON-LD partielle</p>}
          <p>
            H2 · <b>{doc.h2}</b> · Paragraphes · <b>{doc.paragraphs}</b>
          </p>
          <p>
            Passages de 20 à 120 mots · <b>{doc.passages}</b>
          </p>
          <p>
            Références externes potentielles ·{' '}
            <b>
              {doc.sources === 256 ? '≥' : ''}
              {doc.sources}
            </b>
          </p>
        </div>
      ) : (
        <p>Contenu non évalué</p>
      )}
      {!!actions.length && (
        <>
          <h3>À vérifier</h3>
          <ul>
            {actions.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function short(value: string) {
  const url = URL.parse(value)
  return url ? url.pathname + url.search : value
}
const size = 15
export function GeoPanel(props: Props) {
  return <Audit key={props.id} {...props} />
}
function Audit({ data, inspect }: Props) {
  const { summary: s, robots, rows } = useMemo(() => geoAudit(data), [data])
  const limits = [...scopeNotes(data), ...accessNotes(data)]
  const [agent, setAgent] = useState<GeoBot>('OAI-SearchBot')
  const [filter, setFilter] = useState<Filter>('all')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(0)
  const [selected, select] = useState('')
  const bot = robots.find((b) => b.agent === agent)!
  const hits = useMemo(
    () =>
      rows.filter(
        (r) => match(r, agent, filter) && r.url.toLowerCase().includes(term.trim().toLowerCase()),
      ),
    [rows, agent, filter, term],
  )
  const shown = hits.slice(page * size, (page + 1) * size)
  const active = shown.find((row) => row.url === selected) ?? shown[0]
  const choose = (f: Filter) => {
    setFilter(f)
    setPage(0)
    select('')
  }
  const cards: [Filter, string, number, number][] = [
    ['blocked', 'Refus pour ' + agent, bot.blocked, bot.blocked + bot.allowed],
    ['candidate', 'Sans exclusion repérée', s.candidates, s.documents],
    ['invalid', 'Erreur de syntaxe JSON', s.invalidJson, s.documents],
    ['sources', 'Référence externe', s.sources, s.documents],
  ]
  return (
    <section className="geoPanel">
      <h1>Audit GEO</h1>
      <p>
        Accès des robots IA et structure des pages. Ces indices ne prédisent ni l’indexation ni les
        citations.
      </p>
      {s.observed < s.total && (
        <p className="geoMissing">
          Signaux GEO inconnus pour {s.total - s.observed} URL. Relance le crawl avec les règles 0.4
          pour les mesurer.
        </p>
      )}
      {s.observed > 0 && rows.every(({ bots }) => !bots || !(agent in bots)) && (
        <p className="geoMissing">
          Cet audit est plus ancien que le suivi de {agent}. Relance le crawl pour connaître sa règle.
        </p>
      )}
      {data.truncated && (
        <p className="geoMissing">
          Crawl partiel. Les résultats couvrent uniquement les URL observées.
        </p>
      )}
      {limits.length > 0 && <p className="geoMissing">{limits.join(' ')}</p>}
      <div className="geoStats">
        {cards.map(([key, label, n, total]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => choose(filter === key ? 'all' : key)}
          >
            <span>{label}</span>
            <strong>
              {total ? n : '—'} <small>{total ? 'sur ' + total : 'inconnu'}</small>
            </strong>
          </button>
        ))}
      </div>
      <div className="geoControls">
        <select
          aria-label="Robot IA"
          value={agent}
          onChange={(e) => {
            setAgent(e.target.value as GeoBot)
            choose(filter)
          }}
        >
          {geoBots.map((bot) => (
            <option key={bot} value={bot}>
              {bot} · {useOf(bot)}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtre GEO"
          value={filter}
          onChange={(e) => choose(e.target.value as Filter)}
        >
          {Object.entries(filters).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <label>
          <Search size={15} />
          <input
            aria-label="Rechercher une URL GEO"
            type="search"
            value={term}
            placeholder="Rechercher une URL"
            onChange={(e) => {
              setTerm(e.target.value)
              choose(filter)
            }}
          />
        </label>
      </div>
      <div className="geoGrid">
        <div>
          <div className="geoLine">
            <h3>{hits.length} URL</h3>
            {hits.length > size && (
              <div className="geoPager">
                <button
                  disabled={!page}
                  aria-label="Page GEO précédente"
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft size={15} />
                </button>
                {page + 1} / {Math.ceil(hits.length / size)}
                <button
                  disabled={(page + 1) * size >= hits.length}
                  aria-label="Page GEO suivante"
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
          </div>
          <div className="geoList">
            <div className="geoCells">
              <span>Chemin</span>
              <span>{agent}</span>
              <span>JSON-LD</span>
            </div>
            {shown.map((row) => (
              <button
                key={row.url}
                className="geoCells"
                aria-pressed={row === active}
                onClick={() => select(row.url)}
              >
                <span title={row.url}>{short(row.url)}</span>
                <Rule row={row} agent={agent} />
                <span className={row.document?.invalidJson ? 'geoNo' : ''}>
                  {!row.document
                    ? '—'
                    : row.document.invalidJson
                      ? 'Erreur'
                      : row.document.limited
                        ? 'Partiel'
                        : row.document.jsonLd || 'Absent'}
                </span>
              </button>
            ))}
            {!active && <p>Aucune URL ne correspond à ces critères.</p>}
          </div>
        </div>
        {active && <Evidence row={active} agent={agent} inspect={inspect} />}
      </div>
      <p className="geoMethod">
        Les refus peuvent être intentionnels. ChatGPT-User et Perplexity-User passent parfois outre.
        __usage_ai-training est la préférence commune contre l’entraînement des IA. Sillage lit les
        règles sans se faire passer pour ces robots. Il contrôle la syntaxe JSON, sans valider le
        schéma. Les paragraphes de 20 à 120 mots et les liens externes dans le texte servent à orienter
        la relecture.
      </p>
    </section>
  )
}
