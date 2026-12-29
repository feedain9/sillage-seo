// Contrôles qui comparent une page aux autres. Une cible non vérifiée n’est jamais déclarée saine.
import { incomplete } from './compare.ts'
import { insights } from './insights.ts'
import { narrowed } from './scope.ts'
import { distance, neighbours } from './similarity.ts'
import {
  hasOtherCanonical,
  html,
  indexable,
  isRedirect,
  redirects,
  type Graph,
  type Recorder,
} from './technical-record.ts'
import type { AuditCode } from './technical-rules.ts'
import type { Crawl, Page } from './types.ts'

/** Une page jamais lue peut contenir le lien ou le doublon cherché. */
const unfinished = (data: Crawl) => incomplete(data) || narrowed(data)

export function checkRedirects(data: Crawl, graph: Graph, { check }: Recorder) {
  const { loops, chains } = insights(data, graph)
  const cycles = new Set(loops.flat())
  const starts = new Map(chains.map((chain) => [chain.urls[0], chain]))
  const incoming = new Map<string, string[]>()
  const unresolved = new Set<string>()
  for (const p of graph.pages.values()) {
    if (!isRedirect(p)) continue
    check('redirect_missing_target', p.url, !p.redirect, 'Location absente ou inexploitable')
    check(
      'redirect_temporary',
      p.url,
      [302, 303, 307].includes(p.status!),
      'HTTP ' + p.status,
      p.redirect,
    )
    if (!p.redirect) continue
    const sources = incoming.get(p.redirect) ?? []
    sources.push(p.url)
    incoming.set(p.redirect, sources)
    const status = graph.pages.get(p.redirect)?.status
    check(
      'redirect_target_error',
      p.url,
      status == null ? undefined : status >= 400,
      'Cible HTTP ' + status,
      p.redirect,
    )
    if (status == null) unresolved.add(p.url)
    if (p.url.startsWith('https:'))
      check('redirect_downgrade', p.url, p.redirect.startsWith('http:'), 'HTTPS vers HTTP', p.redirect)
  }
  // Propagation à rebours, une seule visite par URL, même si les redirections
  // convergent. Une adresse qui mène à une boucle n’aboutit pas non plus.
  const endless = new Set(cycles)
  for (const reached of [unresolved, endless])
    for (const url of reached) for (const source of incoming.get(url) ?? []) reached.add(source)
  for (const p of graph.pages.values()) {
    if (!isRedirect(p) || !p.redirect) continue
    check(
      'redirect_loop',
      p.url,
      endless.has(p.url) || (unresolved.has(p.url) ? undefined : false),
      cycles.has(p.url)
        ? 'Retour à une URL déjà visitée dans le cycle'
        : 'Mène à une boucle de redirections',
      p.redirect,
    )
    if (incoming.has(p.url) || endless.has(p.url)) continue
    const chain = starts.get(p.url)
    check(
      'redirect_chain',
      p.url,
      chain ? true : unresolved.has(p.url) ? undefined : false,
      'Sauts observés · ' + chain?.hops,
      chain?.urls.at(-1),
    )
  }
}

export function checkLinks(
  p: Page,
  graph: Graph,
  { check, unknown }: Recorder,
  legacyTruncation: boolean,
  javascript: boolean,
) {
  const targets = graph.outgoing.get(p.url) ?? []
  // Une liste complète et vide constitue un résultat connu.
  for (const code of ['broken_link', 'redirected_link'] as const) check(code, p.url, false, '')
  if (p.linksTruncated ?? legacyTruncation) unknown(p.url, ['broken_link', 'redirected_link'])
  for (const target of targets) {
    const status = graph.pages.get(target)?.status
    if (status == null) {
      unknown(p.url, ['broken_link', 'redirected_link'])
      continue
    }
    const evidence = 'Cible HTTP ' + status
    check('broken_link', p.url, status >= 400, evidence, target)
    check('redirected_link', p.url, redirects.has(status), evidence, target)
  }
  // Une application JavaScript peut ajouter ses liens après le chargement.
  const waiting = p.linksTruncated || (!javascript && p.technical?.emptyApp)
  check(
    'no_outgoing_links',
    p.url,
    targets.some((url) => url !== p.url) ? false : waiting ? undefined : true,
    'Aucun lien vers une autre page du site',
  )
  const nofollow = p.technical?.nofollowLinks
  check(
    'nofollow_link',
    p.url,
    nofollow && nofollow.length > 0,
    'Cibles liées en nofollow · ' + nofollow?.length,
    p.links[nofollow?.[0] ?? -1],
  )
}

/** Liens reçus par chaque page. Une page ne compte pas ses propres liens vers elle-même. */
export function checkIncoming(data: Crawl, graph: Graph, { check }: Recorder) {
  const partial = unfinished(data)
  const followed = new Set<string>()
  const unread = new Set<string>()
  for (const { url, links, technical, http } of graph.pages.values()) {
    if (technical?.nofollow || http?.nofollow) continue
    const nofollow = new Set(technical?.nofollowLinks)
    for (const [i, target] of links.entries())
      if (target !== url && !nofollow.has(i)) (technical ? followed : unread).add(target)
  }
  for (const p of graph.pages.values()) {
    if (p.url === data.seed || !html(p)) continue
    const sources = graph.incoming.get(p.url)?.filter((url) => url !== p.url) ?? []
    if (!sources.length) continue
    if (indexable(p))
      check(
        'single_incoming_link',
        p.url,
        sources.length > 1 ? false : partial ? undefined : true,
        'Une seule page du crawl contient un lien vers cette URL',
        sources[0],
      )
    check(
      'nofollow_only_incoming',
      p.url,
      followed.has(p.url) ? false : partial || unread.has(p.url) ? undefined : true,
      'Pages sources en nofollow · ' + sources.length,
      sources[0],
    )
  }
}

export function checkDestination(
  kind: 'canonical' | 'hreflang',
  url: string,
  target: string,
  graph: Graph,
  { check, unknown }: Recorder,
) {
  const dest = graph.pages.get(target)
  const error = `${kind}_target_error` as const
  const redirect = `${kind}_target_redirect` as const
  const noindex = `${kind}_target_noindex` as const
  const others: AuditCode[] =
    kind === 'canonical' ? ['canonical_chain'] : ['hreflang_return_missing', 'hreflang_noncanonical']
  if (!dest || dest.status === null) {
    unknown(url, [error, redirect, noindex, ...others])
    return
  }
  check(error, url, dest.status >= 400, 'Cible HTTP ' + dest.status, target)
  check(redirect, url, redirects.has(dest.status), 'Cible HTTP ' + dest.status, target)
  if (dest.status !== 200 || target === url) return
  check(
    noindex,
    url,
    dest.noindex || (dest.error ? undefined : false),
    'Cible HTTP 200 avec noindex',
    target,
  )
  if (dest.error) {
    unknown(url, others)
    return
  }
  if (!html(dest)) return
  check(
    kind === 'canonical' ? 'canonical_chain' : 'hreflang_noncanonical',
    url,
    hasOtherCanonical(dest),
    'Autre canonique déclarée par la cible',
    target,
  )
  if (kind === 'canonical') return
  const back = dest.technical
  const found = back?.hreflang.some((v) => v.url === url)
  check(
    'hreflang_return_missing',
    url,
    found ? false : !back || back.hreflangTruncated ? undefined : true,
    'Aucune variante HTML ne renvoie à la source',
    target,
  )
}

const variantChecks = [
  'hreflang_self_missing',
  'hreflang_conflict',
  'hreflang_shared',
  'hreflang_lang_mismatch',
  'hreflang_x_default_missing',
  'hreflang_target_error',
  'hreflang_target_redirect',
  'hreflang_target_noindex',
  'hreflang_noncanonical',
  'hreflang_return_missing',
] as const
const language = (code: string) => code.toLowerCase().split('-', 1)[0]

export function checkVariants(p: Page, graph: Graph, record: Recorder) {
  const { check, unknown } = record
  const { url, technical: t } = p
  if (!t) {
    unknown(url, ['hreflang_invalid', ...variantChecks])
    return
  }
  check(
    'hreflang_invalid',
    url,
    t.hreflangInvalid > 0 || (t.hreflangTruncated ? undefined : false),
    'Déclarations invalides · ' + t.hreflangInvalid,
  )
  // Destination de chaque code, puis langues principales de chaque destination.
  const targets = new Map<string, Set<string>>()
  const variants = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const variant of t.hreflang) {
    const lang = variant.lang.toLowerCase()
    if (variants.has(lang) && variants.get(lang) !== variant.url) conflicts.add(lang)
    variants.set(lang, variant.url)
    const languages = targets.get(variant.url) ?? new Set()
    if (lang !== 'x-default') languages.add(language(lang))
    targets.set(variant.url, languages)
  }
  const complete = t.hreflangTruncated ? undefined : true
  if (!complete) {
    for (const code of variantChecks) {
      if (code !== 'hreflang_self_missing' || !targets.has(url)) unknown(url, [code])
    }
  }
  if (!targets.size) return
  check(
    'hreflang_self_missing',
    url,
    targets.has(url) ? false : complete,
    'Aucune déclaration HTML vers cette même URL',
  )
  check(
    'hreflang_conflict',
    url,
    conflicts.size > 0,
    'Codes associés à plusieurs URL · ' + conflicts.size,
  )
  const shared = [...targets].find(([, languages]) => languages.size > 1)
  check(
    'hreflang_shared',
    url,
    !!shared,
    `Même adresse pour ${shared?.[1].size} langues différentes`,
    shared?.[0],
  )
  check(
    'hreflang_x_default_missing',
    url,
    variants.has('x-default') ? false : complete,
    'Aucune variante x-default',
  )
  const own = targets.get(url)
  if (own?.size && t.lang)
    check(
      'hreflang_lang_mismatch',
      url,
      !own.has(language(t.lang)),
      'La variante de cette URL et l’attribut lang annoncent deux langues',
    )
  for (const target of targets.keys())
    if (target !== url) checkDestination('hreflang', url, target, graph, record)
}

/** Vrai quand aucun fichier ni aucune adresse du sitemap n’a manqué. */
export const sitemapRead = ({ sitemap }: Pick<Crawl, 'sitemap'>) =>
  !!sitemap && sitemap.files > 0 && !sitemap.errors.length && !sitemap.skipped

export function checkSitemap(
  data: Crawl,
  listed: Set<string>,
  graph: Graph,
  { check, unknown }: Recorder,
) {
  const partial = unfinished(data)
  for (const url of listed) {
    const p = graph.pages.get(url)
    check(
      'sitemap_blocked',
      url,
      p?.error === 'robots' ? true : p?.status == null ? undefined : false,
      'Accès à cette URL refusé à Sillage',
    )
    if (!p || p.status === null) {
      unknown(url, [
        'sitemap_http_error',
        'sitemap_redirect',
        'sitemap_noindex',
        'sitemap_noncanonical',
      ])
      if (url !== data.seed) unknown(url, ['sitemap_unlinked'])
      continue
    }
    check('sitemap_http_error', url, p.status >= 400, 'HTTP ' + p.status)
    check('sitemap_redirect', url, isRedirect(p), 'HTTP ' + p.status, p.redirect)
    if (p.status !== 200) continue
    check(
      'sitemap_noindex',
      url,
      p.noindex || (p.error ? undefined : false),
      'Directive noindex sur une URL déclarée',
    )
    if (p.error) {
      unknown(url, ['sitemap_noncanonical'])
      if (url !== data.seed) unknown(url, ['sitemap_unlinked'])
      continue
    }
    if (!html(p)) continue
    check(
      'sitemap_noncanonical',
      url,
      hasOtherCanonical(p),
      'La canonique diffère de l’URL déclarée',
      p.canonical,
    )
    if (url === data.seed) continue
    const incoming = graph.incoming.get(url)?.some((from) => from !== url)
    check(
      'sitemap_unlinked',
      url,
      incoming ? false : partial ? undefined : true,
      'Aucun lien depuis une autre page du crawl',
    )
  }
  // Un seul sitemap est lu. Un site qui en déclare plusieurs peut lister la page ailleurs.
  const others = (graph.pages.get(data.seed)?.site?.sitemaps ?? 0) > 1
  const complete = sitemapRead(data) && !others
  for (const p of graph.pages.values()) {
    if (!indexable(p)) continue
    check(
      'sitemap_missing',
      p.url,
      listed.has(p.url) ? false : complete ? true : undefined,
      'URL absente des fichiers XML lus',
    )
  }
}

/** Fichiers communs à tout le site, rattachés à l’URL de départ. */
export function checkSite(data: Crawl, graph: Graph, { check }: Recorder) {
  const url = data.seed
  const site = graph.pages.get(url)?.site
  const { sitemap } = data
  check('robots_missing', url, site && site.robots >= 400, 'robots.txt · HTTP ' + site?.robots)
  if (!site || site.robots < 400) {
    check('robots_invalid', url, site && site.invalid > 0, 'Lignes ignorées · ' + site?.invalid)
    check('robots_sitemap_missing', url, site && !site.sitemaps, 'Aucune ligne Sitemap exploitable')
  }
  if (!sitemap) return
  check(
    'sitemap_unreadable',
    url,
    sitemap.errors.length > 0,
    `Erreurs de lecture · ${sitemap.errors.length}, fichiers lus · ${sitemap.files}`,
  )
  // Un arrêt laisse des fichiers non lus, comptés avec les entrées ignorées.
  const cut = ['stopped', 'rate-limit', 'unavailable'].some((reason) => data.reasons?.includes(reason))
  check(
    'sitemap_skipped',
    url,
    sitemap.skipped > 0 && (cut ? undefined : true),
    'Entrées ignorées · ' + sitemap.skipped,
  )
}

const identical: [AuditCode, string, (p: Page) => string | undefined][] = [
  ['duplicate_title', 'Même titre', (p) => p.title],
  ['duplicate_description', 'Même description', (p) => p.description],
  ['duplicate_h1', 'Même H1', (p) => p.h1.find((h) => h.trim())],
  ['duplicate_content', 'Même empreinte de texte', (p) => p.contentHash],
]

export function checkDuplicates(data: Crawl, record: Recorder) {
  const { check, unknown } = record
  const pages = data.pages.filter(indexable)
  const partialCrawl = unfinished(data)
  for (const [code, evidence, read] of identical) {
    const text = code === 'duplicate_content'
    const groups = new Map<string, Page[]>()
    let partial = partialCrawl
    for (const p of pages) {
      if (text && p.wordCount === 0) continue
      const value = read(p)?.trim()
      if (!value) {
        if (text) {
          unknown(p.url, [code])
          partial = true
        }
        continue
      }
      // Les collecteurs bornent ces chaînes. Un même préfixe ne suffit pas
      // pour établir que les titres ou les descriptions sont identiques.
      if (!text && value.length >= 2048) {
        unknown(p.url, [code])
        continue
      }
      const group = groups.get(value) ?? []
      group.push(p)
      groups.set(value, group)
    }
    for (const group of groups.values()) {
      for (const p of group)
        check(
          code,
          p.url,
          group.length > 1 || (partial ? undefined : false),
          `${evidence} sur ${group.length} URL`,
          (p === group[0] ? group[1] : group[0])?.url,
        )
    }
  }
  checkSimilar(pages, partialCrawl, record)
}

// Deux textes identiques relèvent de duplicate_content. Ici, le texte éditorial est
// proche ou identique, mais la page complète diffère.
function checkSimilar(pages: Page[], partialCrawl: boolean, { check, unknown }: Recorder) {
  const groups = new Map<string, Page[]>()
  let partial = partialCrawl
  for (const p of pages) {
    if (p.similarity === undefined) {
      unknown(p.url, ['near_duplicate'])
      partial = true
    } else if (p.similarity) {
      const group = groups.get(p.similarity) ?? []
      // Deux pages de texte différent suffisent à donner un exemple à toutes les autres.
      if (!group.length || (group.length === 1 && group[0].contentHash !== p.contentHash)) group.push(p)
      groups.set(p.similarity, group)
    }
  }
  const near = neighbours([...groups.keys()])
  for (const p of pages) {
    if (!p.similarity) continue
    const other =
      groups.get(p.similarity)!.find((q) => q.contentHash !== p.contentHash) ??
      groups.get(near.get(p.similarity)?.value ?? '')?.[0]
    const gap = other ? distance(p.similarity, other.similarity!) : 0
    check(
      'near_duplicate',
      p.url,
      other ? true : partial ? undefined : false,
      `Empreintes du texte éditorial · ${gap} bits d’écart sur 64`,
      other?.url,
    )
  }
}
