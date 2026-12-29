import { audit, labels, type Filter } from './audit.ts'
import { compare, evaluate } from './compare.ts'
import { defaultRule, type Change, type Check } from './contracts.ts'
import { partialReasons } from './coverage.ts'
import { graphIndex, insights } from './insights.ts'
import { httpFields, technicalFields } from './technical-collect.ts'
import { judgedResources } from './technical-resources.ts'
import { canonicalElsewhere, serverNotes } from './technical-server.ts'
import type { Crawl, Page, PageLink } from './types.ts'
import { scopeNotes } from './scope.ts'
import { mapping } from './urls.ts'

const extraLabels = {
  multipleH1: 'Plusieurs H1',
  duplicateContent: 'Textes identiques',
  loop: 'Boucles de redirection',
  orphan: 'Pages du sitemap sans lien entrant observé',
  outsideSitemap: 'Pages HTML absentes du sitemap',
  otherCanonical: 'Canonique différente de l’URL',
}
export const queryLabels = { ...labels, ...extraLabels }
export type PageFilter = keyof typeof queryLabels
type Issue = Exclude<PageFilter, 'all' | 'success'>
const advice: Record<Issue, string> = {
  broken: 'Vérifie le statut, puis corrige le lien ou rétablis la ressource.',
  incoming: 'Remplace ou supprime les liens vers des cibles en erreur.',
  notFound: 'Rétablis la page ou mets à jour ses liens entrants vers une destination pertinente.',
  incoming404: 'Corrige les liens internes vers les pages en 404.',
  redirects: 'Vérifie la destination et pointe directement vers l’URL finale.',
  noindex: 'Confirme que l’exclusion est voulue. L’indexation réelle reste inconnue.',
  title: 'Rédige un titre unique qui décrit la page.',
  duplicate: 'Distingue les titres des pages ayant des intentions différentes.',
  description: 'Ajoute une description qui résume cette page.',
  h1: 'Vérifie le rendu de la page et la présence de son titre principal.',
  canonical: 'Vérifie les variantes de cette page avant de choisir une URL canonique.',
  robots: 'Confirme que robots.txt doit bloquer cette URL.',
  failed: 'Vérifie la disponibilité de la page et relance le crawl.',
  multipleH1: 'Vérifie la hiérarchie des titres. Plusieurs H1 ne prouvent pas une erreur.',
  duplicateContent: 'Compare les textes et vérifie les canoniques avant de regrouper les URL.',
  loop: 'Supprime le cycle et vise une destination finale en succès HTTP.',
  orphan: 'Cherche un lien dans la navigation puis confirme avec un crawl plus complet.',
  outsideSitemap: 'Vérifie si cette page a sa place dans le sitemap.',
  otherCanonical: 'Confirme que la page désignée est bien la version préférée.',
}
// Un fichier importé peut contenir des champs inconnus. Seuls ceux du contrat sont transmis.
function pick<T extends object>(value: T, fields: Record<keyof T, unknown>) {
  const keys = Object.keys(fields) as (keyof T)[]
  return Object.fromEntries(keys.map((key) => [key, value[key]]))
}
export const issueKeys = Object.keys(advice) as Issue[]
export const sortFields = [
  'url',
  'status',
  'depth',
  'incoming',
  'outgoing',
  'words',
  'titleLength',
  'descriptionLength',
  'h1Count',
] as const
export const sections = [
  'chains',
  'loops',
  'duplicates',
  'orphans',
  'unverified',
  'outside',
  'issues',
  'errors',
  'resources',
] as const
export const families = ['1xx', '2xx', '3xx', '4xx', '5xx'] as const
type Sort = (typeof sortFields)[number]
export type Window = { offset?: number; limit?: number }
export type PageQuery = Window & {
  filters?: PageFilter[]
  anyFilters?: PageFilter[]
  exclude?: PageFilter[]
  status?: number[]
  linksToStatus?: number[]
  family?: (typeof families)[number]
  urlContains?: string
  pathPrefix?: string
  titleContains?: string
  descriptionContains?: string
  h1Contains?: string
  text?: string
  htmlOnly?: boolean
  inSitemap?: boolean
  minDepth?: number
  maxDepth?: number
  minWords?: number
  maxWords?: number
  minIncoming?: number
  maxIncoming?: number
  minOutgoing?: number
  maxOutgoing?: number
  minTitleLength?: number
  maxTitleLength?: number
  minDescriptionLength?: number
  maxDescriptionLength?: number
  minH1Count?: number
  maxH1Count?: number
  orderBy?: Sort
  direction?: 'asc' | 'desc'
}
export function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export const maxResults = 50
// Un groupe de milliers d’URL ou des titres anormalement longs ne doivent pas
// saturer une réponse. Le client reprend à la première ligne réellement omise.
export function paginate<T, U>(
  items: T[],
  { offset = 0, limit = 20 }: Window,
  project: (item: T, i: number) => U,
) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > maxResults
  )
    throw new Error('Pagination invalide.')
  const rows: U[] = []
  let size = 0
  for (let i = offset; i < Math.min(items.length, offset + limit); i++) {
    const row = project(items[i], i)
    size += JSON.stringify(row).length
    if (rows.length && size > 30000) break
    rows.push(row)
  }
  const next = offset + rows.length
  return { total: items.length, offset, nextOffset: next < items.length ? next : null, rows }
}

function html(page: Page) {
  return !page.error && page.status === 200 && /html/i.test(page.contentType)
}
function range(n: number | undefined, min?: number, max?: number) {
  return (
    (min === undefined || (n !== undefined && n >= min)) &&
    (max === undefined || (n !== undefined && n <= max))
  )
}
function includes(field: string, term?: string) {
  return !term || normalize(field).includes(normalize(term))
}
function trim(value: string, limit = 512) {
  return value.length > limit ? value.slice(0, limit) + '…' : value
}
function finding(code: Issue) {
  return { code, label: queryLabels[code], recommendation: advice[code] }
}
const unlinked =
  'Cette visite ne suivait pas tous les liens du site. Elle ne peut pas dire quelles pages n’en reçoivent aucun.'

/** Index partagé par les outils et le chat. Les identifiants sont locaux à une capture. */
export function createQuery(data: Crawl, includeQuery = false) {
  const graph = graphIndex(data)
  const report = insights(data, graph)
  const sitemap = data.sitemap && new Set(data.sitemap.urls)
  const groups = audit(data).groups
  const memberships = new Map<Page, Set<PageFilter>>()
  const ids = new Map<string, string>()
  data.pages.forEach((page, i) => {
    ids.set(page.url, 'p' + (i + 1))
    memberships.set(page, new Set())
  })
  for (const key of Object.keys(groups) as Filter[]) {
    for (const page of groups[key]) memberships.get(page)!.add(key)
  }
  function mark(urls: string[], key: PageFilter) {
    for (const url of urls) {
      const page = graph.pages.get(url)
      if (page) memberships.get(page)!.add(key)
    }
  }
  for (const duplicate of report.duplicates) mark(duplicate.urls, 'duplicateContent')
  for (const loop of report.loops) mark(loop, 'loop')
  mark(report.sitemap?.orphans ?? [], 'orphan')
  mark(report.sitemap?.outside ?? [], 'outsideSitemap')
  const elsewhere = canonicalElsewhere(data)
  for (const page of data.pages) {
    if (!html(page)) continue
    if (page.h1.length > 1) memberships.get(page)!.add('multipleH1')
    if (elsewhere(page)) memberships.get(page)!.add('otherCanonical')
  }
  const partial = Boolean(
    data.truncated ||
    data.reasons?.length ||
    !data.pages.some((p) => p.status !== null && !p.error) ||
    data.pages.some(
      (p) => p.linksTruncated || ((p.status === null || p.error) && p.error !== 'robots'),
    ),
  )
  const urlOf = (url: string) => (includeQuery ? url : url.split(/[?#]/, 1)[0])
  const visible = (value: string) =>
    includeQuery ? value : value.replace(/(?:https?:\/\/|\/)\S+/giu, urlOf)
  const excerpt = (value: string, n?: number) => trim(visible(value), n)
  const { server } = data
  const notes = scopeNotes(data, !includeQuery)
  const { home } = mapping(new URL(data.seed).origin, server)
  const meta = {
    seed: urlOf(data.seed),
    ...(server ? { server: server.origin } : {}),
    created: data.created ?? null,
    partial,
    redacted: !includeQuery,
    coverage: partialReasons(data),
    ...(notes.length ? { scope: notes } : {}),
  }
  function locate(value: string) {
    if (/^p[1-9]\d*$/.test(value)) {
      const page = data.pages[Number(value.slice(1)) - 1]
      if (page) return page
    }
    const given = URL.parse(value, data.seed)
    if (given) {
      // L’agent peut citer l’adresse du serveur. Les pages portent celle du site.
      const url = home(given)
      url.hash = ''
      const matches = data.pages.filter((p) => urlOf(p.url) === url.href)
      if (matches.length > 1)
        throw new Error(
          'Cette adresse correspond à plusieurs URL. Utilise l’identifiant de list_pages.',
        )
      if (matches.length === 1) return matches[0]
    }
    throw new Error('Page absente de la capture. Utilise un identifiant de list_pages.')
  }
  const incoming = (page: Page) => graph.incoming.get(page.url)?.length ?? 0
  const outgoing = (page: Page) => graph.outgoing.get(page.url)?.length ?? 0
  const reference = (url: string) => ({
    id: ids.get(url) ?? null,
    url: urlOf(url),
    status: graph.pages.get(url)?.status ?? null,
  })
  type Resource = ReturnType<typeof judgedResources>[number] & { pages: string[] }
  let resources: Resource[] | undefined
  /** Fichiers contrôlés, avec les pages qui les appellent. */
  function resourceList() {
    if (resources) return resources
    resources = judgedResources(data).map((entry) => ({ ...entry, pages: [] }))
    for (const page of data.pages)
      for (const position of page.resources?.used ?? []) resources[position]?.pages.push(page.url)
    return resources
  }
  let outbound: PageLink[] | undefined
  /** Liens contrôlés vers d’autres sites. Les pages les désignent par leur position. */
  const outboundList = () => (outbound ??= data.pages.flatMap((page) => page.outbound?.checked ?? []))
  const outboundRow = ({ url, status, error }: PageLink) => ({ url: urlOf(url), status, error })
  const problems = ({ verdicts }: Resource) =>
    verdicts.filter(([, failed]) => failed).map(([code]) => code)
  function resourceRow(entry: Resource) {
    const { url, kind, status, error, redirect, bytes, compressed, cached } = entry.file
    return {
      url: urlOf(url),
      kind,
      status,
      error,
      redirect: urlOf(redirect),
      bytes,
      compressed,
      cached,
      problems: problems(entry),
    }
  }
  function row(page: Page) {
    return {
      ...reference(page.url),
      depth: page.depth,
      contentType: excerpt(page.contentType, 100),
      error: excerpt(page.error, 100),
      title: excerpt(page.title),
      titleLength: page.title.length,
      description: excerpt(page.description),
      descriptionLength: page.description.length,
      h1: page.h1.slice(0, 3).map((text) => excerpt(text, 256)),
      h1Count: page.h1.length,
      canonical: urlOf(page.canonical),
      noindex: page.noindex,
      redirect: urlOf(page.redirect),
      words: page.wordCount ?? null,
      incoming: incoming(page),
      outgoing: outgoing(page),
      linksTruncated: page.linksTruncated ?? false,
      inSitemap: sitemap?.has(page.url) ?? null,
      issues: issueKeys.filter((code) => memberships.get(page)!.has(code)),
    }
  }
  function summary() {
    const statuses: Record<string, number> = {}
    for (const page of data.pages) {
      const key = String(page.status ?? 'unknown')
      statuses[key] = (statuses[key] ?? 0) + 1
    }
    const s = report.sitemap
    const checked = data.pages.flatMap((p) => p.resources ?? [])
    const controls = data.pages.flatMap((p) => p.outbound ?? [])
    return {
      ...meta,
      ...(server ? { notes: serverNotes(data) } : {}),
      javascript: !!data.javascript,
      mobile: !!data.mobile,
      resources: checked.length
        ? {
            checked: resourceList().length,
            withProblems: resourceList().filter((entry) => problems(entry).length).length,
            pagesWithUnchecked: checked.filter((r) => r.unchecked > 0).length,
            pagesWithExternal: checked.filter((r) => r.external > 0).length,
          }
        : null,
      externalLinks: controls.length
        ? {
            checked: outboundList().length,
            unverified: outboundList().filter((link) => link.status === null).length,
            pagesWithUnchecked: controls.filter((o) => o.unchecked > 0).length,
          }
        : null,
      pages: data.pages.length,
      statuses,
      html: data.pages.filter(html).length,
      links: report.links,
      chains: report.chains.length,
      loops: report.loops.length,
      hashed: report.hashed,
      duplicateGroups: report.duplicates.length,
      sitemap: s && {
        total: s.total,
        covered: s.covered,
        orphans: s.orphans?.length ?? null,
        unverified: s.unverified.length,
        outside: s.outside.length,
        issues: s.issues.length,
        errors: s.errors.length,
        skipped: s.skipped,
        files: s.files,
      },
    }
  }
  function issues() {
    return {
      ...meta,
      groups: issueKeys
        .map((code) => {
          const matches = data.pages.filter((p) => memberships.get(p)!.has(code))
          return {
            ...finding(code),
            count: matches.length,
            examples: matches.slice(0, 3).map((p) => ids.get(p.url)!),
          }
        })
        .filter((g) => g.count > 0)
        .sort((a, b) => b.count - a.count),
    }
  }
  function select(q: PageQuery) {
    const used = [...(q.filters ?? []), ...(q.anyFilters ?? []), ...(q.exclude ?? [])]
    if (
      !sitemap &&
      (q.inSitemap !== undefined || used.some((key) => key === 'orphan' || key === 'outsideSitemap'))
    )
      throw new Error('Aucun sitemap disponible pour ce crawl.')
    if (sitemap && !report.sitemap?.orphans && used.includes('orphan')) throw new Error(unlinked)
    if (!report.hashed && used.includes('duplicateContent'))
      throw new Error('Aucune empreinte de texte disponible pour ce crawl.')
    const matches = data.pages.filter((p) => {
      const group = memberships.get(p)!
      if (
        q.filters?.some((k) => !group.has(k)) ||
        q.exclude?.some((k) => group.has(k)) ||
        (q.anyFilters?.length && !q.anyFilters.some((k) => group.has(k)))
      )
        return false
      if (q.status?.length && (p.status === null || !q.status.includes(p.status))) return false
      if (
        q.linksToStatus?.length &&
        !p.links.some((url) => q.linksToStatus!.includes(graph.pages.get(url)?.status ?? 0))
      )
        return false
      if (q.family && String(p.status)[0] !== q.family[0]) return false
      if (q.htmlOnly && !html(p)) return false
      if (q.inSitemap !== undefined && q.inSitemap !== sitemap?.has(p.url)) return false
      if (q.pathPrefix && !new URL(p.url).pathname.startsWith(q.pathPrefix)) return false
      if (
        (q.urlContains && !includes(urlOf(p.url), q.urlContains)) ||
        (q.titleContains && !includes(visible(p.title), q.titleContains)) ||
        (q.descriptionContains && !includes(visible(p.description), q.descriptionContains))
      )
        return false
      if (q.h1Contains && !p.h1.some((h) => includes(visible(h), q.h1Contains))) return false
      if (
        q.text &&
        ![urlOf(p.url), visible(p.title), visible(p.description), ...p.h1.map((h) => visible(h))].some(
          (v) => includes(v, q.text),
        )
      )
        return false
      return (
        range(p.depth, q.minDepth, q.maxDepth) &&
        range(p.wordCount, q.minWords, q.maxWords) &&
        range(incoming(p), q.minIncoming, q.maxIncoming) &&
        range(outgoing(p), q.minOutgoing, q.maxOutgoing) &&
        range(html(p) ? p.title.length : undefined, q.minTitleLength, q.maxTitleLength) &&
        range(
          html(p) ? p.description.length : undefined,
          q.minDescriptionLength,
          q.maxDescriptionLength,
        ) &&
        range(html(p) ? p.h1.length : undefined, q.minH1Count, q.maxH1Count)
      )
    })
    if (q.orderBy) {
      const sort: Record<Sort, (p: Page) => number | string | null> = {
        url: (p) => urlOf(p.url),
        status: (p) => p.status,
        depth: (p) => p.depth,
        incoming,
        outgoing,
        words: (p) => p.wordCount ?? null,
        titleLength: (p) => (html(p) ? p.title.length : null),
        descriptionLength: (p) => (html(p) ? p.description.length : null),
        h1Count: (p) => (html(p) ? p.h1.length : null),
      }
      const get = sort[q.orderBy]
      matches.sort((a, b) => {
        const x = get(a),
          y = get(b)
        if (x === y) return 0
        if (x === null || y === null) return x === null ? 1 : -1
        return (q.direction === 'desc' ? -1 : 1) * (x > y ? 1 : -1)
      })
    }
    return matches
  }
  function pages(q: PageQuery = {}) {
    return { ...meta, ...paginate(select(q), q, row) }
  }
  function detail(value: string) {
    const page = locate(value)
    const result = row(page)
    const { technical, http, searchBlocked, site } = page
    const files = page.resources?.used.flatMap((position) => resourceList()[position] ?? [])
    const faulty = files?.filter((entry) => problems(entry).length) ?? []
    return {
      ...meta,
      page: result,
      technical: technical
        ? {
            ...pick(technical, technicalFields),
            nofollowLinks: technical.nofollowLinks.length,
            hreflang: technical.hreflang.map(({ lang, url }) => ({ lang, ...reference(url) })),
          }
        : null,
      http: http ? pick(http, httpFields) : null,
      searchBlocked: searchBlocked ?? null,
      resources: page.resources
        ? {
            checked: page.resources.used.length,
            unchecked: page.resources.unchecked,
            external: page.resources.external,
            withProblems: faulty.length,
            problems: faulty.slice(0, 10).map(resourceRow),
          }
        : null,
      externalLinks: page.outbound
        ? {
            checked: page.outbound.used.length,
            unchecked: page.outbound.unchecked,
            links: page.outbound.used
              .flatMap((position) => outboundList()[position] ?? [])
              // Les réponses normales n’apprennent rien.
              .filter(({ status }) => status === null || status >= 300)
              .slice(0, 10)
              .map(outboundRow),
          }
        : null,
      ...(site
        ? { robotsTxt: { status: site.robots, invalid: site.invalid, sitemaps: site.sitemaps } }
        : {}),
      findings: result.issues.map(finding),
      incomingExamples: (graph.incoming.get(page.url) ?? []).slice(0, 3).map(reference),
      brokenExamples: (graph.outgoing.get(page.url) ?? [])
        .filter((url) => (graph.pages.get(url)?.status ?? 0) >= 400)
        .slice(0, 3)
        .map(reference),
    }
  }
  function links(
    q: Window & {
      page?: string
      direction?: 'incoming' | 'outgoing'
      targetStatus?: number
      brokenOnly?: boolean
    },
  ) {
    const selected = q.page ? locate(q.page) : undefined
    const pairs: { source: string; target: string }[] = []
    function add(source: string, target: string) {
      const status = graph.pages.get(target)?.status
      if (q.targetStatus !== undefined && q.targetStatus !== status) return
      if (q.brokenOnly && (status ?? 0) < 400) return
      pairs.push({ source, target })
    }
    if (!selected) {
      for (const [source, targets] of graph.outgoing) for (const target of targets) add(source, target)
    } else if (q.direction === 'outgoing') {
      for (const target of graph.outgoing.get(selected.url) ?? []) add(selected.url, target)
    } else {
      for (const source of graph.incoming.get(selected.url) ?? []) add(source, selected.url)
    }
    return {
      ...meta,
      ...paginate(pairs, q, ({ source, target }) => ({
        source: reference(source),
        target: reference(target),
      })),
    }
  }
  function analysis(q: Window & { section: (typeof sections)[number]; group?: number }) {
    const { section, group } = q
    if (section === 'chains' || section === 'loops' || section === 'duplicates') {
      const records =
        section === 'chains'
          ? report.chains
          : section === 'loops'
            ? report.loops.map((urls) => ({ urls }))
            : report.duplicates
      if (group !== undefined) {
        const record = records[group - 1]
        if (!record) throw new Error('Groupe absent de cette analyse.')
        return { ...meta, section, group, ...paginate(record.urls, q, reference) }
      }
      return {
        ...meta,
        section,
        ...paginate(records, q, ({ urls, ...rest }, i) => ({
          ...rest,
          group: i + 1,
          size: urls.length,
          preview: urls.slice(0, 5).map(reference),
        })),
      }
    }
    if (group !== undefined) throw new Error('Les groupes concernent les chaînes, boucles et doublons.')
    if (section === 'resources') {
      if (!data.pages.some((p) => p.resources))
        throw new Error('Fichiers non contrôlés dans cet audit. crawl_site les visite avec resources.')
      // Les fichiers en défaut d’abord, puis les plus utilisés.
      const files = resourceList().toSorted(
        (a, b) => problems(b).length - problems(a).length || b.pages.length - a.pages.length,
      )
      return {
        ...meta,
        section,
        ...paginate(files, q, (entry) => ({
          ...resourceRow(entry),
          pages: entry.pages.length,
          examples: entry.pages.slice(0, 3).map((url) => ids.get(url)!),
        })),
      }
    }
    if (!report.sitemap) throw new Error('Aucun sitemap disponible pour ce crawl.')
    const urls = report.sitemap[section]
    if (!urls) throw new Error(unlinked)
    return {
      ...meta,
      section,
      ...paginate(urls, q, (value) =>
        section === 'errors' ? { error: excerpt(value) } : reference(value),
      ),
    }
  }
  function changes(before: Crawl, q: Window & { check?: Check; change?: Change; threshold?: number }) {
    const check = q.check ?? defaultRule.check
    const diff = compare(before, data, check)
    const verdict = evaluate(diff, { ...defaultRule, check, threshold: q.threshold ?? 0 })
    const selected = q.change ? diff.rows.filter((row) => row.change === q.change) : diff.rows
    return {
      ...meta,
      check,
      before: diff.before,
      after: diff.after,
      partial: diff.partial,
      notes: diff.notes,
      verdict,
      ...paginate(selected, q, (r) => ({
        ...r,
        source: urlOf(r.source),
        target: urlOf(r.target),
        sourceId: ids.get(r.source) ?? null,
        targetId: ids.get(r.target) ?? null,
      })),
    }
  }
  return {
    summary,
    issues,
    pages,
    detail,
    links,
    analysis,
    changes,
    select,
    locate,
    graph,
    partial,
    reference,
    excerpt,
    meta,
  }
}
