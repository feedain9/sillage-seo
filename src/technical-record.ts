import type { graphIndex } from './insights.ts'
import { auditRules, type AuditCode } from './technical-rules.ts'
import type { doubts } from './technical-server.ts'
import type { Page } from './types.ts'

export type Finding = { code: string; url: string; target?: string; evidence: string }
export type Graph = ReturnType<typeof graphIndex>

export const redirects = new Set([301, 302, 303, 307, 308])
export const html = (p: Page) =>
  !p.error && p.status === 200 && /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(p.contentType)
export const isRedirect = (p: Page) => !p.error && redirects.has(p.status ?? 0)
export const hasOtherCanonical = (p: Page) => !!p.canonical && p.canonical !== p.url
/** Page qui peut figurer dans un index. Les doublons et la densité n’ont d’intérêt que pour elle. */
export const indexable = (p: Page) => html(p) && !p.noindex && !hasOtherCanonical(p)

export function weight(bytes: number) {
  return bytes < 1024 * 1024
    ? Math.round(bytes / 1024) + ' Kio'
    : (bytes / 1024 / 1024).toFixed(1).replace('.', ',') + ' Mio'
}

// Une URL peut avoir plusieurs cibles. Un échec observé suffit pour confirmer
// un problème. Sinon, une seule cible non vérifiée empêche de conclure.
// Un octet par couple règle/URL suffit, y compris pour comparer deux captures.
const states = ['outside', 'clear', 'unknown', 'affected'] as const
export function recorder(graph: Graph, sitemap: Set<string>, doubt?: ReturnType<typeof doubts>) {
  const urls = new Set([...graph.pages.keys(), ...sitemap])
  const index = new Map(Array.from(urls, (url, i) => [url, i]))
  const coverage = new Map(Object.keys(auditRules).map((code) => [code, new Uint8Array(index.size)]))
  const findings: Finding[] = []

  function check(
    code: AuditCode,
    url: string,
    failed: boolean | undefined,
    evidence: string,
    target?: string,
  ) {
    if (failed !== undefined && doubt?.(code, url, failed, target)) failed = undefined
    const row = coverage.get(code)!
    const i = index.get(url)!
    row[i] = Math.max(row[i], failed ? 3 : failed === undefined ? 2 : 1)
    if (failed) findings.push(target ? { code, url, evidence, target } : { code, url, evidence })
  }
  function unknown(url: string, codes: readonly AuditCode[]) {
    for (const code of codes) check(code, url, undefined, '')
  }
  function state(code: string, url: string) {
    const i = index.get(url)
    return states[i === undefined ? 0 : (coverage.get(code)?.[i] ?? 0)]
  }
  function result() {
    const stats = Array.from(coverage, ([code, row]) => {
      let checked = 0,
        affected = 0,
        unknown = 0
      for (const value of row) {
        if (value === 1 || value === 3) checked++
        if (value === 3) affected++
        if (value === 2) unknown++
      }
      return { code, checked, affected, unknown }
    })
    return { stats, findings, state }
  }
  return { check, unknown, result }
}
export type Recorder = ReturnType<typeof recorder>
