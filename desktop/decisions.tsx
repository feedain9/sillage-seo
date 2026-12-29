// Ce que la personne ignore ou dit avoir corrigé, avec de quoi revenir en arrière.
import { useMemo, useState, type ReactNode } from 'react'
import {
  Check,
  CircleCheck,
  CircleQuestionMark,
  EyeOff,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import { progresses, type Correction, type Progress } from '../src/corrections.ts'
import { ideaCode, ideaTitle } from '../src/linking.ts'
import type { Report } from '../src/technical-audit.ts'
import { designates, keyOf, restore, unmark, type Mark, type Target } from '../src/triage.ts'
import { decodedText } from '../src/urls.ts'
import { Pager } from './pager.tsx'
import type { Sorting } from './use-triage.ts'

const pageSize = 20
const count = (n: number, one: string) => n.toLocaleString('fr-FR') + ' ' + one + (n > 1 ? 's' : '')
const day = (at: string) => new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })

/** Ce que l’audit ouvert dit d’une correction annoncée, en deux mots puis en une phrase. */
const verdicts: Record<Progress, { Icon: LucideIcon; short: string; long: string }> = {
  pending: { Icon: Check, short: 'Fait', long: 'Le prochain crawl dira si c’est corrigé.' },
  present: {
    Icon: TriangleAlert,
    short: 'Encore signalé',
    long: 'Cet audit, plus récent, le signale encore.',
  },
  unknown: {
    Icon: CircleQuestionMark,
    short: 'Non vérifié',
    long: 'Cet audit ne permet pas de le vérifier.',
  },
  fixed: { Icon: CircleCheck, short: 'Corrigé', long: 'Cet audit le confirme.' },
}
export const explained = ({ at }: Mark, progress: Progress) =>
  `Marqué fait le ${day(at)}. ${verdicts[progress].long}`
export function Verdict({ progress, text }: { progress: Progress; text?: string }) {
  const { Icon, short } = verdicts[progress]
  return (
    <span className="verdict" data-progress={progress}>
      <Icon size={13} />
      {text ?? short}
    </span>
  )
}

/** Bilan des corrections annoncées, par exemple « 3 vérifiées, 1 encore signalée ». */
export function summary(done: Correction[]) {
  const words: Record<Progress, (many: string) => string> = {
    fixed: (s) => 'vérifiée' + s,
    present: (s) => 'encore signalée' + s,
    unknown: (s) => 'non vérifiée' + s,
    pending: () => 'à vérifier au prochain crawl',
  }
  return (['fixed', 'present', 'unknown', 'pending'] as const)
    .flatMap((progress) => {
      const { length } = done.filter((item) => item.progress === progress)
      return length ? `${length.toLocaleString('fr-FR')} ${words[progress](length > 1 ? 's' : '')}` : []
    })
    .join(', ')
}

/** Constats qu’une décision ou une marque désigne. */
function Extent({ url, target, path }: Target) {
  if (path) return <>Dossier {decodedText(path)}</>
  if (url && target)
    return (
      <>
        <bdi>{url}</bdi> → <bdi>{target}</bdi>
      </>
    )
  if (target)
    return (
      <>
        Cible <bdi>{target}</bdi>, sur toutes les pages
      </>
    )
  return url ? <bdi>{url}</bdi> : <>Tout le contrôle</>
}

type Props = {
  report: Report
  sorting: Sorting
  /** Filtres de l’écran. */
  matches: (category: string | undefined, ...texts: (string | undefined)[]) => boolean
}
const texts = ({ code, url, target, path }: Target) => [code, url, target, path]

function List<T extends Target>({
  rows,
  title,
  empty,
  children,
}: {
  rows: T[]
  title: (count: string, many: string) => string
  empty: string
  children: (row: T) => ReactNode
}) {
  const [asked, setOffset] = useState(0)
  // Une décision retirée peut vider la dernière page.
  const offset = Math.min(asked, Math.floor(Math.max(0, rows.length - 1) / pageSize) * pageSize)
  return (
    <div className="auditList decisions">
      <div className="auditCols">
        <span>{title(rows.length.toLocaleString('fr-FR'), rows.length > 1 ? 's' : '')}</span>
        <Pager offset={offset} size={pageSize} total={rows.length} move={setOffset} what="Décisions" />
      </div>
      {rows.slice(offset, offset + pageSize).map((row) => (
        <div className="decision" key={keyOf(row)}>
          {children(row)}
        </div>
      ))}
      {!rows.length && <p>{empty}</p>}
    </div>
  )
}

export function IgnoredList({ report, sorting, matches, origin }: Props & { origin: string }) {
  const { triage, ready, change } = sorting
  const titleOf = ({ code }: Target) =>
    !code ? 'Tous les contrôles' : code === ideaCode ? ideaTitle : (report.rules[code]?.title ?? code)
  const rows = triage.ignored
    .toReversed()
    .filter((row) =>
      matches(report.rules[row.code!]?.category, row.code && titleOf(row), ...texts(row)),
    )
  return (
    <List
      rows={rows}
      title={(count, s) => `${count} décision${s}`}
      empty="Rien d’ignoré avec ces critères."
    >
      {(row) => (
        <>
          <EyeOff size={15} />
          <div>
            <strong>{titleOf(row)}</strong>
            <span>
              <Extent {...row} />
            </span>
          </div>
          {/* Ces idées ne sont pas des constats de l’audit. */}
          {row.code !== ideaCode && <Hidden report={report} target={row} origin={origin} />}
          <button
            className="plainAction"
            disabled={!ready}
            onClick={() => change((triage) => restore(triage, row))}
          >
            Rétablir
          </button>
        </>
      )}
    </List>
  )
}
/** Constats que cette décision cache dans l’audit ouvert. À zéro, elle ne sert peut-être plus. */
function Hidden({ report, target, origin }: { report: Report; target: Target; origin: string }) {
  const hidden = useMemo(
    () => report.ignored.filter(designates([target], origin)!).length,
    [report, target, origin],
  )
  return <span>{hidden ? count(hidden, 'constat') : 'Aucun constat ici'}</span>
}

const urgency: Progress[] = ['present', 'unknown', 'pending', 'fixed']
export function DoneList({ report, sorting, matches, done }: Props & { done: Correction[] }) {
  const { triage, ready, change } = sorting
  const known = new Map(done.map((item) => [keyOf(item), item.progress]))
  const rank = (mark: Mark) => {
    const progress = known.get(keyOf(mark))
    return progress ? urgency.indexOf(progress) : progresses.length
  }
  const rows = triage.done
    .toReversed()
    .filter((row) =>
      matches(report.rules[row.code]?.category, report.rules[row.code]?.title, ...texts(row)),
    )
    .sort((a, b) => rank(a) - rank(b))
  return (
    <List
      rows={rows}
      title={(count, s) => `${count} correction${s} annoncée${s}`}
      empty="Aucune correction annoncée avec ces critères."
    >
      {(row) => {
        const progress = known.get(keyOf(row))
        return (
          <>
            <Check size={15} />
            <div>
              <strong>{report.rules[row.code]?.title ?? row.code}</strong>
              <span>
                <Extent {...row} />
              </span>
              <span>
                {progress
                  ? explained(row, progress)
                  : `Marqué fait le ${day(row.at)}. ${report.rules[row.code] ? 'Tu l’ignores depuis.' : 'Ce contrôle n’existe plus.'}`}
              </span>
            </div>
            {progress && <Verdict progress={progress} />}
            <button
              className="plainAction"
              disabled={!ready}
              onClick={() => change((triage) => unmark(triage, row))}
            >
              Remettre à faire
            </button>
          </>
        )
      }}
    </List>
  )
}
