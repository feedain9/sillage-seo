import { validAgent } from './agents.ts'
import { isGeo, searchEngines } from './geo.ts'
import {
  htmlLanguage,
  httpFields,
  maxResources,
  maxVariants,
  maxVariantBytes,
  technicalFields,
  type FieldKind,
  validHreflang,
  variantUrl,
} from './technical-collect.ts'
import { readFile, stat } from 'node:fs/promises'
import { validProse } from './prose.ts'
import { maxList, validEntries } from './scope.ts'
import type { Crawl, Server, TechnicalPage } from './types.ts'

export async function jsonFile(path: string, limit: number, label: string): Promise<unknown> {
  const file = await stat(path).catch(() => null)
  if (!file?.isFile() || file.size > limit) throw new Error(label + ' inaccessible ou trop volumineux.')
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(label + ' illisible ou JSON invalide.')
  }
}

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input)
}

function urlOf(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 4096) return null
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
  return url
}

const networks: unknown[] = ['local', 'private', 'public'] satisfies Server['network'][]
/** Serveur exploré à la place du site en ligne. Son absence désigne le site lui-même. */
function validServer(value: unknown) {
  return (
    record(value) &&
    urlOf(value.origin)?.origin === value.origin &&
    networks.includes(value.network) &&
    optional(value.declared)
  )
}
const optional = (value: unknown) => value === undefined || value === true

function validScope(value: unknown) {
  return (
    record(value) &&
    (value.list === undefined || bounded(value.list, 0, maxList)) &&
    (['only', 'exclude', 'ignore'] as const).every(
      (key) => value[key] === undefined || validEntries(key, value[key]),
    )
  )
}

function bounded(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

const maxCount = 2_097_152

function conforms(value: Record<string, unknown>, fields: Record<string, FieldKind>) {
  return Object.entries(fields).every(
    ([key, kind]) =>
      kind === 'other' ||
      (kind === 'flag' ? typeof value[key] === 'boolean' : bounded(value[key], 0, maxCount)),
  )
}

/** Positions distinctes et croissantes dans une liste. */
function positions(value: unknown, length: number) {
  return Array.isArray(value) && value.every((n, i) => bounded(n, i ? value[i - 1] + 1 : 0, length - 1))
}

function engines(value: unknown) {
  return (
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((name) => searchEngines.includes(name))
  )
}

function validResource(file: unknown, origin?: string) {
  return (
    record(file) &&
    urlOf(file.url)?.origin === origin &&
    ['image', 'script', 'style'].includes(file.kind as string) &&
    (file.status === null || bounded(file.status, 100, 999)) &&
    ['', 'robots', 'tls', 'fetch', 'size'].includes(file.error as string) &&
    (file.redirect === '' || !!urlOf(file.redirect)) &&
    (file.bytes === null || bounded(file.bytes, 0, Number.MAX_SAFE_INTEGER)) &&
    ['compressed', 'cached', 'html'].every((key) => typeof file[key] === 'boolean') &&
    engines(file.blocked)
  )
}

function validLink(link: unknown, origin?: string) {
  if (!record(link)) return false
  const url = urlOf(link.url)
  return (
    !!url &&
    url.origin !== origin &&
    (link.status === null || bounded(link.status, 100, 999)) &&
    ['', 'robots', 'dns', 'tls', 'fetch'].includes(link.error as string)
  )
}

/** Contrôles faits une seule fois par crawl. Les pages les désignent ensuite par leur position. */
function validControls(value: unknown, valid: (entry: unknown) => boolean) {
  return (
    record(value) &&
    Array.isArray(value.checked) &&
    value.checked.length <= maxResources &&
    value.checked.every(valid) &&
    positions(value.used, maxResources) &&
    bounded(value.unchecked, 0, maxCount)
  )
}

function validTechnical(value: unknown, links: number): boolean {
  if (!record(value) || !conforms(value, technicalFields)) return false
  const { images, missingAlt, emptyAlt, missingDimensions } = value as TechnicalPage
  const { lang, ogUrl, nofollowLinks, hreflang } = value
  if (
    missingAlt + emptyAlt > images ||
    missingDimensions > images ||
    typeof lang !== 'string' ||
    !htmlLanguage.test(lang) ||
    !['', 'same', 'other'].includes(ogUrl as string) ||
    !positions(nofollowLinks, links) ||
    !Array.isArray(hreflang) ||
    hreflang.length > maxVariants
  )
    return false
  let bytes = 0
  for (const variant of hreflang) {
    if (
      !record(variant) ||
      typeof variant.lang !== 'string' ||
      !validHreflang(variant.lang) ||
      typeof variant.url !== 'string' ||
      variantUrl(variant.url) !== variant.url
    )
      return false
    bytes += variant.lang.length + variant.url.length
  }
  return bytes <= maxVariantBytes
}

/** Relevés facultatifs d’une page. Leur absence reste inconnue, leur altération est refusée. */
export function validSignals(page: Record<string, unknown>, links: number): boolean {
  const { geo, technical, http, similarity, searchBlocked, resources, outbound, site } = page
  const origin = urlOf(page.url)?.origin
  return (
    optional(page.serverUrls) &&
    (page.prose === undefined || validProse(page.prose)) &&
    (geo === undefined || isGeo(geo)) &&
    (technical === undefined || validTechnical(technical, links)) &&
    (http === undefined ||
      (record(http) &&
        conforms(http, httpFields) &&
        (http.ms === undefined || bounded(http.ms, 0, 60_000)))) &&
    (similarity === undefined ||
      (typeof similarity === 'string' && /^(?:[0-9a-f]{16})?$/.test(similarity))) &&
    (searchBlocked === undefined || engines(searchBlocked)) &&
    (resources === undefined ||
      (validControls(resources, (file) => validResource(file, origin)) &&
        record(resources) &&
        bounded(resources.external, 0, maxCount))) &&
    (outbound === undefined || validControls(outbound, (link) => validLink(link, origin))) &&
    (site === undefined ||
      (record(site) &&
        bounded(site.robots, 200, 999) &&
        bounded(site.invalid, 0, maxCount) &&
        bounded(site.sitemaps, 0, maxCount) &&
        optional(site.closed)))
  )
}

const validDate = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))

export function isCrawl(data: unknown): data is Crawl {
  if (!record(data) || typeof data.truncated !== 'boolean' || !Array.isArray(data.pages)) return false
  const seed = urlOf(data.seed)
  if (!seed || !bounded(data.pages.length, 1, 10000)) return false
  if (data.limit !== undefined && !bounded(data.limit, data.pages.length, 10000)) return false
  if (![data.started, data.created].every((at) => at === undefined || validDate(at))) return false
  if (data.rulesVersion !== undefined && typeof data.rulesVersion !== 'string') return false
  if (
    data.reasons !== undefined &&
    (!Array.isArray(data.reasons) || !data.reasons.every((x) => typeof x === 'string'))
  )
    return false

  if (data.javascript !== undefined && typeof data.javascript !== 'boolean') return false
  if (!optional(data.mobile) || (data.scope !== undefined && !validScope(data.scope))) return false
  if (data.server !== undefined && !validServer(data.server)) return false
  if (data.agent !== undefined && !validAgent(data.agent)) return false
  if (data.sitemap !== undefined) {
    const xml = data.sitemap
    if (
      !record(xml) ||
      urlOf(xml.url)?.origin !== seed.origin ||
      !Array.isArray(xml.urls) ||
      xml.urls.length > 10000 ||
      !xml.urls.every((u) => urlOf(u)?.origin === seed.origin) ||
      !bounded(xml.files, 0, 25) ||
      !bounded(xml.skipped, 0, Number.MAX_SAFE_INTEGER) ||
      !Array.isArray(xml.errors) ||
      !xml.errors.every((e) => typeof e === 'string')
    )
      return false
  }
  const seen = new Set<string>()
  for (const page of data.pages) {
    if (!record(page)) return false
    const url = urlOf(page.url)
    if (!url || url.origin !== seed.origin || seen.has(url.href)) return false
    seen.add(url.href)
    if (!bounded(page.depth, 0, 9999) || (page.status !== null && !bounded(page.status, 100, 999)))
      return false
    if (
      typeof page.noindex !== 'boolean' ||
      (page.contentHash !== undefined &&
        (typeof page.contentHash !== 'string' || page.contentHash.length > 128)) ||
      (page.wordCount !== undefined && !bounded(page.wordCount, 0, Number.MAX_SAFE_INTEGER)) ||
      (page.linksTruncated !== undefined && typeof page.linksTruncated !== 'boolean')
    )
      return false
    if (
      !['title', 'description', 'canonical', 'redirect', 'contentType', 'error'].every(
        (k) => typeof page[k] === 'string',
      )
    )
      return false
    if ((page.canonical && !urlOf(page.canonical)) || (page.redirect && !urlOf(page.redirect)))
      return false
    if (!Array.isArray(page.h1) || page.h1.length > 50 || !page.h1.every((x) => typeof x === 'string'))
      return false
    if (
      !Array.isArray(page.links) ||
      page.links.length > 1000 ||
      !page.links.every((x) => urlOf(x)?.origin === seed.origin) ||
      !validSignals(page, page.links.length)
    )
      return false
  }
  return seen.has(seed.href)
}

export async function loadCrawl(path: string, label: string) {
  const data = await jsonFile(path, 128 * 1024 * 1024, label)
  if (!isCrawl(data))
    throw new Error(label + ' invalide. Fournis une capture de crawl complète au format JSON.')
  return data
}
