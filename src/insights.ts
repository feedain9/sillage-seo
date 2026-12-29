import { narrowed } from './scope.ts'
import { sealed } from './technical-server.ts'
import type { Crawl, Page } from './types.ts'

export type Chain = {
  urls: string[]
  hops: number
  status: number | null
  end: 'ok' | 'error' | 'external' | 'unknown'
  truncated: boolean
}

function documentPage(page: Page) {
  return (
    !page.error &&
    page.status === 200 &&
    /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(page.contentType)
  )
}

// Le crawler émet des URL absolues sans fragments. Réutiliser les chaînes déjà
// normalisées évite de reparcourir les mêmes URL de menus pour chaque source.
function internal(value: string, root: string): string | undefined {
  if (!value.startsWith(root)) return
  const fragment = value.indexOf('#')
  return fragment < 0 ? value : value.slice(0, fragment)
}

/** Navigation uniquement. Une redirection HTTP ne crée pas de lien éditorial. */
export function graphIndex(data: Crawl) {
  const root = new URL(data.seed).origin + '/'
  const pages = new Map(data.pages.map((page) => [page.url, page]))
  const incoming = new Map<string, string[]>()
  const outgoing = new Map<string, string[]>()
  let links = 0
  for (const page of pages.values()) {
    const targets = new Set<string>()
    for (const href of page.links) {
      const url = internal(href, root)
      if (!url || targets.has(url)) continue
      targets.add(url)
      const sources = incoming.get(url)
      if (sources) sources.push(page.url)
      else incoming.set(url, [page.url])
    }
    outgoing.set(page.url, [...targets])
    links += targets.size
  }
  return { pages, incoming, outgoing, links }
}

function redirects(pages: Map<string, Page>, origin: string) {
  const next = new Map<string, string>()
  for (const page of pages.values()) {
    if (page.error || !page.redirect || !page.status || page.status < 300 || page.status >= 400)
      continue
    const url = URL.parse(page.redirect, page.url)
    if (!url || !['https:', 'http:'].includes(url.protocol)) continue
    url.hash = ''
    next.set(page.url, url.href)
  }
  const loops: string[][] = []
  // Un seul parcours de chaque suffixe, même en cas de nombreuses branches
  // convergentes. null représente une boucle ou un chemin qui en rejoint une.
  type Tail = { hops: number; target: string } | null
  const tails = new Map<string, Tail>()
  for (const source of next.keys()) {
    if (tails.has(source)) continue
    const path: string[] = []
    const position = new Map<string, number>()
    let url = source
    while (next.has(url) && !position.has(url) && !tails.has(url)) {
      position.set(url, path.length)
      path.push(url)
      url = next.get(url)!
    }
    let tail: Tail
    if (position.has(url)) {
      loops.push([...path.slice(position.get(url)), url])
      tail = null
    } else tail = tails.has(url) ? tails.get(url)! : { hops: 0, target: url }
    for (let i = path.length - 1; i >= 0; i--) {
      if (tail) tail = { hops: tail.hops + 1, target: tail.target }
      tails.set(path[i], tail)
    }
  }
  const chains: Chain[] = []
  const intermediate = new Set(next.values())
  for (const [source, tail] of tails) {
    if (intermediate.has(source) || !tail || tail.hops < 2) continue
    // Borner la taille du rapport, pas la détection ni le nombre réel de sauts.
    const urls = [source]
    while (urls.length < Math.min(tail.hops, 32)) urls.push(next.get(urls.at(-1)!)!)
    urls.push(tail.target)
    const last = pages.get(tail.target)
    const status = last && !last.error ? last.status : null
    const end =
      new URL(tail.target).origin !== origin
        ? 'external'
        : status === null || status < 200
          ? 'unknown'
          : status < 300
            ? 'ok'
            : status >= 400
              ? 'error'
              : 'unknown'
    chains.push({ urls, hops: tail.hops, status, end, truncated: tail.hops > 32 })
  }
  return { chains, loops }
}

function fingerprints(pages: Page[]) {
  const groups = new Map<string, { urls: string[]; wordCount: number | null }>()
  let hashed = 0
  for (const page of pages) {
    const hash = page.contentHash?.trim()
    if (!hash || page.wordCount === 0) continue
    hashed++
    const group = groups.get(hash)
    if (group) group.urls.push(page.url)
    else groups.set(hash, { urls: [page.url], wordCount: page.wordCount ?? null })
  }
  const duplicates = [...groups.values()]
    .filter((group) => group.urls.length > 1)
    .sort((a, b) => b.urls.length - a.urls.length)
  return { hashed, duplicates }
}

function coverage(data: Crawl, graph: ReturnType<typeof graphIndex>, html: Page[]) {
  if (!data.sitemap) return null
  const { urls, files, skipped, errors } = data.sitemap
  const listed = new Set(urls)
  const excluded = sealed(data)
  const unverified: string[] = []
  const issues: string[] = []
  const orphans: string[] = []
  for (const url of listed) {
    const page = graph.pages.get(url)
    if (!page || page.error || page.status === null) {
      unverified.push(url)
      continue
    }
    if (page.status >= 300 || (page.noindex && !excluded)) issues.push(url)
    if (
      url !== data.seed &&
      documentPage(page) &&
      !graph.incoming.get(url)?.some((from) => from !== url)
    ) {
      orphans.push(url)
    }
  }
  const outside = html.filter((page) => !listed.has(page.url)).map((page) => page.url)
  return {
    total: listed.size,
    covered: listed.size - unverified.length,
    // Un dossier laissé de côté contient peut-être le lien. null dit que la question reste ouverte.
    orphans: narrowed(data) ? null : orphans,
    unverified,
    outside,
    issues,
    errors,
    skipped,
    files,
  }
}

/** Export JSON. Le graphe volumineux reste local à la vue. */
export function insights(data: Crawl, graph = graphIndex(data)) {
  const html = [...graph.pages.values()].filter(documentPage)
  return {
    links: graph.links,
    ...redirects(graph.pages, new URL(data.seed).origin),
    ...fingerprints(html),
    sitemap: coverage(data, graph, html),
  }
}
