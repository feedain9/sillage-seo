import { isGeo } from './geo.ts'
import { readFile, stat } from 'node:fs/promises'
import type { Crawl } from './types.ts'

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

function bounded(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

export function isCrawl(data: unknown): data is Crawl {
  if (!record(data) || typeof data.truncated !== 'boolean' || !Array.isArray(data.pages)) return false
  const seed = urlOf(data.seed)
  if (!seed || !bounded(data.pages.length, 1, 10000)) return false
  if (data.limit !== undefined && !bounded(data.limit, data.pages.length, 10000)) return false
  if (
    data.created !== undefined &&
    (typeof data.created !== 'string' ||
      !/^\d{4}-\d\d-\d\dT/.test(data.created) ||
      !Number.isFinite(Date.parse(data.created)))
  )
    return false
  if (data.rulesVersion !== undefined && typeof data.rulesVersion !== 'string') return false
  if (
    data.reasons !== undefined &&
    (!Array.isArray(data.reasons) || !data.reasons.every((x) => typeof x === 'string'))
  )
    return false

  if (data.javascript !== undefined && typeof data.javascript !== 'boolean') return false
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
    if (page.geo !== undefined && !isGeo(page.geo)) return false
    const url = urlOf(page.url)
    if (!url || url.origin !== seed.origin || seen.has(url.href)) return false
    seen.add(url.href)
    if (!bounded(page.depth, 0, 9999) || (page.status !== null && !bounded(page.status, 100, 599)))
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
      !page.links.every((x) => urlOf(x)?.origin === seed.origin)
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
