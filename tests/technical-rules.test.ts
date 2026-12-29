import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isCrawl } from '../src/snapshot.ts'
import { auditRules, technicalAudit } from '../src/technical-audit.ts'
import { oneTarget, perTarget } from '../src/technical-rules.ts'
import type { Crawl, Page, PageHttp, PageResource, TechnicalPage } from '../src/types.ts'
import { healthyMarkup } from './technical-markup.ts'

const paths = ['', 'guide', 'guide-en', 'contact', 'variante', 'ancienne'] as const
type Path = (typeof paths)[number]
type Site = { data: Crawl; at: (path: string) => Page; url: (path: string) => string }

// Un site complet, sans défaut. Toutes les règles s’y appliquent au moins une fois.
function healthy(seed = 'https://audit.test/'): Site {
  const url = (path: string) => seed + path
  const hreflang = [
    { lang: 'fr', url: url('guide') },
    { lang: 'en', url: url('guide-en') },
    { lang: 'x-default', url: url('guide') },
  ]
  const fingerprints = ['0', 'f', '3', 'c', '5', 'a'].map((s) => s.repeat(16))
  const allowed = { allowed: true, line: null }
  const pages = paths.map((path, i): Page => {
    const localized = path.startsWith('guide')
    return {
      url: url(path),
      depth: path ? 1 : 0,
      status: 200,
      contentType: 'text/html',
      title: `Maison Orme, rubrique ${path || 'accueil'}`,
      description: `Présentation de la rubrique ${path || 'accueil'}, avec les horaires, les tarifs et les contacts utiles.`,
      canonical: url(path === 'variante' ? 'guide' : path),
      h1: ['Rubrique ' + (path || 'accueil')],
      noindex: false,
      links: ['', 'guide', 'guide-en', 'contact', 'variante'].map(url),
      error: '',
      redirect: '',
      wordCount: 400,
      contentHash: 'empreinte-' + path,
      similarity: fingerprints[i],
      searchBlocked: [],
      technical: healthyMarkup({
        lang: path === 'guide-en' ? 'en-GB' : 'fr',
        hreflang: localized ? hreflang : [],
      }),
      http: {
        ms: 200,
        bytes: 9000,
        gzip: true,
        charset: true,
        nofollow: false,
        hsts: true,
        csp: true,
        nosniff: true,
        frame: true,
      },
      geo: {
        bots: {
          'OAI-SearchBot': allowed,
          'Claude-SearchBot': allowed,
          PerplexityBot: allowed,
          'ChatGPT-User': allowed,
          'Claude-User': allowed,
          'Perplexity-User': allowed,
          GPTBot: allowed,
          ClaudeBot: allowed,
        },
        document: {
          h2: 2,
          paragraphs: 4,
          passages: 2,
          sources: 1,
          jsonLd: 1,
          invalidJson: 0,
          limited: false,
          types: ['WebPage'],
          missing: [],
        },
      },
      ...(path ? {} : { site: { robots: 200, invalid: 0, sitemaps: 1 } }),
    }
  })
  // Trois fichiers sains, contrôlés avec la page de départ puis repris par les autres.
  const files = (['style', 'script', 'image'] as const).map((kind): PageResource => ({
    url: url(kind),
    kind,
    status: 200,
    error: '',
    redirect: '',
    bytes: 40_000,
    compressed: kind !== 'image',
    cached: true,
    html: false,
    blocked: [],
  }))
  const partner = { url: 'https://partenaire.example/', status: 200, error: '' }
  for (const [i, page] of pages.entries()) {
    page.resources = { checked: i ? [] : files, used: [0, 1, 2], unchecked: 0, external: 0 }
    page.outbound = { checked: i ? [] : [partner], used: [0], unchecked: 0 }
  }
  const moved = pages.at(-1)!
  Object.assign(moved, { status: 301, redirect: url('guide'), links: [], canonical: '' })
  for (const key of [
    'technical',
    'http',
    'similarity',
    'contentHash',
    'wordCount',
    'resources',
    'outbound',
  ] as const)
    delete moved[key]
  const listed = ['', 'guide', 'guide-en', 'contact'].map(url)
  const data: Crawl = {
    seed,
    pages,
    truncated: false,
    javascript: false,
    limit: 100,
    rulesVersion: '0.5',
    created: '2026-12-26T10:00:00.000Z',
    sitemap: { url: url('sitemap.xml'), urls: listed, files: 1, errors: [], skipped: 0 },
  }
  const at = (path: string) => data.pages.find((p) => p.url === url(path))!
  return { data, at, url }
}

type Change = (site: Site) => void
const set =
  (path: Path, values: Partial<Page>): Change =>
  ({ at }) =>
    Object.assign(at(path), values)
const markup =
  (values: Partial<TechnicalPage>, path: Path = 'guide'): Change =>
  ({ at }) =>
    Object.assign(at(path).technical!, values)
const http =
  (values: Partial<PageHttp>, path: Path = 'guide'): Change =>
  ({ at }) =>
    Object.assign(at(path).http!, values)
const drop =
  (key: keyof Page, path: Path = 'guide'): Change =>
  ({ at }) => {
    delete at(path)[key]
  }
const both =
  (...changes: Change[]): Change =>
  (site) =>
    changes.forEach((change) => change(site))
const partial: Change = ({ data }) => Object.assign(data, { truncated: true, reasons: ['limit'] })
const scope =
  (values: Crawl['scope']): Change =>
  ({ data }) =>
    Object.assign(data, { scope: values })
const unread = (path: Path = 'guide') => set(path, { status: null, error: 'fetch' })
const target =
  (path: Path, key: 'redirect' | 'canonical', to: string): Change =>
  ({ at, url }) =>
    Object.assign(at(path), { [key]: to.includes(':') ? to : url(to) })
/** Garder les liens vers guide sur les pages indiquées seulement. */
const linkedFrom =
  (...sources: Path[]): Change =>
  ({ data, url }) => {
    for (const p of data.pages)
      if (!sources.map(url).includes(p.url)) p.links = p.links.filter((href) => href !== url('guide'))
  }
const nofollowGuide: Change = ({ data, url }) => {
  for (const p of data.pages)
    if (p.technical)
      p.technical.nofollowLinks = p.links.flatMap((href, i) => (href === url('guide') ? [i] : []))
}
const twin =
  (key: 'title' | 'description' | 'contentHash' | 'h1'): Change =>
  ({ at }) =>
    Object.assign(at('guide'), { [key]: at('contact')[key] })
const variants =
  (...list: [string, string][]): Change =>
  ({ at, url }) => {
    at('guide').technical!.hreflang = list.map(([lang, path]) => ({ lang, url: url(path) }))
  }
const rename =
  (path: string): Change =>
  ({ at, url }) =>
    Object.assign(at('contact'), { url: url(path), canonical: url(path) })
const xml =
  (values: Partial<NonNullable<Crawl['sitemap']>>): Change =>
  ({ data }) =>
    Object.assign(data.sitemap!, values)
const document =
  (values: object): Change =>
  ({ at }) =>
    Object.assign(at('guide').geo!.document!, values)
const robots = (values: object) =>
  set('', { site: { robots: 200, invalid: 0, sitemaps: 1, ...values } })

/** Modifier le fichier de ce type, appelé par toutes les pages. */
const file =
  (kind: PageResource['kind'], values: Partial<PageResource>): Change =>
  ({ at }) =>
    Object.assign(
      at('').resources!.checked.find((f) => f.kind === kind)!,
      values,
    )
const silent = { status: null, error: 'fetch', bytes: null }
const partner =
  (status: number | null, error = ''): Change =>
  ({ at }) =>
    Object.assign(at('').outbound!.checked[0], { status, error })

type Case = {
  bad: Change
  /** Donnée manquante. Absent quand la règle peut toujours conclure. */
  unknown?: Change
  on?: string
  seed?: string
}
const noMarkup = drop('technical')
const long = 'a'.repeat(182)
const cases: Record<string, Case> = {
  http_4xx: { bad: set('guide', { status: 410 }), unknown: unread() },
  http_5xx: { bad: set('guide', { status: 502 }), unknown: unread() },
  crawl_failed: { bad: unread(), unknown: set('guide', { status: null }) },
  robots_blocked: { bad: set('guide', { status: null, error: 'robots' }), unknown: unread() },
  robots_missing: { bad: robots({ robots: 404 }), unknown: drop('site', ''), on: '' },
  robots_invalid: { bad: robots({ invalid: 2 }), unknown: drop('site', ''), on: '' },
  robots_sitemap_missing: { bad: robots({ sitemaps: 0 }), unknown: drop('site', ''), on: '' },
  broken_link: { bad: set('contact', { status: 404 }), unknown: unread('contact') },
  redirected_link: {
    bad: both(set('contact', { status: 301 }), target('contact', 'redirect', '')),
    unknown: unread('contact'),
  },
  broken_external: { bad: partner(404), unknown: partner(null, 'fetch') },
  deep_page: {
    bad: set('guide', { depth: 4 }),
    unknown: both(set('guide', { depth: 4 }), scope({ exclude: ['/blog/'] })),
  },
  single_incoming_link: {
    bad: linkedFrom('contact'),
    unknown: both(linkedFrom('contact'), partial),
  },
  no_outgoing_links: {
    bad: set('guide', { links: ['https://audit.test/guide'] }),
    unknown: both(set('guide', { links: [] }), markup({ emptyApp: true })),
  },
  nofollow_link: { bad: markup({ nofollowLinks: [0, 3] }), unknown: noMarkup },
  nofollow_only_incoming: { bad: nofollowGuide, unknown: both(nofollowGuide, partial) },
  anchor_empty: { bad: markup({ emptyAnchors: 1 }), unknown: noMarkup },
  anchor_generic: { bad: markup({ genericAnchors: 1 }), unknown: noMarkup },
  local_url: { bad: markup({ localUrls: 1 }), unknown: noMarkup },
  link_malformed: { bad: markup({ malformedLinks: 1 }), unknown: noMarkup },
  link_insecure: { bad: markup({ insecureLinks: 1 }), unknown: noMarkup },
  fragment_missing: { bad: markup({ missingFragments: 1 }), unknown: noMarkup },
  url_long: { bad: rename(long), on: long },
  url_uppercase: { bad: rename('Contact'), on: 'Contact' },
  url_underscore: { bad: rename('nous_ecrire'), on: 'nous_ecrire' },
  url_double_slash: { bad: rename('aide//contact'), on: 'aide//contact' },
  url_space: { bad: rename('nous%20ecrire'), on: 'nous%20ecrire' },
  url_params: { bad: rename('c?a&b&c&d&e'), on: 'c?a&b&c&d&e' },
  url_tracking: { bad: rename('c?UTM_source=x'), on: 'c?UTM_source=x' },
  url_repeated: { bad: rename('a/b/a/a'), on: 'a/b/a/a' },
  redirect_missing_target: { bad: set('ancienne', { redirect: '' }), on: 'ancienne' },
  redirect_loop: {
    bad: target('ancienne', 'redirect', 'ancienne'),
    unknown: target('ancienne', 'redirect', 'absente'),
    on: 'ancienne',
  },
  redirect_chain: {
    bad: both(set('contact', { status: 301 }), target('contact', 'redirect', 'ancienne')),
    unknown: both(set('contact', { status: 301 }), target('contact', 'redirect', 'absente')),
    on: 'contact',
  },
  redirect_target_error: {
    bad: set('guide', { status: 404 }),
    unknown: target('ancienne', 'redirect', 'absente'),
    on: 'ancienne',
  },
  redirect_temporary: { bad: set('ancienne', { status: 302 }), on: 'ancienne' },
  meta_refresh: { bad: markup({ refresh: true }), unknown: noMarkup },
  noindex: {
    bad: set('guide', { noindex: true }),
    unknown: set('guide', { error: 'render' }),
  },
  noindex_canonical: { bad: set('variante', { noindex: true }), on: 'variante' },
  page_nofollow: { bad: http({ nofollow: true }), unknown: drop('http') },
  search_engine_blocked: {
    bad: set('guide', { searchBlocked: ['Googlebot'] }),
    unknown: drop('searchBlocked'),
  },
  soft_404: { bad: set('guide', { title: 'Erreur 404 | Maison Orme', wordCount: 30 }) },
  canonical_missing: { bad: set('guide', { canonical: '' }) },
  canonical_multiple: { bad: markup({ canonicalCount: 2 }), unknown: noMarkup },
  canonical_external: { bad: target('guide', 'canonical', 'https://autre.test/') },
  canonical_insecure: { bad: target('guide', 'canonical', 'http://audit.test/guide') },
  canonical_homepage: { bad: target('guide', 'canonical', '') },
  canonical_target_error: {
    bad: set('guide', { status: 404 }),
    unknown: target('variante', 'canonical', 'absente'),
    on: 'variante',
  },
  canonical_target_redirect: {
    bad: target('variante', 'canonical', 'ancienne'),
    unknown: target('variante', 'canonical', 'absente'),
    on: 'variante',
  },
  canonical_target_noindex: {
    bad: set('guide', { noindex: true }),
    unknown: target('variante', 'canonical', 'absente'),
    on: 'variante',
  },
  canonical_chain: {
    bad: target('guide', 'canonical', 'contact'),
    unknown: target('variante', 'canonical', 'absente'),
    on: 'variante',
  },
  sitemap_http_error: { bad: set('guide', { status: 404 }), unknown: unread() },
  sitemap_redirect: {
    bad: both(set('guide', { status: 301 }), target('guide', 'redirect', 'contact')),
    unknown: unread(),
  },
  sitemap_blocked: { bad: set('guide', { status: null, error: 'robots' }), unknown: unread() },
  sitemap_noindex: { bad: set('guide', { noindex: true }), unknown: set('guide', { error: 'render' }) },
  sitemap_noncanonical: {
    bad: target('guide', 'canonical', 'contact'),
    unknown: set('guide', { error: 'render' }),
  },
  sitemap_unlinked: { bad: linkedFrom('guide'), unknown: both(linkedFrom(), partial) },
  sitemap_missing: {
    bad: xml({ urls: ['https://audit.test/'] }),
    unknown: both(xml({ urls: ['https://audit.test/'] }), robots({ sitemaps: 2 })),
  },
  sitemap_unreadable: { bad: xml({ errors: ['XML invalide.'] }), on: '' },
  sitemap_skipped: { bad: xml({ skipped: 3 }), on: '' },
  title_missing: { bad: set('guide', { title: ' ' }) },
  title_long: { bad: set('guide', { title: 'a'.repeat(71) }) },
  title_short: { bad: set('guide', { title: 'Le guide 2' }) },
  title_multiple: { bad: markup({ titleCount: 2 }), unknown: noMarkup },
  duplicate_title: { bad: twin('title'), unknown: partial },
  description_missing: { bad: set('guide', { description: '' }) },
  description_long: { bad: set('guide', { description: 'a'.repeat(161) }) },
  description_short: { bad: set('guide', { description: 'a'.repeat(69) }) },
  description_multiple: { bad: markup({ descriptionCount: 2 }), unknown: noMarkup },
  duplicate_description: { bad: twin('description'), unknown: partial },
  head_misplaced: { bad: markup({ misplaced: 1 }), unknown: noMarkup },
  doctype_missing: {
    bad: markup({ doctype: false }),
    unknown: both(markup({ doctype: false }), ({ data }) => Object.assign(data, { javascript: true })),
  },
  charset_missing: {
    bad: both(markup({ charset: false }), http({ charset: false })),
    unknown: both(markup({ charset: false }), drop('http')),
  },
  duplicate_content: { bad: twin('contentHash'), unknown: drop('contentHash') },
  near_duplicate: {
    bad: ({ at }) => Object.assign(at('guide'), { similarity: 'cccccccccccccc00' }),
    unknown: drop('similarity'),
  },
  content_thin: { bad: set('guide', { wordCount: 199 }), unknown: drop('wordCount') },
  js_dependent: {
    bad: both(markup({ emptyApp: true }), set('guide', { wordCount: 49 })),
    unknown: noMarkup,
  },
  placeholder_text: { bad: markup({ placeholder: true }), unknown: noMarkup },
  h1_missing: {
    bad: set('guide', { h1: ['  '] }),
    unknown: both(set('guide', { h1: Array(50).fill('') }), ({ data }) =>
      Object.assign(data, { reasons: ['headings'] }),
    ),
  },
  h1_multiple: { bad: set('guide', { h1: ['A', 'B'] }) },
  duplicate_h1: { bad: twin('h1'), unknown: partial },
  heading_skipped: { bad: markup({ headingSkips: 1 }), unknown: noMarkup },
  image_alt_missing: { bad: markup({ images: 1, missingAlt: 1 }), unknown: noMarkup },
  image_dimensions_missing: { bad: markup({ images: 1, missingDimensions: 1 }), unknown: noMarkup },
  image_broken: { bad: file('image', { status: 404 }), unknown: file('image', silent) },
  image_heavy: { bad: file('image', { bytes: 512_001 }), unknown: file('image', { bytes: null }) },
  asset_broken: { bad: file('script', { html: true }), unknown: drop('resources') },
  asset_heavy: { bad: file('style', { bytes: 600_000 }), unknown: file('style', silent) },
  asset_uncompressed: {
    bad: file('script', { compressed: false }),
    unknown: file('script', { compressed: false, bytes: null }),
  },
  asset_uncached: { bad: file('style', { cached: false }), unknown: file('style', silent) },
  resource_redirected: {
    bad: file('image', { status: 301, redirect: 'https://cdn.test/a.png' }),
    unknown: file('image', silent),
  },
  resource_blocked: {
    bad: file('script', { blocked: ['Googlebot', 'Bingbot'] }),
    unknown: ({ at }) => (at('guide').resources!.unchecked = 1),
  },
  mixed_content: { bad: markup({ insecureResources: 1 }), unknown: noMarkup },
  http_page: { bad: () => {}, seed: 'http://audit.test/' },
  form_insecure: { bad: markup({ insecureForms: 1 }), unknown: noMarkup },
  redirect_downgrade: {
    bad: target('ancienne', 'redirect', 'http://audit.test/guide'),
    on: 'ancienne',
  },
  hsts_missing: { bad: http({ hsts: false }, ''), unknown: drop('http', ''), on: '' },
  csp_missing: { bad: http({ csp: false }, ''), unknown: drop('http', ''), on: '' },
  nosniff_missing: { bad: http({ nosniff: false }, ''), unknown: drop('http', ''), on: '' },
  frame_missing: { bad: http({ frame: false }, ''), unknown: drop('http', ''), on: '' },
  slow_response: { bad: http({ ms: 1801 }), unknown: http({ ms: undefined }) },
  html_large: { bad: http({ bytes: 1024 * 1024 }), unknown: drop('http') },
  html_uncompressed: { bad: http({ gzip: false }), unknown: drop('http') },
  viewport_missing: { bad: markup({ viewport: false }), unknown: noMarkup },
  viewport_width_missing: { bad: markup({ viewportWidth: false }), unknown: noMarkup },
  zoom_blocked: { bad: markup({ zoomBlocked: true }), unknown: noMarkup },
  og_title_missing: { bad: markup({ ogTitle: false }), unknown: noMarkup },
  og_image_missing: { bad: markup({ ogImage: false }), unknown: noMarkup },
  og_incomplete: { bad: markup({ ogType: false }), unknown: noMarkup },
  og_url_mismatch: { bad: markup({ ogUrl: 'other' }), unknown: noMarkup },
  twitter_card_missing: { bad: markup({ twitterCard: false }), unknown: noMarkup },
  html_lang_missing: { bad: markup({ lang: '' }), unknown: noMarkup },
  html_lang_invalid: { bad: markup({ lang: 'fr_FR' }), unknown: noMarkup },
  hreflang_invalid: {
    bad: markup({ hreflangInvalid: 1 }),
    unknown: markup({ hreflangTruncated: true }),
  },
  hreflang_self_missing: {
    bad: variants(['en', 'guide-en'], ['x-default', 'guide-en']),
    unknown: both(variants(['en', 'guide-en']), markup({ hreflangTruncated: true })),
  },
  hreflang_conflict: {
    bad: variants(['fr', 'guide'], ['en', 'guide-en'], ['en', 'contact']),
    unknown: markup({ hreflangTruncated: true }),
  },
  hreflang_shared: {
    bad: variants(['fr', 'guide'], ['en', 'guide'], ['x-default', 'guide']),
    unknown: markup({ hreflangTruncated: true }),
  },
  hreflang_lang_mismatch: { bad: markup({ lang: 'de' }), unknown: noMarkup },
  hreflang_x_default_missing: {
    bad: variants(['fr', 'guide'], ['en', 'guide-en']),
    unknown: both(variants(['fr', 'guide']), markup({ hreflangTruncated: true })),
  },
  hreflang_target_error: { bad: set('guide-en', { status: 404 }), unknown: unread('guide-en') },
  hreflang_target_redirect: {
    bad: both(set('guide-en', { status: 302 }), target('guide-en', 'redirect', '')),
    unknown: unread('guide-en'),
  },
  hreflang_target_noindex: {
    bad: set('guide-en', { noindex: true }),
    unknown: set('guide-en', { error: 'render' }),
  },
  hreflang_noncanonical: {
    bad: target('guide-en', 'canonical', 'contact'),
    unknown: set('guide-en', { error: 'render' }),
  },
  hreflang_return_missing: {
    bad: markup({ hreflang: [] }, 'guide-en'),
    unknown: drop('technical', 'guide-en'),
  },
  jsonld_invalid: { bad: document({ invalidJson: 1 }), unknown: document({ limited: true }) },
  jsonld_incomplete: {
    bad: document({ missing: ['Offer.price|priceSpecification'] }),
    unknown: document({ missing: undefined }),
  },
  search_bot_blocked: {
    bad: ({ at }) => (at('guide').geo!.bots['OAI-SearchBot'] = { allowed: false, line: 2 }),
    unknown: ({ at }) => (at('guide').geo!.bots.PerplexityBot = null),
  },
  user_bot_blocked: {
    bad: ({ at }) => (at('guide').geo!.bots['Claude-User'] = { allowed: false, line: 2 }),
    // Un audit d’avant la 0.5.0-beta.9 ne connaît pas ces agents.
    unknown: ({ at }) => delete at('guide').geo!.bots['ChatGPT-User'],
  },
}

test('un site sans défaut ne déclenche aucun contrôle et chacun a pu conclure', () => {
  const { data } = healthy()
  assert.ok(isCrawl(data))
  const { stats, findings } = technicalAudit(data)
  assert.deepEqual(findings, [])
  assert.deepEqual(
    stats.filter((s) => !s.checked || s.unknown),
    [],
  )
})

test('chaque règle distingue le défaut, sa correction et la donnée manquante', () => {
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(auditRules).sort())
  for (const [code, { bad, unknown, on = 'guide', seed }] of Object.entries(cases)) {
    const site = healthy(seed)
    bad(site)
    const url = site.url(on)
    const { state, findings } = technicalAudit(site.data)
    assert.equal(state(code, url), 'affected', code)
    const own = findings.filter((f) => f.code === code && f.url === url)
    assert.ok(own.length, code)
    for (const { evidence } of own) {
      assert.ok(evidence.length > 5, code)
      assert.doesNotMatch(evidence, /undefined|NaN|null|\[object/, code)
    }
    if (!unknown) continue
    const blind = healthy(seed)
    unknown(blind)
    assert.equal(technicalAudit(blind.data).state(code, blind.url(on)), 'unknown', code)
  }
})

test('une cible est un défaut à part, la seule de sa page, ou un simple exemple', () => {
  const citing = Object.entries(cases).flatMap(([code, { bad, seed }]) => {
    const site = healthy(seed)
    bad(site)
    const { findings } = technicalAudit(site.data)
    return findings.some((f) => f.code === code && f.target) ? [code] : []
  })
  assert.deepEqual(citing.filter((code) => !perTarget.has(code) && !oneTarget.has(code)).sort(), [
    'asset_uncached',
    'asset_uncompressed',
    'duplicate_content',
    'duplicate_description',
    'duplicate_h1',
    'duplicate_title',
    'hreflang_shared',
    'near_duplicate',
    'nofollow_link',
    'nofollow_only_incoming',
    'resource_blocked',
    'single_incoming_link',
  ])
  for (const code of [...perTarget, ...oneTarget]) assert.ok(citing.includes(code), code)

  // Une page avec deux cibles en défaut de chaque sorte.
  const { data, at, url } = healthy()
  const [guide, home] = [at('guide'), at('')]
  const [languages, files, partners] = [
    ['es', 'it', 'nl', 'pt', 'pl', 'sv'],
    home.resources!.checked,
    home.outbound!.checked,
  ]
  const image = files.find(({ kind }) => kind === 'image')!
  const script = files.find(({ kind }) => kind === 'script')!
  for (const n of [1, 2]) {
    const pages: [string, Partial<Page>][] = [
      ['perdue-' + n, { status: 404 }],
      ['deplacee-' + n, { status: 301, redirect: home.url }],
      ['cachee-' + n, { noindex: true, canonical: at('contact').url }],
    ]
    for (const [path, values] of pages) {
      data.pages.push({ ...structuredClone(at('contact')), url: url(path), ...values })
      guide.links.push(url(path))
      guide.technical!.hreflang.push({ lang: languages.shift()!, url: url(path) })
    }
    const wrong: [PageResource, Partial<PageResource>][] = [
      [image, { status: 404 }],
      [image, { bytes: 600_000 }],
      [image, { status: 301, redirect: 'https://cdn.test/a.png', bytes: null }],
      [script, { status: 404 }],
      [script, { bytes: 600_000 }],
      [script, { compressed: false }],
      [script, { cached: false }],
      [script, { blocked: ['Googlebot'] }],
    ]
    for (const [kind, values] of wrong)
      files.push({ ...kind, ...values, url: url('fichier-' + files.length) })
    partners.push({ ...partners[0], status: 410, url: 'https://partenaire.example/' + n })
  }
  guide.resources!.used = files.map((_, i) => i)
  guide.outbound!.used = partners.map((_, i) => i)
  assert.ok(isCrawl(data))
  const counts = new Map<string, number>()
  for (const { code, url } of technicalAudit(data).findings)
    if (url === guide.url) counts.set(code, (counts.get(code) ?? 0) + 1)
  const repeated = [...counts].flatMap(([code, count]) => (count > 1 ? [code] : []))
  assert.deepEqual(repeated.sort(), [...perTarget].sort())
})

test('un fichier redirigé est jugé sur sa destination, et un réglage du serveur donne un constat par page', () => {
  const read = (...changes: Change[]) => {
    const site = healthy()
    both(...changes)(site)
    assert.ok(isCrawl(site.data))
    const { state, findings } = technicalAudit(site.data)
    const url = site.url('guide')
    return {
      state: (code: string) => state(code, url),
      evidence: (code: string) => findings.filter((f) => f.code === code && f.url === url),
    }
  }
  const moved = file('image', { status: 301, redirect: 'https://audit.test/nouvelle', bytes: null })
  const target =
    (values: Partial<PageResource>): Change =>
    ({ at }) => {
      const { checked } = at('').resources!
      checked.push({ ...checked[2], status: 200, redirect: '', url: 'https://audit.test/nouvelle' })
      Object.assign(checked[3], values)
    }
  const missing = read(moved, target({ status: 410, bytes: null }))
  assert.equal(missing.state('resource_redirected'), 'affected')
  assert.deepEqual(missing.evidence('image_broken'), [
    {
      code: 'image_broken',
      url: 'https://audit.test/guide',
      evidence: 'Image · HTTP 410 après redirection',
      target: 'https://audit.test/image',
    },
  ])
  const heavy = read(moved, target({ bytes: 2 * 1024 * 1024 }))
  assert.equal(heavy.state('image_broken'), 'clear')
  assert.equal(heavy.evidence('image_heavy')[0].evidence, 'Image · 2,0 Mio transférés')
  // Destination externe ou serveur saturé. Rien ne prouve que le fichier manque.
  for (const site of [
    read(moved),
    read(file('image', { status: 503, bytes: null })),
    read(file('image', { status: 429, bytes: null })),
  ]) {
    assert.equal(site.state('image_broken'), 'unknown')
    assert.equal(site.state('image_heavy'), 'unknown')
  }
  assert.equal(read(moved, target({ status: 302 })).state('image_broken'), 'affected')
  // Une boucle ne mène à aucun fichier, même quand chaque réponse prise seule est normale.
  for (const loop of [
    read(moved, target({ status: 302, redirect: 'https://audit.test/image' })),
    read(moved, target({ status: 302, redirect: 'https://audit.test/nouvelle' })),
    read(file('image', { status: 301, redirect: 'https://audit.test/image', bytes: null })),
  ]) {
    assert.equal(loop.evidence('image_broken')[0].evidence, 'Image · redirections en boucle')
    assert.equal(loop.state('resource_redirected'), 'affected')
  }
  const server = read(
    file('style', { cached: false, compressed: false }),
    file('script', { cached: false, compressed: false, bytes: 2047 }),
  )
  assert.deepEqual(
    server.evidence('asset_uncached').map((f) => f.evidence),
    ['CSS sans durée de cache valable · 2 fichiers sur cette page'],
  )
  assert.deepEqual(
    server.evidence('asset_uncompressed').map((f) => f.evidence),
    ['CSS · 39 Kio transférés sans compression, gzip proposé'],
  )
  // Une position hors de la liste ne désigne aucun fichier connu.
  assert.equal(read(({ at }) => at('guide').resources!.used.push(40)).state('asset_heavy'), 'unknown')
})

test('une absence ne prouve rien quand une partie du site n’a pas été explorée', () => {
  for (const values of [{ only: ['/guide'] }, { exclude: ['/blog/'] }, { list: 4 }]) {
    for (const [code, change] of [
      ['single_incoming_link', linkedFrom('contact')],
      ['nofollow_only_incoming', nofollowGuide],
      ['sitemap_unlinked', linkedFrom()],
      ['duplicate_title', both()],
      ['near_duplicate', both()],
    ] as const) {
      const site = healthy()
      both(change, scope(values))(site)
      assert.ok(isCrawl(site.data))
      const state = technicalAudit(site.data).state(code, site.url('guide'))
      assert.equal(state, 'unknown', `${code} ${JSON.stringify(values)}`)
    }
    // Un doublon trouvé reste un doublon.
    const site = healthy()
    both(twin('title'), scope(values))(site)
    assert.equal(technicalAudit(site.data).state('duplicate_title', site.url('guide')), 'affected')
  }
  // Ignorer un paramètre ne laisse aucune page de côté.
  const site = healthy()
  scope({ ignore: ['utm_*'] })(site)
  assert.equal(technicalAudit(site.data).state('duplicate_title', site.url('guide')), 'clear')
  // Les adresses d’une liste sont toutes au départ. Leur profondeur reste inconnue.
  const state = (values: Crawl['scope'], depth: number) => {
    const site = healthy()
    both(scope(values), set('guide', { depth }))(site)
    return technicalAudit(site.data).state('deep_page', site.url('guide'))
  }
  assert.equal(state({ list: 4 }, 0), 'unknown')
  assert.equal(state({ only: ['/guide'] }, 2), 'clear')
  assert.equal(state({ only: ['/guide'] }, 4), 'unknown')
})

test('les repères excluent les cas légitimes connus', () => {
  const state = (code: string, change: Change, on = 'guide') => {
    const site = healthy()
    change(site)
    return technicalAudit(site.data).state(code, site.url(on))
  }
  // Un article sur les erreurs 404 n’est pas une page introuvable.
  assert.equal(state('soft_404', set('guide', { title: '404 errors explained' })), 'clear')
  assert.equal(state('soft_404', set('guide', { title: 'Page introuvable', wordCount: 900 })), 'clear')
  assert.equal(state('soft_404', set('guide', { h1: ['Page not found'], wordCount: 9 })), 'affected')
  // Le japonais ne sépare pas ses mots par des espaces.
  assert.equal(
    state('content_thin', both(markup({ lang: 'ja' }), set('guide', { wordCount: 3 }))),
    'outside',
  )
  assert.equal(state('content_thin', set('variante', { wordCount: 3 }), 'variante'), 'outside')
  assert.equal(
    state('js_dependent', ({ data }) => Object.assign(data, { javascript: true })),
    'outside',
  )
  // Les octets encodés d’une lettre accentuée ne sont pas des majuscules écrites.
  assert.equal(state('url_uppercase', rename('%C3%A9t%C3%A9'), '%C3%A9t%C3%A9'), 'clear')
  assert.equal(state('canonical_homepage', target('', 'canonical', ''), ''), 'outside')
  assert.equal(state('html_uncompressed', http({ gzip: false, bytes: 2047 })), 'outside')
  // Deux régions d’une même langue peuvent partager une adresse.
  assert.equal(
    state('hreflang_shared', variants(['fr', 'guide'], ['fr-ca', 'guide'], ['x-default', 'guide'])),
    'clear',
  )
  // Des pages exclues de l’index ne se concurrencent pas.
  for (const code of ['duplicate_title', 'duplicate_content', 'near_duplicate'])
    assert.equal(
      state(
        code,
        both(
          twin('title'),
          twin('contentHash'),
          set('guide', { noindex: true, similarity: 'c'.repeat(16) }),
        ),
      ),
      'outside',
      code,
    )
  // Une page qui dépasse 2 Mio est lourde, même si sa réponse reste incomplète.
  assert.equal(state('html_large', set('guide', { status: null, error: 'size' })), 'affected')
  // Une ancienne capture ne permet pas de distinguer un lien suivi d’un nofollow.
  const old = healthy()
  for (const p of old.data.pages) delete p.technical
  assert.equal(technicalAudit(old.data).state('nofollow_only_incoming', old.url('guide')), 'unknown')
})
