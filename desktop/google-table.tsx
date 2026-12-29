// Mesures reçues. Une carte par analyse, puis son tableau.
import { Fragment, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, Gauge, Search } from 'lucide-react'
import { eligiblePage, googleViews, inspectable, mostInspect } from '../src/google.ts'
import {
  googleFacts,
  googleHelp,
  googleNeeds,
  googleTable,
  isLimited,
  type GoogleCell,
  type GoogleKind,
  type GoogleTable,
} from '../src/google-insights.ts'
import type { GoogleQuery, GoogleReport, GoogleRow, GoogleView } from '../src/google-types.ts'
import type { Crawl } from '../src/types.ts'
import { useEscapeDetail } from './use-escape.ts'

const allViews = Object.keys(googleViews) as GoogleView[]
const formats = {
  whole: new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format,
  tenth: new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format,
  hundredth: new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format,
  share: new Intl.NumberFormat('fr-FR', { style: 'percent', minimumFractionDigits: 1 }).format,
  change: new Intl.NumberFormat('fr-FR', { signDisplay: 'exceptZero' }).format,
}
const day = (value: string) =>
  new Date(value).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })

function Value({ kind, value }: { kind: GoogleKind; value: GoogleCell }) {
  if (value === undefined || value === '') return <>—</>
  if (typeof value === 'string') return <>{kind === 'date' ? day(value) : value}</>
  switch (kind) {
    case 'rank':
      return <>{formats.tenth(value)}</>
    case 'cls':
      return <>{formats.hundredth(value)}</>
    case 'ms':
      return <>{formats.whole(value)} ms</>
    case 'share':
      return <>{formats.share(value)}</>
    case 'change':
      return (
        <span className={value > 0 ? 'ggUp' : value < 0 ? 'ggDown' : ''}>{formats.change(value)}</span>
      )
    case 'score':
      return (
        <span className={'ggScore ' + (value >= 90 ? 'good' : value >= 50 ? 'mid' : 'low')}>
          {value}
        </span>
      )
    default:
      return <>{formats.whole(value)}</>
  }
}

function Cards({
  tables,
  view,
  choose,
}: {
  tables: Record<GoogleView, GoogleTable | undefined>
  view: GoogleView
  choose: (view: GoogleView) => void
}) {
  return (
    <div className="ggCards" role="group" aria-label="Analyses des mesures Google">
      {allViews.map((key) => {
        const { value, note } = tables[key] ?? {}
        return (
          <button key={key} aria-pressed={view === key} onClick={() => choose(key)}>
            <span>{googleViews[key]}</span>
            {value === undefined ? (
              <strong>
                — <small>inconnu</small>
              </strong>
            ) : (
              <strong title={value + ' ' + note}>
                {typeof value === 'number' ? formats.whole(value) : value} <small>{note}</small>
              </strong>
            )}
          </button>
        )
      })}
    </div>
  )
}

const compare = (a: string | number, b: string | number) =>
  typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'fr')
const size = 25

type Props = {
  data: Crawl
  report: GoogleReport
  /** Des mesures sont arrivées. */
  received: boolean
  view: GoogleView
  setView: (view: GoogleView) => void
  inspect: (url: string) => void
  /** Pages cochées, par adresse. Absent pour la démonstration. */
  picked?: string[]
  pick: (urls: string[]) => void
  property: string
  busy: boolean
  measure: () => void
}

export function GoogleResults(props: Props) {
  const { data, report, received, view, setView, picked, pick, property, busy, measure } = props
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ column: number; down: boolean }>()
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState<number>()
  const [only, setOnly] = useState(false)
  // Les mesures reçues vident la sélection. Le tableau redevient alors entier.
  if (only && !picked?.length) setOnly(false)
  const close = () => setOpen(undefined)
  useEscapeDetail(open !== undefined, close)
  const tables = useMemo(() => {
    const list = allViews.map((key) => [key, googleTable(data, report, key)] as const)
    return Object.fromEntries(list) as Record<GoogleView, GoogleTable | undefined>
  }, [data, report])
  const queries = useMemo(() => {
    const pages = new Map<number, GoogleQuery[]>()
    for (const query of report.queries) {
      const list = pages.get(query.page)
      if (list) list.push(query)
      else pages.set(query.page, [query])
    }
    return pages
  }, [report])
  useEffect(() => {
    setPage(0)
    setOpen(undefined)
  }, [report])

  const table = tables[view]
  const chosen = useMemo(() => new Set(picked), [picked])
  const lines = useMemo(() => {
    const text = search.trim().toLowerCase()
    const kept = (table?.lines ?? []).filter(
      ({ row, cells }) =>
        (!only || chosen.has(row.url)) &&
        (!text || cells.some((cell) => typeof cell === 'string' && cell.toLowerCase().includes(text))),
    )
    if (!sort) return kept
    return kept.sort((a, b) => {
      const [x, y] = [a.cells[sort.column], b.cells[sort.column]]
      if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1
      return (sort.down ? -1 : 1) * compare(x, y)
    })
  }, [table, search, sort, only, chosen])

  const total = Math.max(1, Math.ceil(lines.length / size))
  const current = Math.min(total - 1, page)
  const shown = lines.slice(current * size, (current + 1) * size)
  const go = (next: number) => {
    setPage(next)
    close()
  }
  const checkable = (row: GoogleRow) =>
    inspectable(row.url, property) || (row.page >= 0 && eligiblePage(data.pages[row.page], data.seed))
  const pickable = picked && [
    ...new Set(shown.filter(({ row }) => checkable(row)).map(({ row }) => row.url)),
  ]
  const all = !!pickable?.length && pickable.every((url) => chosen.has(url))
  const columns = (table?.columns ?? []).map((column, i) => ({ ...column, i })).filter((c) => !c.extra)
  const seed = new URL(data.seed)
  const short = (address: string) => {
    const { host, pathname, search } = new URL(address)
    return (host === seed.host ? '' : host) + pathname + search
  }
  const query = columns.find(({ label }) => label === 'Requête')?.i

  return (
    <>
      {received && (
        <>
          <Cards
            tables={tables}
            view={view}
            choose={(next) => {
              setView(next)
              setSort(undefined)
              go(0)
            }}
          />
          <p className="ggHint">{table ? googleHelp[view] : googleNeeds(view, report)}</p>
        </>
      )}
      <div className="ggTools">
        {table && (
          <>
            <label className="search">
              <Search size={14} />
              <input
                aria-label="Rechercher dans les mesures Google"
                type="search"
                placeholder={
                  query === undefined ? 'Rechercher une URL' : 'Rechercher une requête ou une URL'
                }
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  go(0)
                }}
              />
            </label>
            <span className="ggHint">
              {formats.whole(lines.length)} ligne{lines.length > 1 ? 's' : ''}
              {isLimited(table) && ' · Google n’a pas tout renvoyé, des lignes peuvent manquer.'}
            </span>
          </>
        )}
        {!!picked?.length && (
          <>
            <button
              className="ggBtn"
              aria-pressed={only}
              onClick={() => {
                setOnly(!only)
                go(0)
              }}
            >
              Pages cochées ({picked.length})
            </button>
            <button className="ggBtn" disabled={busy} onClick={measure}>
              <Gauge size={14} />
              Mesurer {picked.length} page{picked.length > 1 ? 's' : ''}…
            </button>
          </>
        )}
        {total > 1 && (
          <div className="ggActions">
            <button aria-label="Lignes précédentes" disabled={!current} onClick={() => go(current - 1)}>
              <ChevronLeft size={16} />
            </button>
            {current + 1}/{total}
            <button
              aria-label="Lignes suivantes"
              disabled={current >= total - 1}
              onClick={() => go(current + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      {table && (
        <div className="ggScroll">
          <table aria-label={'Mesures Google · ' + googleViews[view]}>
            <thead>
              <tr>
                {columns.map(({ label, kind, i }) => (
                  <th
                    key={label}
                    className={'gg-' + kind}
                    aria-sort={sort?.column !== i ? 'none' : sort.down ? 'descending' : 'ascending'}
                  >
                    <div className="ggUrl">
                      {kind === 'page' && pickable && (
                        <input
                          type="checkbox"
                          aria-label="Cocher les pages affichées"
                          checked={all}
                          disabled={busy || !pickable.length}
                          onChange={() => {
                            const others = picked.filter((url) => !pickable.includes(url))
                            pick(all ? others : [...others, ...pickable].slice(0, mostInspect))
                          }}
                        />
                      )}
                      <button
                        onClick={() => {
                          const down = !['page', 'text', 'rank'].includes(kind)
                          setSort({ column: i, down: sort?.column === i ? !sort.down : down })
                          go(0)
                        }}
                      >
                        {label}
                        {sort?.column === i &&
                          (sort.down ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((line) => {
                const { row, cells, id } = line
                const path = short(row.url)
                const checked = chosen.has(row.url)
                const details = queries.has(row.page) || googleFacts(row).length > 0
                return (
                  <Fragment key={id}>
                    <tr>
                      {columns.map(({ kind, i, label }) =>
                        kind === 'page' ? (
                          <td key={label} className="gg-page">
                            <div className="ggUrl">
                              {picked && (
                                <input
                                  type="checkbox"
                                  aria-label={'Mesurer ' + path}
                                  checked={checked}
                                  disabled={
                                    busy ||
                                    (!checked && (picked.length >= mostInspect || !checkable(row)))
                                  }
                                  onChange={() =>
                                    pick(
                                      checked
                                        ? picked.filter((url) => url !== row.url)
                                        : [...picked, row.url],
                                    )
                                  }
                                />
                              )}
                              {row.page < 0 ? (
                                <span title={row.url}>{path}</span>
                              ) : (
                                <button
                                  aria-label={'Inspecter ' + path}
                                  title={row.url}
                                  onClick={() => props.inspect(row.url)}
                                >
                                  <span>{path}</span>
                                </button>
                              )}
                              {details && (
                                <button
                                  className="ggMore"
                                  aria-label={'Détail de ' + path}
                                  aria-expanded={open === id}
                                  onClick={() => setOpen(open === id ? undefined : id)}
                                >
                                  <ChevronDown size={14} />
                                </button>
                              )}
                            </div>
                          </td>
                        ) : (
                          <td
                            key={label}
                            className={'gg-' + kind}
                            title={kind === 'text' && cells[i] ? String(cells[i]) : undefined}
                          >
                            <Value kind={kind} value={cells[i]} />
                          </td>
                        ),
                      )}
                    </tr>
                    {open === id && (
                      <tr>
                        <td className="ggDetail" colSpan={columns.length}>
                          <Detail row={row} queries={queries.get(row.page) ?? []} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          {!lines.length && (
            <p className="ggMessage">
              {table.lines.length
                ? 'Aucune ligne ne correspond.'
                : 'Rien à signaler sur cette période.'}
            </p>
          )}
        </div>
      )}
    </>
  )
}

function Detail({ row, queries }: { row: GoogleRow; queries: GoogleQuery[] }) {
  const first = [...queries].sort((a, b) => b.impressions - a.impressions).slice(0, 10)
  const facts = googleFacts(row)
  return (
    <div>
      {first.length > 0 && (
        <table aria-label="Requêtes de la page">
          <thead>
            <tr>
              <th>Requêtes de la page{queries.length > 10 && ` · 10 sur ${queries.length}`}</th>
              <th className="gg-rank">Position</th>
              <th className="gg-count">Impressions</th>
              <th className="gg-count">Clics</th>
            </tr>
          </thead>
          <tbody>
            {first.map((item) => (
              <tr key={item.query}>
                <td title={item.query}>{item.query}</td>
                <td>{formats.tenth(item.position)}</td>
                <td>{formats.whole(item.impressions)}</td>
                <td>{formats.whole(item.clicks)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {facts.length > 0 && (
        <dl>
          {facts.map(({ label, kind, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <Value kind={kind} value={value} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
