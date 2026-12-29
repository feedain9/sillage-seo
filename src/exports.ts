import { evaluate } from './compare.ts'
import type { Comparison, Rule } from './contracts.ts'

// Le masquage se fait après la comparaison. Deux URL de même chemin
// mais de paramètres différents restent deux observations.
export function withoutQuery(url: string) {
  return url.split(/[?#]/, 1)[0]
}

/** Adresse d’un texte à partager. Ses paramètres désignent parfois la page, « ?… » dit donc qu’il en manque. */
export const shortened = (url: string) => withoutQuery(url) + (/^[^#]*\?./.test(url) ? '?…' : '')

function maskText(text: string) {
  return text.replace(/(?:https?:\/\/|\/)\S+/giu, withoutQuery)
}

function csvCell(value: string | number | boolean | null) {
  const raw = String(value ?? '')
  // Les guillemets CSV seuls n'empêchent pas l'interprétation d'une formule.
  const formula = /^[\t\r\n]|^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋＠－]/u.test(raw)
  return '"' + (formula ? "'" : '') + raw.replaceAll('"', '""') + '"'
}

export function exportComparison(
  diff: Comparison,
  rule: Rule,
  format: 'csv' | 'json',
  redact: boolean,
): string {
  const verdict = evaluate(diff, rule)
  const seed = redact ? withoutQuery(diff.seed) : diff.seed
  const name = redact ? maskText(rule.name) : rule.name
  const notes = redact ? diff.notes.map(maskText) : diff.notes
  const rows = redact
    ? diff.rows.map((row) => ({
        ...row,
        source: withoutQuery(row.source),
        target: withoutQuery(row.target),
        reason: maskText(row.reason),
      }))
    : diff.rows
  const verification =
    'Relancer le crawl avec le même périmètre et comparer les deux audits avec la règle fournie.'
  if (format === 'json') {
    return JSON.stringify(
      {
        ...diff,
        seed,
        notes,
        rows,
        rule: { ...rule, name },
        verdict,
        redacted: redact,
        verification,
      },
      null,
      2,
    )
  }
  if (format !== 'csv') throw new Error('Format d’export inconnu.')

  const summary = {
    seed,
    beforeDate: diff.before,
    afterDate: diff.after,
    check: diff.check,
    ruleVersion: rule.version,
    ruleName: name,
    threshold: verdict.threshold,
    newCount: verdict.count,
    verdict: verdict.status,
    partial: diff.partial,
    notes: notes.join(' · '),
    redacted: redact,
    verification,
  }
  const header = ['source', 'target', 'change', 'before', 'after', 'reason', ...Object.keys(summary)]
  const context = Object.values(summary)
  const lines = [header.map(csvCell).join(',')]
  // Même sans différence, conserver le verdict et les réserves de couverture.
  for (const row of rows.length ? rows : [null]) {
    const fields = [
      row?.source,
      row?.target,
      row?.change,
      row?.before,
      row?.after,
      row?.reason,
      ...context,
    ]
    lines.push(fields.map((value) => csvCell(value ?? null)).join(','))
  }
  return lines.join('\r\n') + '\r\n'
}
