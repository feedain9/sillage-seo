import { useDeferredValue, useMemo } from 'react'
import { ChevronRight, EyeOff, Undo2 } from 'lucide-react'
import type { Finding } from '../src/technical-audit.ts'
import { ignore, restore, sameTarget } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import { priority } from './priority.ts'
import { audited, type Sorting } from './use-triage.ts'

type Props = {
  data: Crawl
  url: string
  sorting: Sorting
  /** Ouvrir l’audit technique sur ce contrôle. */
  open: (code: string) => void
}
const count = (n: number, one: string) => n.toLocaleString('fr-FR') + ' ' + one + (n > 1 ? 's' : '')

/** Contrôles qui signalent cette page, du plus grave au moins grave. */
export function PageProblems({ data, url, sorting, open }: Props) {
  const { triage, ready, loading, error, change } = sorting
  // La fiche s’affiche tout de suite. Le premier audit d’un gros site demande un instant de plus.
  const shown = useDeferredValue(!loading, false)
  const found = useMemo(() => {
    if (!shown) return
    const { findings, ignored, rules, stats, dismissed, state } = audited(data, triage)
    const groups = new Map<string, Finding[]>()
    for (const finding of findings) {
      if (finding.url !== url) continue
      const group = groups.get(finding.code)
      if (group) group.push(finding)
      else groups.set(finding.code, [finding])
    }
    const rows = Array.from(groups, ([code, proofs]) => ({ code, proofs, ...rules[code] })).sort(
      (a, b) =>
        priority[a.severity].level - priority[b.severity].level || a.title.localeCompare(b.title, 'fr'),
    )
    const unknown = stats.filter(({ code }) => !dismissed.has(code) && state(code, url) === 'unknown')
    return {
      rows,
      ignored: ignored.filter((finding) => finding.url === url).length,
      unknown: unknown.length,
    }
  }, [shown, data, url, triage.ignored, triage.rules])
  if (!found) return
  const { rows, ignored, unknown } = found
  const away = triage.ignored.some((target) => sameTarget(target, { url }))
  const left = [
    ignored > 0 && `${count(ignored, 'constat')} ${ignored > 1 ? 'ignorés' : 'ignoré'}`,
    unknown > 0 && `${count(unknown, 'contrôle')} sans données suffisantes`,
  ].filter(Boolean)
  return (
    <div className="pageProblems">
      <div>
        <h3>Problèmes · {rows.length}</h3>
        <button
          className="plainAction"
          disabled={!ready}
          onClick={() => change((triage) => (away ? restore : ignore)(triage, { url }))}
        >
          {away ? <Undo2 size={14} /> : <EyeOff size={14} />}
          {away ? 'Rétablir cette page' : 'Ignorer cette page'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {rows.map(({ code, title, severity, proofs }) => {
        const { Icon, label } = priority[severity]
        return (
          <button key={code} className="target" title="Voir ce contrôle" onClick={() => open(code)}>
            <span className="auditSeverity" data-level={severity}>
              <Icon size={15} aria-label={label} role="img" />
            </span>
            <span>
              {title}
              <small>{proofs.length > 1 ? count(proofs.length, 'constat') : proofs[0].evidence}</small>
            </span>
            <ChevronRight size={14} />
          </button>
        )
      })}
      {away ? (
        <p>Cette page est ignorée dans l’audit technique, la santé, le suivi et les rapports.</p>
      ) : (
        !rows.length && <p>Aucun contrôle ne signale cette page.</p>
      )}
      {left.length > 0 && <p>{left.join(' · ')}</p>}
    </div>
  )
}
