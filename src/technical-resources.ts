// Images, CSS et JavaScript du même site, quand leur contrôle a été demandé.
import { html, redirects, weight, type Recorder } from './technical-record.ts'
import { thresholds, type AuditCode } from './technical-rules.ts'
import { doubts } from './technical-server.ts'
import type { Crawl, PageResource } from './types.ts'

type Verdict = [code: AuditCode, failed: boolean | undefined, evidence: string]
const codes = [
  'image_broken',
  'image_heavy',
  'asset_broken',
  'asset_heavy',
  'asset_uncompressed',
  'asset_uncached',
  'resource_redirected',
  'resource_blocked',
] as const satisfies readonly AuditCode[]
// Un réglage du serveur touche presque tous les fichiers. Un constat par page suffit,
// avec leur nombre. La liste complète se consulte par fichier.
const perPage = new Set<AuditCode>(['asset_uncompressed', 'asset_uncached', 'resource_blocked'])
const labels = { image: 'Image', script: 'JavaScript', style: 'CSS' }
// Un serveur saturé ou en maintenance ne prouve pas que le fichier manque.
const temporary = new Set([429, 503])

/** last est la dernière réponse suivie, undefined si la fin des redirections n’est pas connue. */
function judge(file: PageResource, last: PageResource | undefined): Verdict[] {
  const label = labels[file.kind]
  const group = file.kind === 'image' ? 'image' : 'asset'
  const status = last?.status
  const broken =
    !last || status == null || temporary.has(status)
      ? undefined
      : status >= 400 || redirects.has(status) || last.html
  const received = last?.html
    ? 'page HTML reçue à la place du fichier'
    : last?.redirect
      ? 'redirections en boucle'
      : `HTTP ${status}${redirects.has(status ?? 0) ? ' sans destination exploitable' : ''}`
  const verdicts: Verdict[] = [
    [
      `${group}_broken`,
      broken,
      `${label} · ${received}${last === file || last?.redirect ? '' : ' après redirection'}`,
    ],
    [
      'resource_redirected',
      file.status === null ? undefined : redirects.has(file.status),
      `${label} · HTTP ${file.status}`,
    ],
    ['resource_blocked', file.blocked.length > 0, `${label} refusé à ${file.blocked.join(' et ')}`],
  ]
  if (broken) return verdicts
  const loaded = broken === false ? last : undefined
  const bytes = loaded?.bytes ?? undefined
  const size = `${label} · ${weight(bytes ?? 0)} transférés`
  verdicts.push([
    `${group}_heavy`,
    bytes === undefined ? undefined : bytes > thresholds.resourceBytes,
    size,
  ])
  if (group === 'image') return verdicts
  verdicts.push(
    [
      'asset_uncompressed',
      loaded?.compressed
        ? false
        : bytes === undefined
          ? undefined
          : bytes >= thresholds.compressibleBytes,
      size + ' sans compression, gzip proposé',
    ],
    ['asset_uncached', loaded && !loaded.cached, `${label} sans durée de cache valable`],
  )
  return verdicts
}

/** Fichiers du crawl dans l’ordre de leur contrôle. Les pages les désignent par leur position. */
export function judgedResources(data: Crawl) {
  const files = data.pages.flatMap((page) => page.resources?.checked ?? [])
  const byUrl = new Map(files.map((file) => [file.url, file]))
  // Un serveur de développement ne règle ni la compression ni le cache du site en ligne.
  const doubt = doubts(data)
  return files.map((file) => {
    const seen = new Set<PageResource>()
    let last: PageResource | undefined = file
    while (last?.redirect && !seen.has(last)) {
      seen.add(last)
      last = byUrl.get(last.redirect)
    }
    // S’il reste une redirection, elle ramène à une adresse déjà suivie.
    const verdicts = judge(file, last).map(([code, failed, evidence]): Verdict => {
      const known = failed !== undefined && !doubt?.(code, file.url, failed)
      return [code, known ? failed : undefined, evidence]
    })
    return { file, verdicts }
  })
}

export function checkResources(data: Crawl, { check, unknown }: Recorder) {
  const files = judgedResources(data)
  for (const page of data.pages) {
    if (!html(page)) continue
    const { url, resources } = page
    // Une liste complète et vide constitue un résultat connu.
    if (!resources || resources.unchecked) unknown(url, codes)
    else for (const code of codes) check(code, url, false, '')
    const grouped = new Map<AuditCode, { evidence: string; target: string; count: number }>()
    for (const position of resources?.used ?? []) {
      const entry = files[position]
      if (!entry) {
        unknown(url, codes)
        continue
      }
      const target = entry.file.url
      for (const [code, failed, evidence] of entry.verdicts) {
        const group = grouped.get(code)
        if (!failed || !perPage.has(code)) check(code, url, failed, evidence, target)
        else if (group) group.count++
        else grouped.set(code, { evidence, target, count: 1 })
      }
    }
    for (const [code, { evidence, target, count }] of grouped)
      check(
        code,
        url,
        true,
        evidence + (count > 1 ? ` · ${count} fichiers sur cette page` : ''),
        target,
      )
  }
}
