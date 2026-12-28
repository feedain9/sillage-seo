// Contrôles qui n’ont besoin que d’une page. Un relevé absent d’une ancienne capture reste inconnu.
import type { GeoDocument } from './geo.ts'
import { validHreflang } from './technical-collect.ts'
import { hasOtherCanonical, indexable, weight, type Recorder } from './technical-record.ts'
import { thresholds, type AuditCode } from './technical-rules.ts'
import type { Crawl, Page, TechnicalPage } from './types.ts'

type Keys<T> = {
  [K in keyof TechnicalPage]: TechnicalPage[K] extends T ? K : never
}[keyof TechnicalPage]
type Signals<T> = [AuditCode, Keys<T>, string][]

// Un compteur non nul signale le défaut. Le nombre complète le libellé.
const counters: Signals<number> = [
  ['head_misplaced', 'misplaced', 'Balises SEO hors de head'],
  ['heading_skipped', 'headingSkips', 'Sauts de niveau'],
  ['anchor_empty', 'emptyAnchors', 'Liens internes sans texte'],
  ['anchor_generic', 'genericAnchors', 'Liens internes au texte générique'],
  ['local_url', 'localUrls', 'Adresses locales ou privées'],
  ['link_malformed', 'malformedLinks', 'Adresses mal formées'],
  ['fragment_missing', 'missingFragments', 'Ancres sans cible dans la page'],
]
const secureCounters: Signals<number> = [
  ['mixed_content', 'insecureResources', 'Ressources HTTP'],
  ['link_insecure', 'insecureLinks', 'Liens HTTP vers ce même domaine'],
  ['form_insecure', 'insecureForms', 'Formulaires envoyés en HTTP'],
]
const repeated: Signals<number> = [
  ['title_multiple', 'titleCount', 'Balises title'],
  ['description_multiple', 'descriptionCount', 'Méta-descriptions'],
  ['canonical_multiple', 'canonicalCount', 'Balises canoniques'],
]
const required: Signals<boolean> = [
  ['viewport_missing', 'viewport', 'Aucun viewport renseigné'],
  ['og_title_missing', 'ogTitle', 'Aucun og:title renseigné'],
  ['og_image_missing', 'ogImage', 'Aucun og:image renseigné'],
  ['twitter_card_missing', 'twitterCard', 'Aucune balise twitter:card renseignée'],
]
const unwanted: Signals<boolean> = [
  ['placeholder_text', 'placeholder', 'Texte « lorem ipsum » relevé dans la page'],
  ['meta_refresh', 'refresh', 'Balise meta refresh avec une adresse'],
]
const markupCodes = [
  ...[counters, repeated, required, unwanted].flatMap((rows) => rows.map(([code]) => code)),
  'image_alt_missing',
  'image_dimensions_missing',
  'html_lang_missing',
  'html_lang_invalid',
  'viewport_width_missing',
  'zoom_blocked',
  'og_incomplete',
  'og_url_mismatch',
  'doctype_missing',
] as const satisfies readonly AuditCode[]

export function checkMarkup(page: Page, javascript: boolean, { check, unknown }: Recorder) {
  const { url, technical: t } = page
  const secure = url.startsWith('https:') ? secureCounters : []
  if (!t) {
    unknown(url, [...markupCodes, ...secure.map(([code]) => code)])
    return
  }
  for (const [code, key, label] of [...counters, ...secure])
    check(code, url, t[key] > 0, label + ' · ' + t[key])
  for (const [code, key, label] of repeated) check(code, url, t[key] > 1, label + ' · ' + t[key])
  for (const [code, key, evidence] of required) check(code, url, !t[key], evidence)
  for (const [code, key, evidence] of unwanted) check(code, url, t[key], evidence)
  check(
    'image_alt_missing',
    url,
    t.missingAlt > 0,
    `Images sans attribut alt · ${t.missingAlt} sur ${t.images}`,
  )
  check(
    'image_dimensions_missing',
    url,
    t.missingDimensions > 0,
    `Images sans deux dimensions valides · ${t.missingDimensions} sur ${t.images}`,
  )
  // Le moteur de rendu renvoie l’élément html, sans la déclaration qui le précède.
  check(
    'doctype_missing',
    url,
    t.doctype ? false : javascript ? undefined : true,
    'Aucune déclaration doctype avant la balise html',
  )
  const lang = t.lang.toLowerCase()
  check('html_lang_missing', url, !lang, 'Attribut lang absent ou inexploitable')
  if (lang)
    check(
      'html_lang_invalid',
      url,
      lang === 'x-default' || !validHreflang(lang),
      'Attribut lang hors du format langue, écriture, région',
    )
  if (t.viewport) {
    check('viewport_width_missing', url, !t.viewportWidth, 'Viewport sans largeur')
    check('zoom_blocked', url, t.zoomBlocked, 'user-scalable désactivé ou maximum-scale inférieur à 2')
  }
  if (t.ogTitle || t.ogImage) {
    const missing = [...(t.ogType ? [] : ['og:type']), ...(t.ogUrl ? [] : ['og:url'])]
    check('og_incomplete', url, missing.length > 0, 'Balises absentes · ' + missing.join(', '))
  }
  if (t.ogUrl)
    check('og_url_mismatch', url, t.ogUrl === 'other', 'og:url diffère de l’adresse de référence')
}

// Une page introuvable dit peu de chose. Un long article peut citer 404 dans son titre.
const notFound =
  /^(?:erreur |error |http )?404(?:\s*[-–—|:·.]|$)|\b(?:page|contenu|content) (?:introuvable|non trouvée?|inexistante?|not found)|^(?:not found|introuvable)\b|\bpage (?:doesn[’']t|does not) exist|n[’']existe (?:pas|plus)$/i
// Ces écritures ne séparent pas les mots par des espaces. Leur décompte n’a pas de sens ici.
const unspaced = /^(?:zh|ja|th|lo|km|my)(?:-|$)/i

/** Le HTML reçu est presque vide. Les scripts de la page la remplissent ensuite. */
export const unrendered = ({ technical, wordCount }: Page) =>
  !!technical?.emptyApp && (wordCount ?? 0) < thresholds.appWords

export function checkText(page: Page, data: Crawl, { check }: Recorder) {
  const { url, technical: t, wordCount: words } = page
  for (const [field, name, label] of [
    ['title', 'title', 'Titre'],
    ['description', 'description', 'Méta-description'],
  ] as const) {
    const { length } = page[field].trim()
    const [short, long] = thresholds[name]
    const evidence = `${label} · ${length} caractères`
    check(
      `${name}_missing`,
      url,
      !length,
      name === 'title' ? 'Aucun titre renseigné' : 'Aucune méta-description renseignée',
    )
    if (!length) continue
    check(`${name}_long`, url, length > long, evidence)
    check(`${name}_short`, url, name === 'title' ? length <= short : length < short, evidence)
  }
  const headings = page.h1.filter((h) => h.trim())
  const cut = page.h1.length === 50 && data.reasons?.includes('headings')
  check('h1_missing', url, headings.length ? false : cut ? undefined : true, 'Aucun H1 avec du texte')
  check('h1_multiple', url, page.h1.length > 1, 'H1 relevés · ' + page.h1.length)
  check(
    'soft_404',
    url,
    [page.title, headings[0] ?? ''].some((s) => notFound.test(s.trim())) &&
      (words ?? 0) < thresholds.notFoundWords,
    'Titre ou H1 d’une page introuvable, avec un statut HTTP 200',
  )
  if (indexable(page) && !unspaced.test(t?.lang ?? ''))
    check(
      'content_thin',
      url,
      words === undefined ? undefined : words < thresholds.words,
      'Mots relevés · ' + words,
    )
  if (!data.javascript)
    check(
      'js_dependent',
      url,
      t && unrendered(page),
      `Conteneur d’application vide et ${words ?? 0} mots dans le HTML reçu`,
    )
}

const trackers =
  /^(?:utm_(?:source|medium|campaign|term|content|id)|gclid|gclsrc|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|_gl)$/i

export function checkAddress({ url }: Page, { check }: Recorder) {
  const { pathname, searchParams } = new URL(url)
  const written = pathname.replace(/%[0-9a-f]{2}/gi, '')
  const names = [...searchParams.keys()]
  const tracker = names.find((name) => trackers.test(name))
  const segments = new Map<string, number>()
  for (const segment of pathname.split('/'))
    if (segment) segments.set(segment, (segments.get(segment) ?? 0) + 1)
  const repeats = Math.max(0, ...segments.values())
  check('url_long', url, url.length > thresholds.url, `Adresse · ${url.length} caractères`)
  check('url_uppercase', url, /[A-Z]/.test(written), 'Majuscules dans le chemin')
  check('url_underscore', url, written.includes('_'), 'Tirets bas dans le chemin')
  check('url_double_slash', url, pathname.includes('//'), 'Barres obliques consécutives dans le chemin')
  check('url_space', url, /%20|\+/.test(pathname), 'Espaces encodés dans le chemin')
  check('url_params', url, names.length > thresholds.parameters, 'Paramètres · ' + names.length)
  check('url_tracking', url, !!tracker, 'Paramètre de suivi · ' + tracker?.toLowerCase())
  check('url_repeated', url, repeats >= thresholds.repeated, `Même segment répété ${repeats} fois`)
}

export function checkResponse({ url, http: h, technical: t }: Page, { check }: Recorder) {
  check('http_page', url, url.startsWith('http:'), 'Page servie en HTTP')
  check(
    'slow_response',
    url,
    h?.ms === undefined ? undefined : h.ms > thresholds.responseMs,
    `En-têtes reçus en ${h?.ms} ms, sur une seule mesure`,
  )
  check(
    'html_large',
    url,
    h && h.bytes >= thresholds.largeBytes,
    'HTML décompressé · ' + weight(h?.bytes ?? 0),
  )
  if (!h || h.bytes >= thresholds.compressibleBytes)
    check(
      'html_uncompressed',
      url,
      h && !h.gzip,
      `Gzip proposé, ${weight(h?.bytes ?? 0)} reçus sans compression`,
    )
  check(
    'charset_missing',
    url,
    t?.charset || h?.charset ? false : t && h ? true : undefined,
    'Aucun jeu de caractères dans Content-Type ni dans une balise meta',
  )
  check(
    'page_nofollow',
    url,
    t?.nofollow || h?.nofollow ? true : t && h ? false : undefined,
    'Directive nofollow pour tous les liens de la page',
  )
}

/** Protections communes au site. Une seule page suffit, l’en-tête vient souvent du serveur. */
export function checkProtection({ url, http: h }: Page, { check }: Recorder) {
  if (url.startsWith('https:'))
    check('hsts_missing', url, h && !h.hsts, 'En-tête Strict-Transport-Security absent ou sans durée')
  check('csp_missing', url, h && !h.csp, 'En-tête Content-Security-Policy absent')
  check('nosniff_missing', url, h && !h.nosniff, 'En-tête X-Content-Type-Options sans nosniff')
  check('frame_missing', url, h && !h.frame, 'Ni X-Frame-Options ni frame-ancestors dans les en-têtes')
}

export function checkCanonical(page: Page, { check }: Recorder) {
  const { url, canonical } = page
  check('canonical_missing', url, !canonical, 'Aucune URL canonique HTML exploitable')
  if (!canonical) return
  const from = new URL(url)
  const to = new URL(canonical)
  check(
    'canonical_external',
    url,
    to.hostname !== from.hostname,
    'La canonique désigne un autre domaine',
    canonical,
  )
  if (from.protocol === 'https:')
    check('canonical_insecure', url, to.protocol === 'http:', 'Page HTTPS, canonique HTTP', canonical)
  if (!/^\/(?:index\.\w+)?$/.test(from.pathname))
    check(
      'canonical_homepage',
      url,
      canonical === from.origin + '/',
      'La canonique désigne la page d’accueil',
      canonical,
    )
  check(
    'noindex_canonical',
    url,
    page.noindex && hasOtherCanonical(page),
    'Noindex et canonique vers une autre URL',
    canonical,
  )
}

export function checkStructured(url: string, doc: GeoDocument | null, { check }: Recorder) {
  check(
    'jsonld_invalid',
    url,
    doc?.invalidJson ? true : !doc || doc.limited ? undefined : false,
    'Blocs avec erreur de syntaxe JSON · ' + doc?.invalidJson,
  )
  if (doc && !doc.jsonLd) return
  const missing = doc?.missing
  const names = missing?.slice(0, 6).map((name) => name.replaceAll('|', ' ou ')) ?? []
  const more = (missing?.length ?? 0) - names.length
  check(
    'jsonld_incomplete',
    url,
    missing?.length ? true : !missing || doc?.limited ? undefined : false,
    'Propriétés absentes · ' + names.join(', ') + (more > 0 ? ` et ${more} de plus` : ''),
  )
}
