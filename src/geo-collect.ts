import type { DefaultTreeAdapterTypes as Dom } from 'parse5'
import type robotsParser from 'robots-parser'
import tables from './audit-tables.json' with { type: 'json' }
import { geoBots, searchEngines, sharedPreference, type GeoDocument, type GeoPage } from './geo.ts'
import { inline, silent } from './prose.ts'
import type { Home } from './urls.ts'

type Rules = ReturnType<typeof robotsParser>
/** Sans règles, la décision de chaque robot reste inconnue. */
export function botRules(rules: Rules | undefined, url: string): GeoPage['bots'] {
  const bots: GeoPage['bots'] = {}
  for (const agent of geoBots) {
    const allowed = rules?.isAllowed(url, agent)
    const line = rules?.getMatchingLineNumber(url, agent) ?? 0
    // Une règle pour tous les robots ne dit rien de la préférence commune. Seul son refus compte.
    const silent = agent === sharedPreference && !rules?.isExplicitlyDisallowed(url, agent)
    bots[agent] =
      allowed == null ? null : { allowed: silent || allowed, line: silent || line <= 0 ? null : line }
  }
  return bots
}

export function blockedEngines(rules: Rules, url: string) {
  return searchEngines.filter((agent) => rules.isAllowed(url, agent) === false)
}

type Document = GeoDocument & { missing: string[] }
type Requirement = { in?: string[]; need: string[] }
const requirements = new Map<string, Requirement>(Object.entries(tables.schema))
const parts = new Set(tables.schemaParts)
const maxMissing = 24
const maxNodes = 1000

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value])
function typeName(value: unknown) {
  if (typeof value !== 'string') return
  const name = value.replace(/^https?:\/\/schema\.org\//i, '')
  if (/^[a-zA-Z][\w-]{0,63}$/.test(name)) return name
}
function filled(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(filled)
  return value !== null && value !== undefined && (typeof value !== 'string' || !!value.trim())
}

// Propriétés que Google exige pour un résultat enrichi. Un nœud réduit à son type et à son
// adresse n’est qu’une référence. Un nœud cité en passant, comme le produit évalué par un avis
// ou l’organisateur d’un événement, n’a pas à être complet. Seules les parties sont suivies.
// Renvoie false quand le bloc contient trop de nœuds pour conclure.
function required(root: unknown, doc: Document) {
  type Item = { value: unknown; parents: string[] }
  const queue: Item[] = list(root)
    .slice(0, maxNodes + 1)
    .map((value) => ({ value, parents: [] }))
  for (const [i, { value: node, parents }] of queue.entries()) {
    if (i === maxNodes) return false
    if (!node || typeof node !== 'object') continue
    const entries = Object.entries(node)
    const types = '@type' in node ? list(node['@type']).flatMap((t) => typeName(t) ?? []) : []
    const described = entries.some(([key]) => !key.startsWith('@') && key !== 'url')
    for (const type of described ? types : []) {
      const rule = requirements.get(type)
      if (!rule || (rule.in && !rule.in.some((parent) => parents.includes(parent)))) continue
      for (const need of rule.need) {
        const missing = type + '.' + need
        if (need.split('|').some((key) => filled((node as Record<string, unknown>)[key]))) continue
        if (!doc.missing.includes(missing) && doc.missing.length < maxMissing) doc.missing.push(missing)
      }
    }
    for (const [key, value] of entries) {
      if (!Array.isArray(node) && !parts.has(key)) continue
      for (const child of list(value))
        if (child && typeof child === 'object' && queue.length <= maxNodes)
          queue.push({ value: child, parents: types })
    }
  }
  return true
}

// Inspect JSON syntax and top-level types. No schema expansion, remote context or code execution.
function jsonLd(el: Dom.Element, doc: Document) {
  doc.jsonLd++
  if (doc.jsonLd > 16) {
    doc.limited = true
    return true
  }
  const raw = el.childNodes.map((n) => ('value' in n ? n.value : '')).join('')
  if (Buffer.byteLength(raw) > 65536) {
    doc.limited = true
    return true
  }
  try {
    const json: unknown = JSON.parse(raw)
    const nodes = [...list(json)]
    for (let i = 0; i < nodes.length; i++) {
      if (i >= 256) {
        doc.limited = true
        break
      }
      const node = nodes[i]
      if (!node || typeof node !== 'object') continue
      if ('@graph' in node) {
        nodes.push(...list(node['@graph']).slice(0, 257 - Math.min(257, nodes.length)))
      }
      if (!('@type' in node)) continue
      for (const value of list(node['@type'])) {
        const name = typeName(value)
        if (!name || doc.types.includes(name)) continue
        if (doc.types.length < 12) doc.types.push(name)
        else doc.limited = true
      }
    }
    return required(json, doc)
  } catch {
    doc.invalidJson++
    return true
  }
}

// Reuse the parsed HTML. Persist counts only, never the paragraphs, references or JSON itself.
export function collectGeo(root: Dom.Document, origin: string, base: string, home?: Home) {
  const doc: Document = {
    h2: 0,
    paragraphs: 0,
    passages: 0,
    sources: 0,
    jsonLd: 0,
    invalidJson: 0,
    limited: false,
    types: [],
    missing: [],
  }
  let complete = true
  // Texte hors navigation, en-têtes, encadrés et pied de page, pour comparer les contenus.
  const words: string[] = []
  // Même texte, sans ses titres, ses boutons ni ses liens. Une barre sépare deux blocs.
  const running: string[] = []
  let blocks = 1
  let last = 0
  const sources = new Set<string>()
  const paragraphs: { text: string }[] = []
  type Item = {
    node: Dom.ChildNode
    body: boolean
    editorial: boolean
    /** Bloc dont le texte fait partie. Nul dans une balise dont le texte ne se lit pas. */
    block: number
    paragraph?: { text: string }
    citation: boolean
  }
  const stack: Item[] = root.childNodes
    .map((node) => ({ node, body: false, editorial: true, block: blocks, citation: false }))
    .reverse()
  while (stack.length) {
    let { node, body, editorial, block, paragraph, citation } = stack.pop()!
    if ('value' in node && paragraph) paragraph.text += node.value
    if ('value' in node && body && editorial) {
      words.push(node.value)
      if (block) {
        running.push(block === last ? '' : '|', node.value)
        last = block
      }
    }
    if (!('tagName' in node) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
    const el = node
    const attr = (name: string) => el.attrs.find((a) => a.name === name)?.value
    const tag = el.tagName
    if (tag === 'script') {
      if (attr('type')?.split(';', 1)[0].trim().toLowerCase() === 'application/ld+json')
        complete = jsonLd(el, doc) && complete
      continue
    }
    if (['template', 'style', 'noscript'].includes(tag)) continue
    if (!inline.has(tag)) {
      block = block && !silent.has(tag) ? ++blocks : 0
      last = 0
    }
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
        const found = URL.parse(ref, base)
        const url = found && home ? home(found) : found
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
      stack.push({ node: el.childNodes[i], body, editorial, block, paragraph, citation })
    }
  }
  for (const { text } of paragraphs) {
    let words = 0
    for (const _ of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’\u002d]*/gu)) if (++words > 120) break
    if (words) doc.paragraphs++
    if (words >= 20 && words <= 120) doc.passages++
  }
  doc.sources = sources.size
  // Sans propriété manquante relevée, un graphe trop grand laisse le contrôle inconnu.
  const { missing, ...rest } = doc
  const data: GeoDocument = missing.length || complete ? doc : rest
  return { data, editorial: words.join(' '), running: running.join('') }
}
