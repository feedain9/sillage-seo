import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/demo.ts'
import { technicalAudit, auditRules } from '../src/technical-audit.ts'
import type { Crawl, Page } from '../src/types.ts'
import { healthyMarkup as markup } from './technical-markup.ts'

const seed = 'https://audit.test/'
const url = (path: string) => seed + path
const variant = (lang: string, path: string) => ({ lang, url: url(path) })
function page(path: string, values: Partial<Page> = {}): Page {
  return {
    url: url(path),
    depth: 0,
    status: 200,
    contentType: 'text/html',
    title: 'Titre ' + path,
    description: 'Résumé ' + path,
    canonical: url(path),
    h1: ['Titre'],
    noindex: false,
    links: [],
    error: '',
    redirect: '',
    wordCount: 1,
    contentHash: 'hash-' + path,
    technical: markup(),
    ...values,
  }
}
function crawl(pages: Page[], values: Partial<Crawl> = {}): Crawl {
  return { seed, pages, truncated: false, ...values }
}
function xml(...paths: string[]) {
  return { url: url('sitemap.xml'), urls: paths.map(url), files: 1, errors: [], skipped: 0 }
}

test('la démo conserve les dénominateurs et une preuve unique par règle, source et cible', async () => {
  const data = await demo()
  const original = structuredClone(data)
  const { stats, findings, state } = technicalAudit(data)
  assert.deepEqual(data, original)
  assert.deepEqual(
    stats.map((s) => s.code),
    Object.keys(auditRules),
  )
  assert.equal(
    new Set(findings.map((f) => JSON.stringify([f.code, f.url, f.target]))).size,
    findings.length,
  )
  const affected = new Map(stats.map((s) => [s.code, s.affected]))
  for (const [code, n] of Object.entries({
    http_4xx: 2,
    broken_link: 4,
    redirect_chain: 1,
    redirect_loop: 2,
    title_missing: 1,
    duplicate_content: 2,
    search_bot_blocked: 3,
    user_bot_blocked: 1,
    jsonld_invalid: 1,
    image_alt_missing: 1,
    image_broken: 1,
    image_heavy: 1,
    asset_broken: 0,
    asset_uncompressed: 17,
    resource_redirected: 1,
    hreflang_return_missing: 1,
  }))
    assert.equal(affected.get(code), n, code)
  for (const { code, checked, affected, unknown } of stats) {
    const rule = auditRules[code]
    assert.match(code, /^[a-z][a-z0-9_]+$/)
    assert.ok(rule.scope && rule.fix && rule.title && rule.category)
    const observations = data.pages.map((p) => state(code, p.url))
    assert.equal(checked, observations.filter((v) => v === 'clear' || v === 'affected').length, code)
    assert.equal(unknown, observations.filter((v) => v === 'unknown').length, code)
    assert.equal(
      affected,
      new Set(findings.filter((f) => f.code === code).map((f) => f.url)).size,
      code,
    )
  }
  assert.equal(state('constructor', data.seed), 'outside')
  assert.equal(state('http_4xx', url('inconnue')), 'outside')
})

test('liens internes uniques, cibles hors capture et listes incomplètes', () => {
  const data = crawl([
    page('', { links: ['404', '404', '500', 'exclue'].map(url), linksTruncated: true }),
    page('404', { status: 404 }),
    page('500', { status: 503 }),
    page('exclue', { status: null, error: 'robots' }),
    page('seule', { links: [url('exclue')] }),
    page('autre', { links: [url('inconnue')] }),
    page('echec', { status: null, error: 'NON_FIABLE' }),
    page('vide'),
  ])
  const { stats, state, findings } = technicalAudit(data)
  assert.deepEqual(
    stats.find((s) => s.code === 'broken_link'),
    { code: 'broken_link', checked: 2, affected: 1, ignored: 0, unknown: 2 },
  )
  assert.deepEqual(
    findings.filter((f) => f.code === 'broken_link').map((f) => f.target),
    [url('404'), url('500')],
  )
  assert.equal(state('redirected_link', seed), 'unknown')
  assert.equal(state('crawl_failed', url('echec')), 'affected')
  assert.equal(state('crawl_failed', url('exclue')), 'outside')
  assert.equal(state('robots_blocked', url('exclue')), 'affected')
  assert.equal(state('http_4xx', url('exclue')), 'unknown')
  assert.equal(state('http_5xx', url('500')), 'affected')
  assert.equal(state('title_missing', url('404')), 'outside')
  assert.equal(state('broken_link', url('vide')), 'clear')
  assert.equal(
    technicalAudit({ ...data, truncated: true }).state('broken_link', url('vide')),
    'unknown',
  )
  assert.ok(findings.every((f) => !f.evidence.includes('NON_FIABLE')))
})

test('redirections convergentes, boucles, cible inconnue, erreur et retour vers HTTP', () => {
  const redirect = (from: string, to: string) => page(from, { status: 301, redirect: url(to) })
  const { state, findings } = technicalAudit(
    crawl([
      redirect('', 'b'),
      redirect('a', 'b'),
      redirect('b', 'c'),
      page('c', { status: 410 }),
      redirect('d', 'e'),
      redirect('e', 'd'),
      redirect('vers-boucle', 'vers-boucle-2'),
      redirect('vers-boucle-2', 'd'),
      redirect('f', 'g'),
      redirect('g', 'absente'),
      page('sans', { status: 307 }),
      page('http', { status: 302, redirect: 'http://audit.test/' }),
      page('cache', { status: 304 }),
    ]),
  )
  assert.equal(state('redirect_chain', seed), 'affected')
  assert.equal(state('redirect_chain', url('a')), 'affected')
  assert.equal(state('redirect_chain', url('b')), 'outside')
  assert.equal(state('redirect_target_error', url('b')), 'affected')
  assert.equal(state('redirect_loop', url('d')), 'affected')
  assert.equal(state('redirect_loop', url('f')), 'unknown')
  // Une redirection qui rejoint une boucle n’aboutit jamais. Elle n’est pas saine pour autant.
  for (const path of ['vers-boucle', 'vers-boucle-2']) {
    assert.equal(state('redirect_loop', url(path)), 'affected')
    assert.equal(state('redirect_chain', url(path)), 'outside')
  }
  assert.match(
    findings.find((f) => f.code === 'redirect_loop' && f.url === url('vers-boucle'))!.evidence,
    /Mène à une boucle/,
  )
  assert.equal(state('redirect_missing_target', url('sans')), 'affected')
  assert.equal(state('redirect_missing_target', url('cache')), 'outside')
  assert.equal(state('redirect_downgrade', url('http')), 'affected')
  assert.equal(findings.find((f) => f.code === 'redirect_chain' && f.url === seed)?.target, url('c'))
})

test('canoniques et sitemap distinguent les contradictions des URL non vérifiées', () => {
  const data = crawl(
    [
      page('', { canonical: url('404') }),
      page('autre', { canonical: url('redir') }),
      page('version', { canonical: url('masquee') }),
      page('masquee', { noindex: true, canonical: url('autre') }),
      page('404', { status: 404 }),
      page('redir', { status: 302, redirect: url('autre') }),
      page('bloquee', { status: null, error: 'robots' }),
      page('externe', { canonical: 'https://autre.test/' }),
      page('incomplete', { canonical: url('erreur') }),
      page('erreur', { status: 200, error: 'render' }),
      page('invisible', { links: [url('invisible')] }),
      page('hors'),
    ],
    { sitemap: xml('', '404', 'redir', 'bloquee', 'masquee', 'invisible', 'inconnue') },
  )
  const { state } = technicalAudit(data)
  assert.equal(state('canonical_target_error', seed), 'affected')
  assert.equal(state('canonical_target_redirect', url('autre')), 'affected')
  assert.equal(state('canonical_target_noindex', url('version')), 'affected')
  assert.equal(state('canonical_chain', url('version')), 'affected')
  assert.equal(state('canonical_target_error', url('externe')), 'unknown')
  assert.equal(state('canonical_target_noindex', url('incomplete')), 'unknown')
  assert.equal(state('sitemap_http_error', url('404')), 'affected')
  assert.equal(state('sitemap_http_error', url('inconnue')), 'unknown')
  assert.equal(state('sitemap_redirect', url('redir')), 'affected')
  assert.equal(state('sitemap_blocked', url('bloquee')), 'affected')
  assert.equal(state('sitemap_noindex', url('masquee')), 'affected')
  assert.equal(state('sitemap_noncanonical', url('masquee')), 'affected')
  assert.equal(state('sitemap_unlinked', url('invisible')), 'unknown')
  assert.equal(state('sitemap_missing', url('hors')), 'affected')
  const complete = crawl([page(''), page('seule', { links: [url('seule')] })], {
    sitemap: xml('seule'),
  })
  assert.equal(technicalAudit(complete).state('sitemap_unlinked', url('seule')), 'affected')
  complete.sitemap!.skipped++
  assert.equal(technicalAudit(complete).state('sitemap_missing', seed), 'unknown')
  assert.equal(technicalAudit(crawl([page('')])).state('sitemap_missing', seed), 'unknown')
})

test('les anciennes captures restent inconnues et les images décoratives ne sont pas pénalisées', () => {
  const old = page('ancienne', { technical: undefined, contentHash: undefined })
  const { state } = technicalAudit(
    crawl([
      page('', { technical: markup({ images: 1, emptyAlt: 1 }) }),
      old,
      page('a', {
        depth: 4,
        h1: ['', ' '],
        title: ' ',
        description: '',
        canonical: '',
        technical: markup({
          images: 2,
          missingAlt: 1,
          emptyAlt: 1,
          missingDimensions: 2,
          insecureResources: 2,
          viewport: false,
          lang: '',
          ogTitle: false,
          ogImage: false,
          titleCount: 2,
          descriptionCount: 2,
          canonicalCount: 2,
        }),
      }),
    ]),
  )
  assert.equal(state('image_alt_missing', seed), 'clear')
  for (const code of [
    'duplicate_content',
    'image_alt_missing',
    'mixed_content',
    'html_lang_missing',
    'og_image_missing',
    'viewport_missing',
    'hreflang_self_missing',
    'hreflang_return_missing',
    'jsonld_invalid',
    'search_bot_blocked',
    'user_bot_blocked',
  ])
    assert.equal(state(code, old.url), 'unknown', code)
  for (const code of [
    'image_alt_missing',
    'image_dimensions_missing',
    'mixed_content',
    'viewport_missing',
    'html_lang_missing',
    'og_title_missing',
    'og_image_missing',
    'title_multiple',
    'description_multiple',
    'canonical_multiple',
    'deep_page',
    'h1_missing',
    'h1_multiple',
    'title_missing',
    'description_missing',
    'canonical_missing',
  ])
    assert.equal(state(code, url('a')), 'affected', code)
})

test('les groupes de doublons fournissent un autre exemple sans révéler leur contenu', () => {
  const fields = { title: 'NON_FIABLE', description: 'NON_FIABLE', contentHash: 'NON_FIABLE' }
  const data = crawl([page('', fields), page('autre', fields), page('encore', fields)])
  const { findings } = technicalAudit(data)
  const partial = technicalAudit({ ...data, truncated: true, pages: data.pages.slice(0, 1) })
  for (const code of ['duplicate_content', 'duplicate_title', 'duplicate_description']) {
    const rows = findings.filter((f) => f.code === code)
    assert.equal(rows.length, 3)
    assert.ok(rows.every((f) => f.target && f.target !== f.url && !f.evidence.includes('NON_FIABLE')))
    assert.equal(partial.state(code, seed), 'unknown')
  }
  const clipped = technicalAudit(
    crawl(['', 'autre'].map((path) => page(path, { title: 'a'.repeat(2048) }))),
  )
  assert.equal(clipped.state('duplicate_title', seed), 'unknown')
})

test('hreflang vérifie les URL observées, les conflits et le retour, sans multiplier les preuves', () => {
  const alternates = [
    variant('en', 'en'),
    variant('en', 'autre'),
    variant('en-gb', 'en'),
    variant('es', '404'),
    variant('it', 'redir'),
  ]
  const data = crawl([
    page('', { technical: markup({ hreflang: alternates, hreflangInvalid: 1 }) }),
    page('en', { canonical: url('autre'), noindex: true }),
    page('autre', {
      technical: markup({ hreflang: [variant('fr', ''), variant('x-default', 'autre')] }),
    }),
    page('404', { status: 404 }),
    page('redir', { status: 307, redirect: seed }),
    page('limite', { technical: markup({ hreflang: [variant('it', 'en')], hreflangTruncated: true }) }),
    page('externe', { technical: markup({ hreflang: [{ lang: 'de', url: 'https://autre.test/' }] }) }),
  ])
  const { state, findings } = technicalAudit(data)
  for (const code of [
    'hreflang_invalid',
    'hreflang_conflict',
    'hreflang_self_missing',
    'hreflang_return_missing',
    'hreflang_noncanonical',
    'hreflang_target_error',
    'hreflang_target_redirect',
    'hreflang_target_noindex',
  ])
    assert.equal(state(code, seed), 'affected', code)
  assert.deepEqual(
    findings.filter((f) => f.code === 'hreflang_return_missing' && f.url === seed).map((f) => f.target),
    [url('en')],
  )
  assert.equal(state('hreflang_self_missing', url('autre')), 'clear')
  assert.equal(state('hreflang_self_missing', url('limite')), 'unknown')
  assert.equal(state('hreflang_return_missing', url('externe')), 'unknown')
  data.pages[1].technical!.hreflangTruncated = true
  assert.equal(technicalAudit(data).state('hreflang_return_missing', seed), 'unknown')
  data.pages[1].technical!.hreflang = [variant('fr', '')]
  assert.equal(technicalAudit(data).state('hreflang_return_missing', seed), 'clear')
})

test('JSON-LD partiel et agents de recherche distinguent refus et absence de mesure', async () => {
  const data = await demo()
  const page = data.pages.find((p) => p.url === data.seed)!
  const geo = page.geo!
  geo.document!.limited = true
  geo.bots['OAI-SearchBot'] = null
  const { state } = technicalAudit(data)
  assert.equal(state('jsonld_invalid', page.url), 'unknown')
  assert.equal(state('search_bot_blocked', page.url), 'unknown')
  geo.document!.invalidJson = 1
  geo.bots['Claude-SearchBot'] = { allowed: false, line: 2 }
  const known = technicalAudit(data)
  assert.equal(known.state('jsonld_invalid', page.url), 'affected')
  assert.equal(known.state('search_bot_blocked', page.url), 'affected')
  const legacy = technicalAudit({ ...data, rulesVersion: '0.3.2' })
  assert.equal(legacy.state('search_bot_blocked', page.url), 'unknown')
  assert.equal(legacy.state('jsonld_invalid', page.url), 'unknown')
})
