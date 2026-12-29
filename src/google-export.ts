// Fichiers enregistrés depuis le panneau Google, sans paramètre d’URL ni numéro de propriété.
import { GoogleError } from './google.ts'
import { googleTable, isLimited, type GoogleCell } from './google-insights.ts'
import type { GoogleAudit, GoogleReport, GoogleSource, GoogleView } from './google-types.ts'

const masked = <T>(value: T) =>
  typeof value === 'string' && /^https?:/i.test(value) ? value.split(/[?#]/, 1)[0] : value

/** Toutes les mesures. */
export function googleJson({ demo, rows, outside, queries, gsc, ga4, errors }: GoogleReport) {
  const source = (value?: GoogleSource) => value && { ...value, property: undefined }
  const report = {
    demo,
    redacted: true,
    gsc: source(gsc),
    ga4: source(ga4),
    errors,
    rows,
    outside,
    queries,
  }
  return JSON.stringify(report, (_key, value) => masked(value), 2) + '\n'
}

/** Le tableau d’une vue, avec toutes ses lignes et ses colonnes. */
export function googleCsv(data: GoogleAudit, report: GoogleReport, view: GoogleView) {
  const table = googleTable(data, report, view)
  if (!table?.lines.length) throw new GoogleError('Ce tableau est vide. Choisis une autre vue.')
  const { demo, errors } = report
  const partial = errors.length > 0 || isLimited(table)
  const cell = (value: GoogleCell | boolean) => {
    const text = String((typeof value === 'number' ? Number(value.toFixed(4)) : masked(value)) ?? '')
    // Une requête ou une adresse ne doit pas devenir une formule dans un tableur.
    const formula = typeof value === 'string' && /^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋＠－]/u.test(text)
    return '"' + (formula ? "'" : '') + text.replaceAll('"', '""') + '"'
  }
  const names = table.parts.flatMap(({ name }) => [name + ' · début', name + ' · fin'])
  const dates = table.parts.flatMap(({ start, end }) => [start, end])
  const header = ['demo', ...names, ...table.columns.map(({ label }) => label), 'partiel']
  const lines = table.lines.map(({ cells }) => [demo, ...dates, ...cells, partial])
  return [header, ...lines].map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n'
}
