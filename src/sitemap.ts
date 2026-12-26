import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { SaxesParser } from 'saxes'
import { BodyError, decodeXml } from './decode.ts'

type Read = (
  url: string,
) => Promise<{ status: number; headers: Record<string, string>; body: string | Uint8Array }>
type Report = { url: string; urls: string[]; files: number; skipped: number; errors: string[] }
type Document = { url: string; depth: number; parents: Set<string> }

const maxUrls = 10_000
const maxFiles = 25
const maxDepth = 3
const maxRedirects = 5
const redirects = new Set([301, 302, 303, 307, 308])

// Le transport du crawler contrôle aussi les réponses DNS lors de la connexion.
function publicOrigin(raw: string): string | null {
  const url = URL.parse(raw)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host)) {
    const ip = ipaddr.parse(host)
    if (ip.range() !== 'unicast' || (ip.kind() === 'ipv6' && ip.toByteArray()[0] >> 5 !== 1))
      return null
  } else if (!host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host)) {
    return null
  }
  return url.origin
}

function location(raw: string, origin: string, base?: string): string | null {
  if (!raw || raw.length > 4096 || /[\s\\\u0000-\u001f]/u.test(raw)) return null
  if (!base && !/^https?:\/\//i.test(raw)) return null
  const url = URL.parse(raw, base)
  if (
    !url ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    !['http:', 'https:'].includes(url.protocol)
  )
    return null
  url.hash = ''
  return url.href.length <= 4096 ? url.href : null
}

class InvalidSitemap extends Error {}

// Seuls urlset/url/loc et sitemapindex/sitemap/loc désignent des destinations.
// Attendre la fin du document avant d'utiliser ses entrées en cas d'erreur XML.
function parseXml(body: string) {
  const parser = new SaxesParser({ xmlns: true })
  const locations: string[] = []
  let namespace = ''
  let index = false
  let depth = 0
  let entry = false
  let collecting = false
  let invalid = false
  let value: string | undefined
  let skipped = 0
  parser.on('xmldecl', ({ encoding }) => {
    if (encoding && !/^utf-?8$/i.test(encoding)) throw new InvalidSitemap('Sitemap attendu en UTF-8.')
  })
  parser.on('doctype', () => {
    throw new InvalidSitemap('Déclaration DTD interdite.')
  })
  parser.on('opentag', ({ local, uri }) => {
    depth++
    if (depth > 64) throw new InvalidSitemap('Imbrication XML excessive.')
    if (depth === 1) {
      if (
        !['urlset', 'sitemapindex'].includes(local) ||
        (uri && !/^https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\/?$/.test(uri))
      ) {
        throw new InvalidSitemap('Racine XML attendue urlset ou sitemapindex.')
      }
      namespace = uri
      index = local === 'sitemapindex'
    } else if (depth === 2) {
      entry = uri === namespace && local === (index ? 'sitemap' : 'url')
      invalid = false
      value = undefined
    } else if (depth === 3 && entry && uri === namespace && local === 'loc') {
      invalid = value !== undefined
      value = ''
      collecting = true
    } else if (collecting) invalid = true
  })
  function append(text: string) {
    if (collecting && !invalid) value += text
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (depth === 3) collecting = false
    if (depth === 2 && entry) {
      const item = value?.trim()
      if (!invalid && item) locations.push(item)
      else skipped++
    }
    depth--
  })
  parser.write(body).close()
  return { index, locations, skipped }
}

export async function readSitemap(
  url: string,
  origin: string,
  read: Read,
  allowed: (url: string) => boolean,
  signal?: AbortSignal,
  /** Terminer après le document en cours. Les suivants sont comptés sans être lus. */
  halted = () => false,
): Promise<Report> {
  signal?.throwIfAborted()
  const scope = publicOrigin(origin)
  const root = scope && location(url.trim(), scope)
  if (!scope || !root)
    return {
      url: '',
      urls: [],
      files: 0,
      skipped: 1,
      errors: ['Sitemap attendu sur la même origine HTTP(S) publique, sans identifiants.'],
    }

  const urls = new Set<string>()
  const queue: Document[] = [{ url: root, depth: 0, parents: new Set() }]
  const expectedOrigin = scope
  const queued = new Set([root])
  const visited = new Set<string>()
  const errors = new Set<string>()
  let files = 0
  let skipped = 0
  let stop = false

  async function load(first: string, path: Set<string>) {
    let current = first
    for (let hop = 0; hop <= maxRedirects; hop++) {
      signal?.throwIfAborted()
      if (path.has(current)) throw new InvalidSitemap('Cycle de redirections.')
      if (visited.has(current)) return null
      if (!allowed(current)) throw new InvalidSitemap('Document interdit par robots.txt.')
      path.add(current)
      visited.add(current)
      if (hop === 0) files++
      let response
      try {
        response = await read(current)
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof BodyError) throw error
        throw new InvalidSitemap('Lecture du document impossible.')
      }
      signal?.throwIfAborted()
      const { status, headers, body } = response
      if (redirects.has(status)) {
        const next = location(
          (headers.location ?? headers.Location ?? '').trim(),
          expectedOrigin,
          current,
        )
        if (!next) throw new InvalidSitemap('Redirection invalide ou hors origine.')
        current = next
        continue
      }
      if (status === 429 || status === 503) stop = true
      if (status !== 200) throw new InvalidSitemap(`Réponse HTTP ${status}.`)
      return parseXml(decodeXml(current, headers, body))
    }
    throw new InvalidSitemap('Plus de cinq redirections.')
  }

  for (const [i, doc] of queue.entries()) {
    signal?.throwIfAborted()
    if (i && halted()) stop = true
    if (stop || urls.size >= maxUrls) {
      skipped += queue.length - i
      if (!stop) errors.add('Plafond de 10 000 URL atteint.')
      break
    }
    const path = new Set(doc.parents)
    let parsed
    try {
      parsed = await load(doc.url, path)
    } catch (error) {
      signal?.throwIfAborted()
      const message =
        error instanceof InvalidSitemap || error instanceof BodyError ? error.message : 'XML invalide.'
      errors.add(`Sitemap n° ${i + 1} · ${message}`)
      skipped++
      continue
    }
    if (!parsed) {
      skipped++
      continue
    }
    skipped += parsed.skipped
    for (const raw of parsed.locations) {
      const href = location(raw, scope)
      if (!href) {
        skipped++
        continue
      }
      if (!parsed.index) {
        if (urls.has(href)) skipped++
        else if (urls.size === maxUrls) {
          skipped++
          errors.add('Plafond de 10 000 URL atteint.')
        } else urls.add(href)
        continue
      }
      if (path.has(href)) {
        errors.add('Cycle dans les index de sitemaps.')
      } else if (queued.has(href) || visited.has(href)) {
        skipped++
        continue
      } else if (doc.depth >= maxDepth) {
        errors.add('Profondeur maximale de trois niveaux dépassée.')
      } else if (queue.length >= maxFiles) {
        errors.add('Plafond de 25 documents atteint.')
      } else {
        queue.push({ url: href, depth: doc.depth + 1, parents: path })
        queued.add(href)
        continue
      }
      skipped++
    }
  }
  return { url: root, urls: [...urls], files, skipped, errors: [...errors] }
}
