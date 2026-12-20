import type { DefaultTreeAdapterTypes as Dom } from 'parse5'
import type robotsParser from 'robots-parser'
import { geoBots, type GeoDocument, type GeoPage } from './geo.ts'

export function botRules(rules: ReturnType<typeof robotsParser>, url: string): GeoPage['bots'] {
  const bots = {} as GeoPage['bots']
  for (const agent of geoBots) {
    const allowed = rules.isAllowed(url, agent)
    const line = rules.getMatchingLineNumber(url, agent)
    bots[agent] = allowed == null ? null : { allowed, line: line > 0 ? line : null }
  }
  return bots
}

// Inspect JSON syntax and top-level types. No schema expansion, remote context or code execution.
function jsonLd(el: Dom.Element, doc: GeoDocument) {
  doc.jsonLd++
  if (doc.jsonLd > 16) {
    doc.limited = true
    return
  }
  const raw = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('')
  if (Buffer.byteLength(raw) > 65536) {
    doc.limited = true
    return
  }
  try {
    const json: unknown = JSON.parse(raw)
    const nodes: unknown[] = Array.isArray(json) ? json : [json]
    for (let i = 0; i < nodes.length; i++) {
      if (i >= 256) {
        doc.limited = true
        break
      }
      const node = nodes[i]
      if (!node || typeof node !== 'object') continue
      if ('@graph' in node) {
        const graph = Array.isArray(node['@graph']) ? node['@graph'] : [node['@graph']]
        nodes.push(...graph.slice(0, 257 - Math.min(257, nodes.length)))
      }
      if (!('@type' in node)) continue
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']]
      for (const value of types) {
        if (typeof value !== 'string') continue
        const name = value.replace(/^https?:\/\/schema\.org\//i, '')
        if (!/^[a-zA-Z][\w-]{0,63}$/.test(name) || doc.types.includes(name)) continue
        if (doc.types.length < 12) doc.types.push(name)
        else doc.limited = true
      }
    }
  } catch {
    doc.invalidJson++
  }
}

// Reuse the parsed HTML. Persist counts only, never the paragraphs, references or JSON itself.
export function collectGeo(root: Dom.Document, origin: string, base: string): GeoDocument {
  const doc: GeoDocument = {
    h2: 0,
    paragraphs: 0,
    passages: 0,
    sources: 0,
    jsonLd: 0,
    invalidJson: 0,
    limited: false,
    types: [],
  }
  const sources = new Set<string>()
  const paragraphs: { text: string }[] = []
  type Item = {
    node: Dom.ChildNode
    body: boolean
    editorial: boolean
    paragraph?: { text: string }
    citation: boolean
  }
  const stack: Item[] = root.childNodes
    .map((node) => ({ node, body: false, editorial: true, citation: false }))
    .reverse()
  while (stack.length) {
    let { node, body, editorial, paragraph, citation } = stack.pop()!
    if ('value' in node && paragraph) paragraph.text += node.value
    if (!('tagName' in node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
    const el = node
    const attr = (name: string) => el.attrs.find((a) => a.name === name)?.value
    const tag = el.tagName
    if (tag === 'script') {
      if (attr('type')?.split(';', 1)[0].trim().toLowerCase() === 'application/ld+json') jsonLd(el, doc)
      continue
    }
    if (['template', 'style', 'noscript'].includes(tag)) continue
    body ||= tag === 'body'
    editorial &&= !['nav', 'header', 'aside', 'footer'].includes(tag) && attr('hidden') === undefined
    if (body && editorial) {
      if (tag === 'h2') doc.h2++
      if (tag === 'p') {
        paragraph = { text: '' }
        paragraphs.push(paragraph)
      }
      if (paragraph && tag === 'br') paragraph.text += ' '
      citation ||= ['cite', 'blockquote', 'q'].includes(tag)
      const ref =
        tag === 'a' && (citation || paragraph)
          ? attr('href')
          : ['blockquote', 'q'].includes(tag)
            ? attr('cite')
            : undefined
      if (ref && ref.length <= 4096 && sources.size < 256) {
        const url = URL.parse(ref, base)
        if (
          url &&
          /^https?:$/.test(url.protocol) &&
          url.origin !== origin &&
          !url.username &&
          !url.password
        ) {
          url.hash = ''
          sources.add(url.href)
        }
      }
    } else paragraph = undefined
    for (let i = el.childNodes.length - 1; i >= 0; i--) {
      stack.push({ node: el.childNodes[i], body, editorial, paragraph, citation })
    }
  }
  for (const { text } of paragraphs) {
    let words = 0
    for (const _ of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\u002d]*/gu)) if (++words > 120) break
    if (words) doc.paragraphs++
    if (words >= 20 && words <= 120) doc.passages++
  }
  doc.sources = sources.size
  return doc
}
