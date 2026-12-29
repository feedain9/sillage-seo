import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CircleQuestionMark,
  CornerDownRight,
  Eye,
  EyeOff,
  FilePlus2,
  FileX2,
  Heading1,
  Link2,
  ListChecks,
  PencilLine,
  TextQuote,
  TrendingUp,
  Type,
  Undo2,
  Unlink,
  type LucideIcon,
} from 'lucide-react'
import { demoVisits } from '../src/demo-visits.ts'
import { pageTitles, type Evolution, type Group, type PageChange, type Part } from '../src/evolution.ts'
import type { Entry, Reading } from '../src/history.ts'
import { alike, series, valueOf, withModes, type Measure, type Metric } from '../src/measure.ts'
import { withOwn } from '../src/own-rules.ts'
import { followers, latest, pickReference, sameMode, type Mode } from '../src/reference.ts'
import type { Rules } from '../src/technical-rules.ts'
import { ticket } from '../src/ticket.ts'
import type { Triage } from '../src/triage.ts'
import type { Pair, Snapshot } from './bridge.ts'
import { CopyAction } from './copy-action.tsx'
import { Curve } from './curve.tsx'
import { priority } from './priority.ts'
import { Proofs } from './proofs.tsx'
import { stamp, time } from './stamp.ts'
import { useEscapeDetail } from './use-escape.ts'
import './tracking.css'

const api = window.sillage
type Audit = Entry & Mode
type Choice = { a?: number; b: number }

const number = (value: number) => value.toLocaleString('fr-FR')
const count = (n: number, one: string) => number(n) + ' ' + one + (n > 1 ? 's' : '')
function since(before: Entry, after: Entry) {
  const [from, to] = [before, after].map(({ created }) =>
    new Date(created).toLocaleDateString('fr-FR', { dateStyle: 'medium' }),
  )
  return from === to ? 'depuis ' + time(before.created) : 'depuis le ' + from
}
const errorText = (e: unknown) => String(e).split('Error: ').pop() || 'Lecture impossible.'

/** better dit si une hausse est une bonne (1) ou une mauvaise (-1) nouvelle. */
type Meaning = { label: string; about: string; better: -1 | 0 | 1 }
const totals: Record<string, Meaning> = {
  health: { label: 'Santé', about: 'Pages lues sans erreur', better: 1 },
  read: { label: 'Pages lues', about: 'Pages qui ont répondu', better: 0 },
  error: { label: 'Pages avec une erreur', about: 'Au moins un contrôle en erreur', better: -1 },
  warning: {
    label: 'Pages avec un avertissement',
    about: 'Au moins un contrôle en avertissement',
    better: -1,
  },
}
const meaning = (metric: Metric, rules: Rules): Meaning =>
  totals[metric] ?? {
    label: rules[metric].title,
    about: 'Pages touchées par ce contrôle',
    better: rules[metric].severity === 'notice' ? 0 : -1,
  }
const written = (metric: Metric) => (value: number) =>
  metric === 'health' ? value + '\u00a0%' : number(value)
function gapOf(metric: Metric, change: number) {
  if (!change) return 'Stable'
  const size = Math.abs(change)
  const sign = change > 0 ? '+' : '−'
  return sign + (metric === 'health' ? count(size, 'point') : number(size))
}

const parts: Record<Part, { label: string; empty: string }> = {
  new: { label: 'Problèmes apparus', empty: 'Aucun problème nouveau.' },
  resolved: { label: 'Problèmes résolus', empty: 'Aucun problème résolu.' },
  added: { label: 'Pages ajoutées', empty: 'Aucune page ajoutée.' },
  gone: { label: 'Pages retirées', empty: 'Aucune page retirée.' },
  edited: {
    label: 'Pages modifiées',
    empty:
      'Aucune page modifiée. Sillage compare le titre, la méta-description, le H1, la canonique, le noindex et le texte.',
  },
  unknown: { label: 'Non vérifié', empty: 'Tout a pu être vérifié.' },
}
/** Partie à montrer d’abord. Les mauvaises nouvelles passent avant les autres. */
function urgent({ parts: found }: Evolution): Part {
  if (found.new.urls) return 'new'
  if (found.edited.groups[0]?.change === 'noindexed') return 'edited'
  const order: Part[] = ['gone', 'resolved', 'added', 'edited', 'unknown']
  return order.find((part) => found[part].urls) ?? 'new'
}

const pageIcons: Record<PageChange, LucideIcon> = {
  added: FilePlus2,
  restored: Undo2,
  deleted: FileX2,
  redirected: CornerDownRight,
  unlinked: Unlink,
  noindexed: EyeOff,
  indexable: Eye,
  title: Type,
  description: TextQuote,
  h1: Heading1,
  canonical: Link2,
  content: PencilLine,
  unread: CircleQuestionMark,
  unseen: CircleQuestionMark,
}
type Change = Group['change']
/** Ce qu’un changement prouve, quand son nom ne suffit pas. */
const pageNotes: Partial<Record<Change, string>> = {
  unlinked: 'Plus aucune page lue ne mène à ces adresses. Elles répondent peut-être encore.',
  content: 'Une bonne partie du texte a changé. Les petites retouches ne sont pas signalées.',
  unread: 'Le second audit n’a pas pu lire ces pages. Rien ne dit qu’elles ont disparu.',
  unseen: 'Le premier audit n’avait pas lu ces pages. Elles existaient peut-être déjà.',
}
const defectNotes: Partial<Record<Change, { suffix: string; note: string }>> = {
  removed: {
    suffix: 'adresse retirée',
    note: 'Ces adresses ont été supprimées ou redirigées, ou plus aucune page lue n’y mène.',
  },
  unread: {
    suffix: 'non revérifié',
    note: 'Le second audit n’a pas pu refaire ce contrôle sur ces pages. Le défaut n’est ni corrigé, ni confirmé.',
  },
  unseen: {
    suffix: 'peut-être déjà présent',
    note: 'Le premier audit n’avait pas pu faire ce contrôle sur ces pages. Le défaut existait peut-être déjà.',
  },
}

/** Un audit enregistré ne change plus. Sa mesure se garde tant que le tri reste le même. */
let kept = { sorted: '', measures: new Map<string, Measure>() }
function measuresFor(sorted: string) {
  if (kept.sorted !== sorted) kept = { sorted, measures: new Map() }
  return kept.measures
}
const keyOf = ({ id, created }: Entry) => id + ' ' + created
/** Les deux audits comparés passent seuls, pour s’afficher tout de suite. */
const first = 2
const batch = 10
/** Dans Sillage Native, chaque lot a son propre processus. Un gros site passe seul, pour la mémoire. */
const lanesFor = (audits: Audit[]) => (api.native && audits.every(({ total }) => total <= 2000) ? 3 : 1)

/** Mesure ces audits par petits lots, dans cet ordre. La courbe se dessine au fur et à mesure. */
function useMeasures(audits: Audit[], triage: Triage, measured: Map<string, Measure>) {
  const [progress, setProgress] = useState({ loading: true, error: '' })
  const wanted = [...audits].map(keyOf).sort().join()
  useEffect(() => {
    let over = false
    const missing = audits.filter((audit) => !measured.has(keyOf(audit)))
    async function read(size: number) {
      const asked = missing.splice(0, size)
      if (over || !asked.length) return false
      const ids = asked.map(({ id }) => id)
      const found = await api.measures(ids, triage)
      found.forEach((measure, index) => measure && measured.set(keyOf(asked[index]), measure))
      if (!over) setProgress({ loading: true, error: '' })
      return true
    }
    async function load() {
      await read(first)
      const lane = async () => {
        while (await read(batch));
      }
      await Promise.all(Array.from({ length: lanesFor(missing) }, lane))
    }
    function end(error = '') {
      if (over) return
      over = true
      setProgress({ loading: false, error })
    }
    setProgress({ loading: true, error: '' })
    load().then(
      () => end(),
      (e) => end(errorText(e)),
    )
    return () => {
      over = true
    }
  }, [wanted, measured])
  return progress
}

/** Ce qui a changé d’un audit à l’autre. Le résultat précédent reste en place pendant le calcul. */
function useEvolution(a: number | undefined, b: number | undefined, triage: Triage, sorted: string) {
  const [loaded, setLoaded] = useState<{ pair: Pair; data: Evolution }>()
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    if (a === undefined || b === undefined) return setLoaded(undefined)
    let cancelled = false
    const pair = { a, b }
    api.evolution(pair, triage).then(
      (data) => !cancelled && setLoaded({ pair, data }),
      (e) => {
        if (cancelled) return
        setLoaded(undefined)
        setError(errorText(e))
      },
    )
    return () => {
      cancelled = true
    }
  }, [a, b, sorted])
  return { loaded, stale: loaded?.pair.a !== a || loaded?.pair.b !== b, error }
}

/** Audits à comparer d’office. Celui d’un autre serveur n’en fait jamais partie. */
function proposed(audits: Audit[], shown: Audit): Choice {
  const reference = pickReference(audits.slice(audits.indexOf(shown) + 1), shown)
  if (reference) return { a: reference.id, b: shown.id }
  const next = latest(followers(audits, shown.id))
  return next ? { a: shown.id, b: next.id } : { b: shown.id }
}

export type Start = { pair?: Pair; part?: Part }
type Props = {
  snapshot: Snapshot
  entries: Entry[]
  triage: Triage
  /** Audits et partie à montrer d’abord, depuis une alerte ou une réponse du chat. */
  start?: Start
  inspect: (url: string) => void
  open: (id: number) => void
  go: (module: 'planner' | 'technical', code?: string) => void
}
export function Tracking({ snapshot, entries, triage, start, inspect, open, go }: Props) {
  const { id, data } = snapshot
  const { seed } = data
  // Une correction annoncée ne change ni les mesures, ni les écarts.
  const sorted = useMemo(
    () => JSON.stringify([triage.ignored, triage.rules]),
    [triage.ignored, triage.rules],
  )
  const measured = measuresFor(sorted)
  const known = useMemo(() => withOwn(triage.rules), [triage.rules])
  const [readings, setReadings] = useState<Reading[]>()
  const [metric, setMetric] = useState<Metric>('health')
  const [chosen, setChosen] = useState<Choice | undefined>(start?.pair)
  const [part, setPart] = useState(start?.part)
  useEffect(() => {
    let cancelled = false
    // Sans les modes, deux audits incomparables donnent leur propre erreur.
    void api
      .modes(seed)
      .catch(() => [])
      .then((found) => !cancelled && setReadings(found))
    return () => {
      cancelled = true
    }
  }, [seed, entries])

  // Du plus récent au plus ancien.
  const site = useMemo<Audit[]>(
    () => (id ? withModes(entries, readings).filter((audit) => audit.seed === seed) : demoVisits),
    [id, seed, entries, readings],
  )
  const shown = site.find((audit) => audit.id === id)
  const audits = useMemo(() => site.filter((audit) => shown && sameMode(audit, shown)), [site, shown])
  const line = useMemo(() => series(audits, id), [audits, id])
  const choice: Partial<Choice> = chosen ?? (shown && proposed(audits, shown)) ?? {}
  const { a, b } = choice
  const [before, after] = [a, b].map((wanted) => audits.find((audit) => audit.id === wanted))
  const ready = !id || !!readings
  const order = [shown, before, after, ...line.toReversed()].flatMap((audit) => audit ?? [])
  const wanted = ready ? [...new Set(order)] : []
  const reading = useMeasures(wanted, triage, measured)
  const { loaded, stale, error } = useEvolution(
    ready ? before?.id : undefined,
    after?.id,
    triage,
    sorted,
  )

  const measureOf = (audit?: Audit) => audit && measured.get(keyOf(audit))
  const anchor = measureOf(shown)
  const points = line.flatMap((audit) => {
    const measure = measureOf(audit)
    const value = measure && anchor && alike(measure, anchor, metric) ? valueOf(measure, metric) : null
    if (value === null) return []
    const detail = [
      count(audit.total, 'URL').replace('URLs', 'URL'),
      audit.partial && 'visite partielle',
      audit.agent && 'via ' + audit.agent,
    ]
    return [{ ...audit, value, detail: detail.filter(Boolean).join(' · ') }]
  })
  const found = new Set(line.flatMap((audit) => Object.keys(measureOf(audit)?.found ?? {})))
  const rules = [...found].sort(
    (x, y) =>
      priority[known[x].severity].level - priority[known[y].severity].level ||
      known[x].title.localeCompare(known[y].title, 'fr'),
  )
  const left = site.length - points.length
  const { label, about, better } = meaning(metric, known)
  const format = written(metric)
  const [then, now] = [before, after ?? shown].map(measureOf)
  const value = now ? valueOf(now, metric) : null
  const past = then && now && alike(then, now, metric) ? valueOf(then, metric) : null
  const change = value !== null && past !== null ? value - past : undefined
  const urls = useMemo(
    () => new Set(b === id ? data.pages.map(({ url }) => url) : []),
    [b === id, data],
  )
  function compare(next: Choice) {
    setChosen(next)
    setPart(undefined)
  }
  /** Un point se compare à celui d’avant sur la courbe. Le premier sert de départ au deuxième. */
  function follow(target: number) {
    const rank = Math.max(
      1,
      points.findIndex((point) => point.id === target),
    )
    if (points[rank]) compare({ a: points[rank - 1].id, b: points[rank].id })
  }
  const earlier = after ? audits.slice(audits.indexOf(after) + 1) : []
  const name = (audit: Audit) =>
    [audit.server && new URL(audit.server).host, stamp(audit)].filter(Boolean).join(' · ')
  const chosenPart = loaded && (part ?? urgent(loaded.data))
  const same = [
    ['Problèmes inchangés', loaded?.data.persistent] as const,
    ['Partis avec leur page', loaded?.data.lost] as const,
  ].flatMap(([label, extent]) =>
    extent?.rules ? `${label} · ${number(extent.rules)} sur ${count(extent.urls, 'page')}.` : [],
  )

  if (ready && !shown)
    return (
      <section className="tracking">
        <h1>Suivi</h1>
        <p>Cet audit n’est plus dans l’historique. Ouvres-en un autre pour suivre ses changements.</p>
      </section>
    )
  return (
    <section className="tracking">
      <h1>Suivi</h1>
      <p>Choisis un point de la courbe pour voir ce qui a changé depuis l’audit précédent.</p>
      <div className="trackCard">
        <div className="trackHead">
          <select
            aria-label="Mesure à suivre"
            value={metric}
            onChange={(event) => setMetric(event.target.value)}
          >
            {Object.entries(totals).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
            {rules.length > 0 && (
              <optgroup label="Contrôles">
                {rules.map((code) => (
                  <option key={code} value={code}>
                    {known[code].title}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <span title={about}>{about}</span>
          {before && now && then && (
            <span data-trend={Math.sign((change ?? 0) * better)}>
              {change === undefined
                ? 'Pas d’écart calculé, les réglages diffèrent'
                : gapOf(metric, change) + ' ' + since(before, after ?? before)}
            </span>
          )}
          <strong>{value === null ? '—' : format(value)}</strong>
        </div>
        {points.length > 0 ? (
          <Curve
            points={points}
            name={label}
            format={format}
            percent={metric === 'health'}
            pair={before && after && { a: before.id, b: after.id }}
            choose={follow}
          />
        ) : (
          <div className="trackBlank">
            {!reading.loading && !reading.error && 'Cet audit ne permet pas cette mesure.'}
          </div>
        )}
        {reading.loading ? (
          <p role="status">
            Lecture des audits
            {wanted.length > batch &&
              ` · ${number(wanted.filter(measureOf).length)} sur ${number(wanted.length)}`}
          </p>
        ) : reading.error ? (
          <p role="alert">{reading.error} Rouvre cet écran pour réessayer.</p>
        ) : (
          left > 0 && (
            <p>
              {left > 1
                ? `${number(left)} audits de cette adresse ne sont pas sur la courbe. Ils n’ont pas les mêmes réglages, ou pas lu les mêmes données.`
                : 'Un audit de cette adresse n’est pas sur la courbe. Il n’a pas les mêmes réglages, ou pas lu les mêmes données.'}
            </p>
          )
        )}
      </div>
      {ready && audits.length < 2 ? (
        <div className="trackAlone">
          <TrendingUp size={26} />
          <h2>Un deuxième audit est nécessaire</h2>
          <p>
            Relance le crawl de cette adresse avec les mêmes réglages, ou laisse Sillage le refaire
            chaque jour ou chaque semaine.
          </p>
          <button className="export" onClick={() => go('planner')}>
            Planifier des visites
          </button>
        </div>
      ) : (
        after && (
          <>
            <div className="trackPair">
              <label>
                <span>Avant</span>
                <select
                  aria-label="Audit d’avant"
                  value={before?.id ?? ''}
                  onChange={(event) => compare({ a: +event.target.value, b: after.id })}
                >
                  {!before && (
                    <option value="">
                      {earlier.length ? 'Choisir un audit' : 'Aucun audit plus ancien'}
                    </option>
                  )}
                  {earlier.map((audit) => (
                    <option key={audit.id} value={audit.id}>
                      {name(audit)}
                    </option>
                  ))}
                </select>
              </label>
              <ArrowRight size={16} />
              <label>
                <span>Après</span>
                <select
                  aria-label="Audit d’après"
                  value={after.id}
                  onChange={(event) => {
                    const rank = audits.findIndex((audit) => audit.id === +event.target.value)
                    const next = audits[rank]
                    compare({ a: pickReference(audits.slice(rank + 1), next)?.id, b: next.id })
                  }}
                >
                  {audits.map((audit) => (
                    <option key={audit.id} value={audit.id}>
                      {name(audit)}
                    </option>
                  ))}
                </select>
              </label>
              {after.id !== id && (
                <button className="plainAction" onClick={() => open(after.id)}>
                  Ouvrir cet audit <ArrowUpRight size={14} />
                </button>
              )}
            </div>
            {!before && (
              <p>
                {earlier.length
                  ? 'Les audits précédents viennent d’un autre serveur. Pour comparer quand même, choisis-en un dans le menu « Avant ».'
                  : 'Aucun audit ne précède celui-ci. Choisis-en un plus récent dans le menu « Après ».'}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {before && !loaded && !error && <p role="status">Comparaison des deux audits…</p>}
          </>
        )
      )}
      {loaded && chosenPart && (
        <div className="trackResult" aria-busy={stale} inert={stale}>
          {loaded.data.notes.length > 0 && (
            <p className="trackWarning">
              <AlertCircle size={15} />
              <span>{loaded.data.notes.join(' ')}</span>
            </p>
          )}
          <div className="trackTiles">
            {(Object.keys(parts) as Part[]).map((key) => {
              const { urls, groups } = loaded.data.parts[key]
              const defects = key === 'new' || key === 'resolved'
              if (key === 'unknown' && !urls) return
              return (
                <button key={key} aria-pressed={key === chosenPart} onClick={() => setPart(key)}>
                  <span>{parts[key].label}</span>
                  <strong>
                    {number(defects ? new Set(groups.map(({ code }) => code)).size : urls)}{' '}
                    {defects && urls > 0 && <small>sur {count(urls, 'page')}</small>}
                  </strong>
                </button>
              )
            })}
          </div>
          <Groups
            key={[loaded.pair.a, loaded.pair.b, chosenPart].join()}
            groups={loaded.data.parts[chosenPart].groups}
            empty={parts[chosenPart].empty}
            rules={known}
            audit={audits.find((audit) => audit.id === loaded.pair.b)}
            urls={urls}
            inspect={inspect}
            show={loaded.pair.b === id ? (code) => go('technical', code) : undefined}
          />
          {same.length > 0 && (
            <p>
              {same.join(' ')}{' '}
              {loaded.pair.b === id && (
                <button className="plainAction" onClick={() => go('technical')}>
                  Voir l’audit technique
                </button>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

/** Ce qu’un ticket dit de l’audit qui a trouvé le problème. */
const facts = ({ seed, created, server }: Entry) => ({
  seed,
  created,
  server: server ? { origin: server } : undefined,
})

function Groups({
  groups,
  empty,
  rules,
  audit,
  urls,
  inspect,
  show,
}: {
  groups: Group[]
  empty: string
  rules: Rules
  /** Le second des deux audits. */
  audit?: Audit
  urls: Set<string>
  inspect: Props['inspect']
  /** Ouvrir ce contrôle dans l’audit technique. Absent si l’audit affiché est un autre. */
  show?: (code: string) => void
}) {
  const idOf = ({ change, code = '' }: Group) => change + ' ' + code
  const [selected, select] = useState(groups.length === 1 ? idOf(groups[0]) : '')
  useEscapeDetail(!!selected, () => select(''))
  if (!groups.length) return <p>{empty}</p>
  return (
    <div className="auditList">
      {groups.map((group) => {
        const { change, code, total, rows } = group
        const open = selected === idOf(group)
        const rule = code ? rules[code] : undefined
        const page = change as PageChange
        const severity = rule && priority[rule.severity]
        const Icon = severity?.Icon ?? pageIcons[page]
        const defect = rule && defectNotes[change]
        const note = rule ? defect?.note : pageNotes[change]
        const gone = change === 'resolved' || change === 'removed'
        const present = change === 'new' || change === 'unseen'
        return (
          <div className="auditControl" key={idOf(group)}>
            <button
              className="auditCols trackCols"
              aria-expanded={open}
              onClick={() => select(open ? '' : idOf(group))}
            >
              <span>
                <span
                  className="auditSeverity"
                  data-level={rule && !gone ? rule.severity : 'inactive'}
                  title={severity?.label}
                >
                  <Icon size={15} aria-label={severity?.label} aria-hidden={!severity} role="img" />
                </span>
                {rule?.title ?? pageTitles[page]}
                {defect && <small>{defect.suffix}</small>}
              </span>
              <span>{count(group.urls, 'page')}</span>
              <ChevronDown size={14} />
            </button>
            {open && (
              <div className="auditProofs">
                {note && <p>{note}</p>}
                {rule && present && (
                  <p>
                    <strong>À vérifier</strong> {rule.fix}
                  </p>
                )}
                {rule && code && present && audit && (
                  <div className="auditActions">
                    {show && (
                      <button className="plainAction" onClick={() => show(code)}>
                        <ListChecks size={14} /> Voir dans l’audit technique
                      </button>
                    )}
                    <CopyAction
                      text={ticket({ rule, proofs: rows, urls: group.urls, total }, facts(audit))}
                      label="Copier en ticket"
                    />
                  </div>
                )}
                <Proofs
                  proofs={rows}
                  total={total}
                  past={!!rule && (gone || change === 'unread')}
                  urls={urls}
                  inspect={inspect}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
