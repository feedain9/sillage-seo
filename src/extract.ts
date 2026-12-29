import { createHash } from 'node:crypto'
import { parse, type DefaultTreeAdapterTypes as Dom } from 'parse5'
import { collectGeo } from './geo-collect.ts'
import { prose } from './prose.ts'
import { fingerprint } from './similarity.ts'
import { technicalCollector, type FoundResources } from './technical-collect.ts'
import type { Page } from './types.ts'
import { resolveUrl, type Home } from './urls.ts'

const maxLinks = 1000
// Des balises imbriquées à l’infini ne doivent pas multiplier les parcours du même contenu.
const maxAnchorNodes = 200
const maxContainers = 8
const xhtml = 'http://www.w3.org/1999/xhtml'
// Conteneurs que les applications JavaScript remplissent après le chargement.
const appRoots = new Set(['root', 'app', '__next', '__nuxt', '___gatsby', 'q-app', 'svelte'])

type Directive = 'noindex' | 'nofollow'
function directive(value: string, name: Directive): boolean {
  return value
    .toLowerCase()
    .split(/[\s,]+/)
    .some((token) => token === name || token === 'none')
}

export function headerDirective(value: string, name: Directive): boolean {
  // A named agent scopes all following directives until the next named agent.
  let applies = true
  return value.split(',').some((rule) => {
    const scope = /^\s*([\w*-]+)\s*:\s*/.exec(rule)
    if (
      scope &&
      !['unavailable_after', 'max-snippet', 'max-video-preview', 'max-image-preview'].includes(
        scope[1].toLowerCase(),
      )
    ) {
      applies = ['*', 'googlebot'].includes(scope[1].toLowerCase())
      rule = rule.slice(scope[0].length)
    }
    return applies && directive(rule, name)
  })
}

// Iterative traversal avoids a call-stack overflow on deeply nested markup.
function* descendants(root: Dom.ParentNode): Generator<Dom.ChildNode> {
  const stack = [...root.childNodes].reverse()
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node && ['script', 'style', 'template', 'noscript'].includes(node.tagName)) {
      // Inspect a script's src without including its contents in headings or fingerprints.
      if (node.tagName === 'script') yield node
      continue
    }
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
    }
  }
}

function nodeText(root: Dom.Element): string {
  let text = ''
  for (const node of descendants(root)) {
    if ('value' in node) text += node.value
    if ('tagName' in node && node.tagName === 'br') text += ' '
    if (text.length >= 2048) break
  }
  return text.replace(/\s+/gu, ' ').trim().slice(0, 2048).toWellFormed()
}

const attribute = (el: Dom.Element, name: string) => el.attrs.find((a) => a.name === name)?.value

/** Nom accessible d’un lien. undefined quand il est masqué ou ne peut pas être établi ici. */
function anchorName(el: Dom.Element): string | undefined {
  const label = attribute(el, 'aria-label')?.trim()
  if (label) return label
  if (
    attribute(el, 'aria-labelledby') !== undefined ||
    attribute(el, 'hidden') !== undefined ||
    attribute(el, 'aria-hidden')?.trim() === 'true'
  )
    return
  let text = ''
  let image = ''
  let visited = 0
  for (const node of descendants(el)) {
    if (++visited > maxAnchorNodes) return
    if ('value' in node) text += node.value
    if (!('tagName' in node)) continue
    if (node.tagName === 'br') text += ' '
    image ||= attribute(node, 'aria-label')?.trim() ?? ''
    if (node.tagName === 'img') image ||= attribute(node, 'alt')?.trim() ?? ''
  }
  return text.trim() || image || (attribute(el, 'title')?.trim() ?? '')
}

export function emptyPage(url: string, depth: number): Page {
  return {
    url,
    depth,
    status: null,
    title: '',
    description: '',
    h1: [],
    canonical: '',
    noindex: false,
    contentType: '',
    redirect: '',
    error: '',
    links: [],
  }
}

/** Lire une réponse HTML réussie. Seuls des compteurs, métadonnées et empreintes sont conservés. */
export function extract(
  page: Page,
  html: string,
  origin: string,
  reasons: Set<string>,
  /** Présent quand un serveur local ou une préproduction répond à la place du site. */
  home?: Home,
  /** Adresse sous laquelle un lien est exploré, sans les paramètres ignorés. */
  follow = home,
): FoundResources {
  // Cible vers présence d’au moins un lien suivi depuis cette page.
  const links = new Map<string, boolean>()
  const technical = technicalCollector(new URL(page.url), home)
  let base: string | undefined
  let insideBody = false
  let containers = 0
  const text: string[] = []
  const document = parse(html)
  technical.data.doctype = document.childNodes.some((node) => node.nodeName === '#documentType')
  for (const el of descendants(document)) {
    if (insideBody && 'value' in el) text.push(el.value)
    if (!('tagName' in el)) continue
    const attr = (name: string) => attribute(el, name)
    const id = attr('id')
    if (id) technical.ids.add(id)
    if (el.namespaceURI !== xhtml) continue
    const from = base ?? page.url
    technical.inspect(el.tagName, attr, from, insideBody)
    if ((id && appRoots.has(id)) || el.tagName === 'app-root')
      if (++containers <= maxContainers && !nodeText(el)) technical.data.emptyApp = true
    switch (el.tagName) {
      case 'body':
        insideBody = true
        break
      case 'base':
        if (attr('href') !== undefined) base ??= technical.base(attr('href')!)
        break
      case 'title':
        if (!page.title) page.title = nodeText(el)
        break
      case 'h1':
        if (page.h1.length < 50) page.h1.push(nodeText(el))
        else reasons.add('headings')
        break
      case 'meta': {
        const name = attr('name')?.trim().toLowerCase()
        const content = attr('content')?.trim() ?? ''
        if (name === 'description' && !page.description)
          page.description = content.slice(0, 2048).toWellFormed()
        if (name === 'robots' || name === 'googlebot') {
          page.noindex ||= directive(content, 'noindex')
          technical.data.nofollow ||= directive(content, 'nofollow')
        }
        break
      }
      case 'link':
        if (!page.canonical && attr('rel')?.toLowerCase().split(/\s+/).includes('canonical')) {
          page.canonical = resolveUrl(attr('href'), from, home)?.href ?? ''
          technical.announce(attr('href') ?? '', from)
        }
        break
      case 'a': {
        const name = attr('name')
        if (name) technical.ids.add(name)
      }
      // falls through
      case 'area': {
        const href = attr('href')
        if (href === undefined) break
        technical.link(href, from)
        const target = resolveUrl(href, from, follow)
        if (target && target.origin !== origin) technical.leave(target)
        if (target?.origin !== origin) break
        const label = el.tagName === 'a' ? anchorName(el) : undefined
        if (label !== undefined) technical.anchor(label)
        const followed = !attr('rel')?.toLowerCase().split(/\s+/).includes('nofollow')
        if (links.has(target.href)) {
          if (followed) links.set(target.href, true)
        } else if (links.size < maxLinks) links.set(target.href, followed)
        else {
          page.linksTruncated = true
          reasons.add('links')
        }
      }
    }
  }
  page.links = [...links.keys()]
  technical.data.nofollowLinks = [...links.values()].flatMap((followed, i) => (followed ? [] : [i]))
  technical.finish(page.canonical || page.url)
  page.technical = technical.data
  if (technical.served) page.serverUrls = true
  // Hash body text only. Keep neither the HTML nor the normalized text in the snapshot.
  const normalized = text.join(' ').normalize('NFC').replace(/\s+/gu, ' ').trim()
  technical.data.placeholder = /lorem ipsum/i.test(normalized)
  page.wordCount = 0
  for (const _ of normalized.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\u002d]*/gu)) page.wordCount++
  if (page.wordCount) page.contentHash = createHash('sha256').update(normalized).digest('hex')
  if (page.geo && page.status === 200) {
    const { data, editorial, running } = collectGeo(document, origin, base ?? page.url, home)
    page.geo.document = data
    page.similarity = fingerprint(editorial.normalize('NFC'))
    page.prose = prose(running)
  }
  return {
    files: technical.files,
    external: technical.external.size,
    outbound: technical.outbound,
  }
}
