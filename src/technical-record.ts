import type { graphIndex } from './insights.ts'
import type { AuditCode } from './technical-rules.ts'
import type { Page } from './types.ts'

export type Finding = { code: string; url: string; target?: string; evidence: string }
export type Graph = ReturnType<typeof graphIndex>

export const redirects = new Set([301, 302, 303, 307, 308])
/** La page n’existe plus. Un accès refusé ou une panne ne le disent pas. */
export const gone = new Set([404, 410])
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
// Un octet par couple règle/URL suffit, avec un bit par réponse obtenue.
const [clear, unread, failing, spared] = [1, 2, 4, 8]
export type State = 'outside' | 'clear' | 'unknown' | 'affected' | 'ignored'
function stateOf(seen: number): State {
  if (seen & failing) return 'affected'
  if (seen & unread) return 'unknown'
  if (seen & spared) return 'ignored'
  return seen & clear ? 'clear' : 'outside'
}

/** codes nomme les contrôles à noter. */
export function recorder<Code extends string = AuditCode>(
  codes: readonly string[],
  graph: Graph,
  sitemap: Set<string>,
  doubt?: (code: Code, url: string, failed: boolean, target?: string) => boolean,
) {
  const urls = new Set([...graph.pages.keys(), ...sitemap])
  const index = new Map(Array.from(urls, (url, i) => [url, i]))
  const rows = new Map(codes.map((code) => [code, new Uint8Array(index.size)]))
  const findings: Finding[] = []

  function check(
    code: Code,
    url: string,
    failed: boolean | undefined,
    evidence: string,
    target?: string,
  ) {
    if (failed !== undefined && doubt?.(code, url, failed, target)) failed = undefined
    rows.get(code)![index.get(url)!] |= failed ? failing : failed === undefined ? unread : clear
    if (failed) findings.push(target ? { code, url, evidence, target } : { code, url, evidence })
  }
  function unknown(url: string, codes: readonly Code[]) {
    for (const code of codes) check(code, url, undefined, '')
  }
  return { check, unknown, index, rows, findings }
}
export type Recorder = ReturnType<typeof recorder<AuditCode>>

/**
 * Bilan de ces réponses. Un constat que ignores désigne est rangé à part. L’adresse reste signalée tant
 * qu’il lui en reste un autre.
 */
export function tally(
  { index, rows, findings: all }: Pick<Recorder, 'index' | 'rows' | 'findings'>,
  ignores?: (finding: Finding) => boolean,
) {
  const findings = ignores ? all.filter((finding) => !ignores(finding)) : all
  const ignored = ignores ? all.filter(ignores) : []
  const seen = new Map(rows)
  for (const { code, url } of ignored) {
    if (seen.get(code) === rows.get(code)) seen.set(code, rows.get(code)!.slice())
    const row = seen.get(code)!
    const i = index.get(url)!
    row[i] = (row[i] & ~failing) | spared
  }
  if (ignored.length) for (const { code, url } of findings) seen.get(code)![index.get(url)!] |= failing
  const stats = Array.from(seen, ([code, row]) => {
    const count = { affected: 0, clear: 0, ignored: 0, unknown: 0, outside: 0 }
    for (const value of row) count[stateOf(value)]++
    const { affected, clear, ignored, unknown } = count
    return { code, checked: affected + clear + ignored, affected, ignored, unknown }
  })
  function known(code: string, url: string) {
    const i = index.get(url)
    return i === undefined ? 0 : (seen.get(code)?.[i] ?? 0)
  }
  const state = (code: string, url: string) => stateOf(known(code, url))
  /** Toutes les cibles de cette URL ont été vérifiées, en défaut ou non. */
  const thorough = (code: string, url: string) => known(code, url) > 0 && !(known(code, url) & unread)
  return { stats, findings, ignored, state, thorough }
}
