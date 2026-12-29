// Ce qui a changé entre deux audits d’un même site, défauts et pages. L’écran Suivi, les agents et les
// visites planifiées partent du même calcul. Une page absente n’a pas toujours disparu, car la visite a pu
// s’arrêter avant elle. Rien ne se dit nouveau, corrigé ou retiré sans cette preuve.
import { comparableSeed, incomplete, limits } from './compare.ts'
import { cleaner, narrowed, outside, sameParameters, sameScope } from './scope.ts'
import { distance, minWords } from './similarity.ts'
import { technicalAudit, type Finding, type Report } from './technical-audit.ts'
import { sitemapRead } from './technical-graph.ts'
import { unrendered } from './technical-page.ts'
import { gone, html, isRedirect } from './technical-record.ts'
import { byPriority, type Rules } from './technical-rules.ts'
import { sealed } from './technical-server.ts'
import type { Triage } from './triage.ts'
import type { Crawl, Page } from './types.ts'

export const ruleChanges = [
  'new',
  'persistent',
  'resolved',
  /** La page du constat a été supprimée, redirigée, ou plus rien n’y mène. */
  'removed',
  'unknown',
  /** La visite ne devait pas lire cette page. */
  'outside',
] as const
export type RuleChange = (typeof ruleChanges)[number]
export const pageChanges = [
  'added',
  'restored',
  'deleted',
  'redirected',
  'unlinked',
  'noindexed',
  'indexable',
  'title',
  'description',
  'h1',
  'canonical',
  'content',
  /** Lue dans le premier audit, sans réponse dans le second. */
  'unread',
  /** Lue dans le second audit, sans pouvoir dire si elle existait déjà. */
  'unseen',
] as const
export type PageChange = (typeof pageChanges)[number]
export const pageTitles: Record<PageChange, string> = {
  added: 'Pages ajoutées',
  restored: 'Pages rétablies',
  deleted: 'Pages supprimées',
  redirected: 'Pages redirigées',
  unlinked: 'Pages que plus rien ne lie',
  noindexed: 'Pages passées en noindex',
  indexable: 'Pages sorties de noindex',
  title: 'Titres modifiés',
  description: 'Méta-descriptions modifiées',
  h1: 'H1 modifiés',
  canonical: 'Canoniques modifiées',
  content: 'Textes largement modifiés',
  unread: 'Pages non relues',
  unseen: 'Pages peut-être nouvelles',
}
/** before et after portent un texte du site. evidence n’en contient jamais. */
export type Proof = {
  url: string
  target?: string
  before?: string
  after?: string
  evidence: string
}
export type PageRow = Proof & { change: PageChange }

type Side = Report & { data: Crawl }

// Ces motifs arrêtent la visite avant la fin du site. Les autres ne touchent qu’une page ou le sitemap.
const interruptions = new Set([
  'limit',
  'stopped',
  'link-budget',
  'storage-budget',
  'rate-limit',
  'unavailable',
  'robots-unavailable',
])
/** La visite a suivi tous les liens qu’elle a rencontrés. */
export const whole = (data: Crawl) =>
  !narrowed(data) &&
  (data.reasons?.length ? !data.reasons.some((code) => interruptions.has(code)) : !data.truncated)

/** Tous les liens de cette réponse sont connus. Une page supprimée ou redirigée n’en donne plus. */
const settled = (page: Page, javascript?: boolean) =>
  !page.error &&
  page.status !== null &&
  (page.status < 400 || gone.has(page.status)) &&
  !page.linksTruncated &&
  (javascript || !unrendered(page))

/**
 * Adresses de from que to aurait lues si elles étaient encore là. Sa visite est allée au bout du site, et a
 * relu chaque page qui y menait. Les autres absences ne prouvent rien.
 */
function vanished({ data: from, graph }: Side, { data: to }: Side) {
  const there = new Set(to.pages.map(({ url }) => url))
  const absent = from.pages.map(({ url }) => url).filter((url) => !there.has(url))
  const unread = to.pages.filter((page) => !settled(page, to.javascript)).map(({ url }) => url)
  if (
    !whole(to) ||
    // Une adresse donnée par la personne n’avait pas besoin d’un lien pour être lue.
    from.scope?.list !== undefined ||
    // Hors de ses dossiers, la première visite ignore quelles pages menaient à celles-ci.
    (narrowed(from) && unread.length > 0) ||
    !from.mobile !== !to.mobile
  )
    return new Set<string>()
  const doubtful = new Set<string>()
  const path = [...unread]
  function doubt(url: string) {
    if (there.has(url) || doubtful.has(url)) return
    doubtful.add(url)
    path.push(url)
  }
  // Avec d’autres paramètres ignorés, une même page porte deux adresses.
  if (!sameParameters(from, to)) {
    const [here, other] = [from, to].map(({ scope }) => {
      const clean = cleaner(scope?.ignore)
      return (url: string) => clean(new URL(url)).href
    })
    const twins = new Set(to.pages.map(({ url }) => here(url)))
    for (const url of absent) if (twins.has(url) || other(url) !== url) doubt(url)
  }
  // Aucun lien n’y menait. Seul un sitemap relu en entier peut dire qu’elle n’y figure plus.
  const { sitemap } = from
  const reread = sitemap?.url === to.sitemap?.url && sitemapRead(to)
  const listed = new Set(reread ? sitemap?.urls : [])
  const redirected = new Set(from.pages.map(({ redirect }) => redirect))
  for (const url of absent) {
    const linked = redirected.has(url) || graph.incoming.get(url)?.some((source) => source !== url)
    if (!linked && !listed.has(url)) doubt(url)
  }
  for (const url of path) {
    for (const target of graph.outgoing.get(url) ?? []) doubt(target)
    const redirect = graph.pages.get(url)?.redirect
    if (redirect) doubt(redirect)
  }
  return new Set(absent.filter((url) => !doubtful.has(url)))
}

/**
 * Une visite de quelques pages ne relit pas toutes les cibles de leurs liens. Un lien en défaut est quand
 * même corrigé si sa page, relue en entier, ne garde que des liens déjà vérifiés par l’audit précédent.
 */
function mended(previous: Crawl, current: Crawl, findings: Finding[]) {
  if (!narrowed(current)) return () => false
  const beyond = outside(current)
  const [then, now] = [previous, current].map(({ pages }) => new Map(pages.map((p) => [p.url, p])))
  const faulty = new Set(findings.map(({ code, url, target }) => [code, url, target].join(' ')))
  return (code: string, url: string) => {
    const page = now.get(url)
    if (!['broken_link', 'redirected_link'].includes(code) || !page || !html(page)) return false
    const linked = new Set(then.get(url)?.links)
    const sound = (target: string) => {
      const read = now.get(target)
      if (read) return read.status !== null
      const known = linked.has(target) && then.get(target)?.status != null
      return known && beyond(target) && !faulty.has([code, url, target].join(' '))
    }
    return !page.linksTruncated && page.links.every(sound)
  }
}

/**
 * Ce contrôle n’a rien dit d’une page lue, parce qu’elle n’était pas concernée. Elle n’avait donc pas ce
 * défaut. Une page en panne ou refusée ne dit rien, elle.
 */
export function spared({ data, graph, rules }: Side, code: string, url: string) {
  const page = graph.pages.get(url)
  if (!page || page.error) return false
  const { category } = rules[code]
  // Une adresse absente du sitemap ne l’est pour de bon que s’il a été lu en entier.
  if (category === 'sitemap' && code !== 'sitemap_missing' && !sitemapRead(data)) return false
  // Une chaîne ne se signale qu’à son départ, et un lien unique que s’il en reste un.
  if (code === 'redirect_chain') return !isRedirect(page)
  if (['single_incoming_link', 'nofollow_only_incoming'].includes(code) && html(page)) return false
  if (page.status === 200) return html(page) || category === 'redirects'
  return isRedirect(page) || gone.has(page.status ?? 0)
}

/** Part du texte remaniée au-delà de laquelle le signaler, en bits d’écart. Voir docs/suivi.md. */
const maxEdit = 12
function rewritten(a: Page, b: Page) {
  if (!a.contentHash || !b.contentHash || a.contentHash === b.contentHash) return
  if (a.wordCount === undefined || b.wordCount === undefined) return
  const gap = a.similarity && b.similarity ? distance(a.similarity, b.similarity) : 0
  const [least, most] = [a.wordCount, b.wordCount].sort((x, y) => x - y)
  if (gap <= maxEdit && (most < minWords || most < least * 1.5)) return
  const words = `Mots · ${a.wordCount} → ${b.wordCount}`
  return gap ? `${words}, empreintes · ${gap} bits d’écart sur 64` : words
}

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim()
const fields = [
  ['title', 'Titre', (page: Page) => tidy(page.title)],
  ['description', 'Méta-description', (page: Page) => tidy(page.description)],
  ['h1', 'H1', (page: Page) => page.h1.map(tidy).filter(Boolean).join(' · ')],
  ['canonical', 'Canonique', (page: Page) => page.canonical],
] as const
const verb = (before: string, after: string) => (!before ? 'ajouté' : !after ? 'retiré' : 'modifié')
const feminine = new Set(['description', 'canonical'])

function edits(a: Page, b: Page, exclusions: boolean) {
  const rows: PageRow[] = []
  const { url } = b
  if (exclusions && a.noindex !== b.noindex)
    rows.push(
      b.noindex
        ? { change: 'noindexed', url, evidence: 'Directive noindex ajoutée' }
        : { change: 'indexable', url, evidence: 'Directive noindex retirée' },
    )
  for (const [change, label, text] of fields) {
    const [before, after] = [text(a), text(b)]
    if (before === after) continue
    const evidence = `${label} ${verb(before, after)}${feminine.has(change) ? 'e' : ''}`
    rows.push({ change, url, before, after, evidence })
  }
  const evidence = rewritten(a, b)
  if (evidence) rows.push({ change: 'content', url, evidence })
  return rows
}

/** Un résultat demandé deux fois se calcule une fois. */
function once<T>(work: () => T) {
  let done: { result: T } | undefined
  return () => (done ??= { result: work() }).result
}

/** Compare deux audits, avec le même tri. Le second a pu être déjà analysé. */
export function evolve(
  previous: Crawl,
  current: Crawl,
  triage?: Triage,
  report = technicalAudit(current, triage),
) {
  comparableSeed(previous, current)
  const then: Side = { data: previous, ...technicalAudit(previous, triage) }
  const now: Side = { data: current, ...report }
  const lost = vanished(then, now)
  const added = vanished(now, then)
  const alike = sameParameters(previous, current)
  const beyond = outside(current)
  const repaired = mended(previous, current, then.findings)

  function judge(code: string, url: string): RuleChange {
    const [a, b] = [then, now].map((side) => {
      const state = side.state(code, url)
      // Sans le constat ignoré, il n’y reste aucun défaut.
      return state === 'ignored' ? 'clear' : state
    })
    const page = now.graph.pages.get(url)
    // Personne n’a demandé cette page. Son constat n’est ni vérifié, ni à vérifier.
    if (b !== 'affected' && beyond(url) && !page) return 'outside'
    const { category, linked = category === 'links' } = now.rules[code]
    if (category === 'sitemap' && previous.sitemap?.url !== current.sitemap?.url) return 'unknown'
    // Avec d’autres paramètres ignorés, les mêmes pages se comptent et se lient autrement.
    if (!alike && (linked || category === 'sitemap' || code.includes('duplicate'))) return 'unknown'
    if (b === 'affected') {
      if (a === 'affected') return 'persistent'
      if (a === 'clear') return 'new'
      return a === 'outside' && (added.has(url) || spared(then, code, url)) ? 'new' : 'unknown'
    }
    if (b === 'clear' || repaired(code, url)) return 'resolved'
    if (b === 'unknown') return 'unknown'
    if (lost.has(url)) return 'removed'
    if (!spared(now, code, url)) return 'unknown'
    return page?.status === 200 ? 'resolved' : 'removed'
  }

  /** Un changement porte sur un contrôle et une page. compare_runs détaille les couples de liens. */
  const rules = once(() => {
    const seen = new Set<string>()
    const rows: { code: string; url: string; change: RuleChange }[] = []
    for (const { code, url } of [...now.findings, ...then.findings]) {
      const key = code + ' ' + url
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ code, url, change: judge(code, url) })
    }
    return rows
  })

  const pages = once(() => {
    const rows: PageRow[] = []
    // Une préproduction met souvent noindex partout. Ce n’est pas un choix fait pour chaque page.
    const exclusions = ![previous, current].some(sealed)
    for (const page of then.graph.pages.values()) {
      const { url } = page
      const next = now.graph.pages.get(url)
      const back = next?.status === 200 && !next.error
      if (page.error || page.status !== 200) {
        const absent = !page.error && (gone.has(page.status ?? 0) || isRedirect(page))
        if (back && absent)
          rows.push({
            change: 'restored',
            url,
            after: tidy(next.title),
            evidence: `HTTP ${page.status} → 200`,
          })
        continue
      }
      const before = tidy(page.title)
      if (!next) {
        if (beyond(url)) continue
        rows.push(
          lost.has(url)
            ? { change: 'unlinked', url, before, evidence: 'Aucune page lue n’y mène' }
            : { change: 'unread', url, before, evidence: 'Absente du second audit' },
        )
      } else if (next.error || next.status === null)
        rows.push({ change: 'unread', url, before, evidence: 'Sans réponse exploitable' })
      else if (gone.has(next.status))
        rows.push({ change: 'deleted', url, before, evidence: `HTTP 200 → ${next.status}` })
      else if (isRedirect(next))
        rows.push({
          change: 'redirected',
          url,
          before,
          evidence: `HTTP 200 → ${next.status}`,
          ...(next.redirect && { target: next.redirect }),
        })
      else if (!back)
        rows.push({ change: 'unread', url, before, evidence: `HTTP 200 → ${next.status}` })
      else if (html(page) && html(next)) rows.push(...edits(page, next, exclusions))
    }
    const unasked = outside(previous)
    for (const page of now.graph.pages.values()) {
      const { url, status, error } = page
      if (then.graph.pages.has(url) || status !== 200 || error) continue
      const after = tidy(page.title)
      if (added.has(url))
        rows.push({ change: 'added', url, after, evidence: 'Absente du premier audit' })
      else if (!unasked(url))
        rows.push({ change: 'unseen', url, after, evidence: 'Absente du premier audit, incomplet' })
    }
    return rows
  })

  const partial =
    [previous, current].some(incomplete) ||
    !alike ||
    !sameScope(previous, current) ||
    !previous.mobile !== !current.mobile
  return { then, now, partial, rules, pages }
}

/** Ce que l’écran Suivi montre, une partie à la fois. */
const parts = {
  new: ['new'],
  resolved: ['resolved', 'removed'],
  added: ['added', 'restored'],
  gone: ['deleted', 'redirected', 'unlinked'],
  edited: ['noindexed', 'indexable', 'title', 'description', 'h1', 'canonical', 'content'],
  /** Un défaut pas revérifié, ou dont rien ne dit s’il est nouveau, se range comme une page. */
  unknown: ['unread', 'unseen'],
} as const satisfies Record<string, readonly (RuleChange | PageChange)[]>
export type Part = keyof typeof parts
/** Au-delà, la fenêtre annonce le total sans tout recevoir. */
export const maxProofs = 1000
export type Group = {
  change: (typeof parts)[Part][number]
  /** Contrôle concerné. Absent pour un changement de page. */
  code?: string
  /** Pages concernées, chacune comptée une fois. */
  urls: number
  /** Preuves, dont rows ne garde que les premières. */
  total: number
  /** Celles d’un défaut viennent du premier audit, sauf s’il est nouveau (new) ou peut l’être (unseen). */
  rows: Proof[]
}
type Defect = Group & { code: string }
const isDefect = (group: Group): group is Defect => !!group.code
type Extent = { rules: number; urls: number }
export type Evolution = {
  notes: string[]
  /** Groupes par priorité. Une page présente dans plusieurs compte une fois dans urls. */
  parts: Record<Part, { urls: number; groups: Group[] }>
  /** Défauts présents dans les deux audits. */
  persistent: Extent
  /** Défauts partis avec une page qui répondait bien. Personne ne les a corrigés. */
  lost: Extent
}

// Erreurs dont chaque cible compte. Une page qui en avait déjà une peut en gagner une autre.
const breakages = new Set(['broken_link', 'broken_external', 'image_broken', 'asset_broken'])
/** Pages, fichiers et liens externes qui répondaient bien. */
function sound({ pages }: Crawl) {
  const files = pages.flatMap((page) => page.resources?.checked ?? [])
  const links = pages.flatMap((page) => page.outbound?.checked ?? [])
  const fine = (status: number | null, limit: number) => status !== null && status < limit
  return new Set(
    [
      ...pages.filter(({ error, status }) => !error && fine(status, 400)),
      ...files.filter(({ html, status }) => !html && fine(status, 300)),
      ...links.filter(({ status }) => fine(status, 300)),
    ].map(({ url }) => url),
  )
}

/** Range les preuves par changement et par contrôle. */
function collect(rules: Rules) {
  const found = new Map<string, { group: Group; urls: Set<string> }>()
  function add(change: Group['change'], proof: Proof, code?: string) {
    const key = change + ' ' + (code ?? '')
    if (!found.has(key))
      found.set(key, { group: { change, code, urls: 0, total: 0, rows: [] }, urls: new Set() })
    const { group, urls } = found.get(key)!
    const { url, target, before, after, evidence } = proof
    group.urls = urls.add(url).size
    if (++group.total <= maxProofs) group.rows.push({ url, target, before, after, evidence })
  }
  const worst = byPriority<Defect>(rules, (group) => group.urls)
  function part(changes: readonly string[]) {
    const kept = [...found.values()].filter(({ group }) => changes.includes(group.change))
    // Les défauts d’abord, du plus grave au moins grave. Les pages suivent l’ordre annoncé.
    const groups = kept
      .map(({ group }) => group)
      .sort((a, b) =>
        isDefect(a) && isDefect(b)
          ? worst(a, b)
          : Number(isDefect(b)) - Number(isDefect(a)) ||
            changes.indexOf(a.change) - changes.indexOf(b.change),
      )
    return { urls: new Set(kept.flatMap(({ urls }) => [...urls])).size, groups }
  }
  return { add, part }
}

/** Contrôles et pages d’une série de constats. */
function extent() {
  const [rules, urls] = [new Set<string>(), new Set<string>()]
  return {
    add: ({ code, url }: Finding) => void (rules.add(code), urls.add(url)),
    size: () => ({ rules: rules.size, urls: urls.size }),
  }
}

/** Ce que l’écran Suivi montre et ce qu’une visite planifiée annonce. */
export function evolution({ then, now, rules, pages }: ReturnType<typeof evolve>): Evolution {
  const judged = new Map(rules().map(({ code, url, change }) => [code + ' ' + url, change]))
  const changeOf = ({ code, url }: Finding) => judged.get(code + ' ' + url)!
  const { add, part } = collect(now.rules)
  const [persistent, lost] = [extent(), extent()]

  const targets = (findings: Finding[]) =>
    new Set(findings.filter(({ code }) => breakages.has(code)).map((f) => f.code + ' ' + f.target))
  const known = targets(then.findings)
  const healthy = sound(then.data)
  /**
   * La page avait déjà ce défaut, mais pas à cause de cette cible. Elle répondait bien, ou manquait à une
   * page dont chaque cible a été vérifiée.
   */
  const fresh = ({ code, url, target }: Finding) =>
    !!target &&
    breakages.has(code) &&
    !known.has(code + ' ' + target) &&
    (healthy.has(target) || then.thorough(code, url))

  for (const finding of now.findings) {
    const change = changeOf(finding)
    if (change === 'persistent') persistent.add(finding)
    if (change === 'new' || (change === 'persistent' && fresh(finding)))
      add('new', finding, finding.code)
    else if (change === 'unknown') add('unseen', finding, finding.code)
  }
  for (const finding of then.findings) {
    const change = changeOf(finding)
    const page = then.graph.pages.get(finding.url)
    // Une page tombée en 404 n’a pas corrigé son titre. Une erreur que plus rien ne lie est corrigée.
    if (change === 'removed' && page?.status === 200 && !page.error) lost.add(finding)
    else if (change === 'resolved' || change === 'removed') add(change, finding, finding.code)
    // Présent dans les deux audits, un constat incertain est déjà compté.
    else if (change === 'unknown' && now.state(finding.code, finding.url) !== 'affected')
      add('unread', finding, finding.code)
  }
  for (const { change, ...proof } of pages()) add(change, proof)

  return {
    notes: limits(then.data, now.data),
    parts: {
      new: part(parts.new),
      resolved: part(parts.resolved),
      added: part(parts.added),
      gone: part(parts.gone),
      edited: part(parts.edited),
      unknown: part(parts.unknown),
    },
    persistent: persistent.size(),
    lost: lost.size(),
  }
}
