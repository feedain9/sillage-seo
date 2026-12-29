// Pages à relier · celles qu’une autre cite sans la lier, et celles que Google montre beaucoup alors que le
// site les relie peu.
import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, EyeOff, Flag, Network, Undo2 } from 'lucide-react'
import { knownMeasures } from '../src/google-demo.ts'
import type { graphIndex } from '../src/insights.ts'
import {
  ideaCode,
  ignoredIdeas,
  linking,
  linkless,
  linkNotes,
  linkTable,
  linkTicket,
  sorted,
  type Linking,
  type LinkTarget,
} from '../src/linking.ts'
import { designates, ignore, restore, type Target } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import { CopyAction } from './copy-action.tsx'
import { Blank, caption, format, match, Pager, quantity, Query, sheet, short } from './map-parts.tsx'
import type { Sorting } from './use-triage.ts'

type Props = {
  data: Crawl
  id: number
  graph: ReturnType<typeof graphIndex>
  sorting: Sorting
  center: (url: string) => void
  inspect: (url: string) => void
  /** Ouvrir Outils sur les mesures Google. */
  measure: () => void
}
type Opening = {
  found: Linking
  /** Mesures inventées pour la démonstration. */
  fictional: boolean
  /** Ce que la personne ignorait à l’ouverture. */
  ignored: Target[]
}

export function Links(props: Props) {
  const { data, id, sorting } = props
  const { triage, loading } = sorting
  const [opening, open] = useState<Opening>()
  useEffect(() => {
    if (loading) return
    let current = true
    async function find() {
      // Ces mesures sont facultatives. Sans elles, les idées restent.
      const loaded = await window.sillage.googleReport(id).catch(() => undefined)
      const report = knownMeasures(data, loaded)
      // L’attente doit s’afficher avant que le calcul occupe la fenêtre.
      await new Promise((painted) => setTimeout(painted))
      if (current)
        open({
          found: linking(data, report),
          fictional: !!report?.demo && !!report.gsc,
          ignored: triage.ignored,
        })
    }
    void find()
    return () => {
      current = false
    }
  }, [data, id, loading])
  if (!opening)
    return (
      <Blank
        title="Recherche des liens à ajouter…"
        body="Sillage cherche les pages qui en citent une autre sans la lier."
      />
    )
  return <Found {...props} {...opening} />
}

const size = 40
const count = (targets: LinkTarget[]) => targets.reduce((sum, { ideas }) => sum + ideas.length, 0)

function Found(props: Props & Opening) {
  const { found, fictional, ignored, data, graph, sorting, center, inspect, measure } = props
  const { triage, error } = sorting
  const origin = new URL(data.seed).origin
  // Rien ne bouge sous la souris. Une idée ignorée ici garde sa place jusqu’à la prochaine ouverture.
  const kept = useMemo(() => sorted(found, ignored, origin).targets, [found, ignored, origin])
  const [all, showAll] = useState(false)
  const targets = all ? found.targets : kept
  const hidden = useMemo(() => ignoredIdeas(triage.ignored, origin), [triage.ignored, origin])
  const [selected, select] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const term = query.trim().toLowerCase()
  const rows = useMemo(
    () => (term ? targets.filter(({ url }) => match(url, term, graph.pages)) : targets),
    [targets, term, graph],
  )
  const { current, shown } = sheet(rows, page, size)
  const table = useMemo(
    () => () => linkTable(sorted(found, triage.ignored, origin).targets),
    [found, triage.ignored, origin],
  )
  const target = targets.find(({ url }) => url === selected) ?? targets[0]
  const notes = linkNotes(found, data)
  const ideas = count(found.targets) - count(kept)
  const pages = found.targets.length - kept.length
  return (
    <>
      <aside className="mapRail">
        <Query
          label="Rechercher une page à relier"
          value={query}
          change={(q) => {
            setQuery(q)
            setPage(0)
          }}
          enter={() => {
            if (rows[0]) select(rows[0].url)
          }}
        />
        {error && (
          <p className="mapHelp missing" role="alert">
            {error}
          </p>
        )}
        {notes.length > 0 && <p className="mapHelp missing">{notes.join(' ')}</p>}
        {fictional && <p className="mapHelp">Mesures Google inventées pour la démonstration.</p>}
        {!found.measured && (
          <p className="mapHelp">
            Charge Search Console pour voir d’abord les pages que Google montre le plus.{' '}
            <button className="plainAction" onClick={measure}>
              Ouvrir Google
            </button>
          </p>
        )}
        {ideas + pages > 0 && (
          <p className="mapHelp">
            {ideas
              ? quantity(ideas, 'idée ignorée', 'idées ignorées')
              : quantity(pages, 'page ignorée', 'pages ignorées')}
            .{' '}
            <button
              className="plainAction"
              aria-label={(all ? 'Masquer' : 'Voir') + ' ce que tu ignores'}
              onClick={() => showAll(!all)}
            >
              {all ? 'Masquer' : 'Voir'}
            </button>
          </p>
        )}
        <div className="mapCount">
          {quantity(rows.length, 'page')} à relier
          <Pager
            label="Pages à relier"
            page={current}
            count={rows.length}
            size={size}
            change={setPage}
          />
        </div>
        <div className="mapList" key={current + query}>
          {shown.map((row) => (
            <button
              key={row.url}
              title={row.url}
              aria-label={'Liens à ajouter vers ' + short(row.url)}
              aria-pressed={row === target}
              data-dim={hidden(row.url) || undefined}
              onClick={() => select(row.url)}
            >
              <div>
                <strong>{short(row.url)}</strong>
                <small>
                  {row.priority && <Flag size={11} role="img" aria-label="Prioritaire" />}
                  {row.impressions
                    ? quantity(row.impressions, 'impression')
                    : quantity(row.incoming, 'lien entrant', 'liens entrants')}
                </small>
              </div>
              <span className={'badge ' + (row.ideas.length ? '' : 'gray')}>
                {quantity(row.ideas.length, 'idée')}
              </span>
            </button>
          ))}
          {!rows.length && <p className="empty">Aucune page trouvée</p>}
        </div>
        {count(kept) > 0 && (
          <div className="mapFoot">
            <CopyAction text={table} label="Copier toutes les idées" />
          </div>
        )}
      </aside>
      {target ? (
        <Detail
          key={target.url}
          target={target}
          found={found}
          {...{ ignored, data, graph, sorting, hidden, center, inspect, origin }}
        />
      ) : (
        <Blank title="Aucun lien à ajouter" body={linkless(found)} />
      )}
    </>
  )
}

const place = (n: number) => (n === 1 ? '1re' : format(n) + 'e')
/** « Rétablir » rend toute la décision. Depuis la fiche d’une page, elle couvre bien plus que ces liens. */
const undo = (cause: Target | undefined, usual: string) =>
  cause && !cause.code
    ? { text: 'Rétablir partout', title: 'Page ignorée pour tous les contrôles' }
    : { text: usual }
const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format

type DetailProps = Pick<Props, 'data' | 'graph' | 'sorting' | 'center' | 'inspect'> & {
  target: LinkTarget
  found: Linking
  ignored: Target[]
  hidden: ReturnType<typeof ignoredIdeas>
  origin: string
}
function Detail(props: DetailProps) {
  const { target, found, ignored, data, graph, sorting, hidden, center, inspect, origin } = props
  const { triage, ready, change } = sorting
  const { url, incoming, rank, tied, impressions, clicks = 0, position = 0, priority, ideas } = target
  const [page, setPage] = useState(0)
  /** Dernière décision qui cache cette idée, ou toute la page. */
  const cause = (from = url, among = triage.ignored) =>
    among.findLast((item) => designates([item], origin)!({ code: ideaCode, url: from, target: url }))
  const away = hidden(url)
  const back = undo(cause(), 'Rétablir cette page')
  const left = ideas.filter((idea) => !hidden(url, idea.url))
  const { current, shown } = sheet(ideas, page, size)
  // Une décision plus large a un bouton plus long. Sa colonne garde sa largeur après le clic.
  const wide = shown.some((idea) => undo(cause(idea.url, ignored), '').title)
  function toggle(chosen: Target, from?: string) {
    const known = cause(from)
    change((triage) => (known ? restore(triage, known) : ignore(triage, chosen)))
  }
  const facts = [
    quantity(incoming, 'lien entrant', 'liens entrants'),
    `${place(rank)} page sur ${format(found.ranked)} selon les liens reçus` +
      (tied ? `, à égalité avec ${quantity(tied, 'autre')}` : ''),
    'profondeur ' + graph.pages.get(url)?.depth,
    impressions &&
      `${quantity(impressions, 'impression')}, ${quantity(clicks, 'clic')} et position ${decimal(position)} sur Google`,
  ].filter(Boolean)
  return (
    <section className="mapMain" aria-label={'Liens à ajouter vers ' + short(url)}>
      <h2 title={url}>{short(url)}</h2>
      <p className="mapHelp">{caption(graph.pages.get(url))}</p>
      <p className="mapHelp">{facts.join(' · ')}</p>
      {priority && (
        <p className="mapHelp linkPriority">
          <Flag size={13} />
          Prioritaire. Google la montre plus que la plupart de tes pages, mais elle est dans la moitié
          la moins bien reliée du site.
        </p>
      )}
      <div className="auditActions">
        <button className="plainAction" onClick={() => center(url)}>
          <Network size={14} /> Voir le maillage
        </button>
        <button className="plainAction" onClick={() => inspect(url)}>
          <ArrowUpRight size={14} /> Inspecter la page
        </button>
        {left.length > 0 && (
          <CopyAction text={linkTicket({ ...target, ideas: left }, data)} label="Copier en ticket" />
        )}
        <button
          className="plainAction"
          title={away ? back.title : undefined}
          disabled={!ready}
          onClick={() => toggle({ code: ideaCode, target: url })}
        >
          {away ? <Undo2 size={14} /> : <EyeOff size={14} />}
          {away ? back.text : 'Ne plus proposer cette page'}
        </button>
      </div>
      {ideas.length > 0 ? (
        <>
          <div className="mapCount">
            <span>
              {quantity(ideas.length, 'page la cite', 'pages la citent')} sans la lier. Cherche ces mots
              dans {ideas.length > 1 ? 'leur' : 'son'} texte et pose le lien dessus.
            </span>
            <Pager
              label="Pages qui la citent"
              page={current}
              count={ideas.length}
              size={size}
              change={setPage}
            />
          </div>
          <div className="mapRecords" key={current} data-wide={wide || undefined}>
            {shown.map((idea) => {
              const from = idea.url
              const dim = hidden(url, from)
              const { text, title } = dim ? undo(cause(from), 'Rétablir') : { text: 'Ignorer' }
              return (
                <div className="mapRecord" key={from} data-dim={dim || undefined}>
                  <div>
                    <strong title={from}>{short(from)}</strong>
                    <small>{caption(graph.pages.get(from))}</small>
                  </div>
                  <span className="linkWords">
                    « {idea.words} »{idea.times > 1 && <small> · {format(idea.times)} fois</small>}
                  </span>
                  <button
                    title="Voir le maillage"
                    aria-label={'Maillage de ' + short(from)}
                    onClick={() => center(from)}
                  >
                    <Network size={16} />
                  </button>
                  <button
                    title="Inspecter la page"
                    aria-label={'Inspecter ' + short(from)}
                    onClick={() => inspect(from)}
                  >
                    <ArrowUpRight size={17} />
                  </button>
                  <button
                    className="plainAction"
                    title={title}
                    aria-label={text + (title ? ' · ' : ' le lien depuis ') + short(from)}
                    disabled={!ready || away}
                    onClick={() => toggle({ code: ideaCode, url: from, target: url }, from)}
                  >
                    {text}
                  </button>
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <p className="mapNone">
          {found.targets.some((row) => row.url === url && row.ideas.length)
            ? 'Tu ignores toutes les pages qui la citent.'
            : found.unread === found.ranked
              ? 'Relance un crawl pour savoir quelles pages en parlent.'
              : 'Aucune page lue n’emploie les mots de son titre ou de ses recherches Google. Ajoute un lien depuis une page au sujet proche.'}
        </p>
      )}
    </section>
  )
}
