import tables from './audit-tables.json' with { type: 'json' }
import type { PageHttp, PageResource, TechnicalPage } from './types.ts'
import { resolveUrl, unowned, written, type Home } from './urls.ts'

// Ces listes servent à valider un import et à choisir ce qu’un agent peut lire.
// Un champ ajouté au type sans y figurer ne passe pas la compilation.
export type FieldKind = 'count' | 'flag' | 'other'
export const technicalFields: Record<keyof TechnicalPage, FieldKind> = {
  doctype: 'flag',
  charset: 'flag',
  titleCount: 'count',
  descriptionCount: 'count',
  canonicalCount: 'count',
  misplaced: 'count',
  refresh: 'flag',
  nofollow: 'flag',
  lang: 'other',
  viewport: 'flag',
  viewportWidth: 'flag',
  zoomBlocked: 'flag',
  ogTitle: 'flag',
  ogImage: 'flag',
  ogType: 'flag',
  ogUrl: 'other',
  twitterCard: 'flag',
  headingSkips: 'count',
  placeholder: 'flag',
  emptyApp: 'flag',
  images: 'count',
  missingAlt: 'count',
  emptyAlt: 'count',
  missingDimensions: 'count',
  nofollowLinks: 'other',
  emptyAnchors: 'count',
  genericAnchors: 'count',
  localUrls: 'count',
  malformedLinks: 'count',
  insecureLinks: 'count',
  missingFragments: 'count',
  insecureResources: 'count',
  insecureForms: 'count',
  hreflang: 'other',
  hreflangInvalid: 'count',
  hreflangTruncated: 'flag',
}
export const httpFields: Record<keyof PageHttp, FieldKind> = {
  ms: 'other',
  bytes: 'count',
  gzip: 'flag',
  charset: 'flag',
  nofollow: 'flag',
  hsts: 'flag',
  csp: 'flag',
  nosniff: 'flag',
  frame: 'flag',
}
/** Fichiers demandés au plus pendant un crawl, une requête chacun. */
export const maxResources = 500
export const maxVariants = 32
export const maxVariantBytes = 32 * 1024
export const htmlLanguage = /^[A-Za-z0-9_-]{0,64}$/
const genericAnchors = new Set(tables.anchors)

// Check the shape of the annotation, not membership of an ISO registry.
// Retain script, region, variant, extension and private-use subtags for comparison.
export function validHreflang(lang: string): boolean {
  return (
    lang.length <= 64 &&
    /^(?:x-default|[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-[0-9]{3})?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$/.test(
      lang,
    )
  )
}

export function variantUrl(raw: string): string | undefined {
  // Never resolve an incomplete alternate against the current origin or <base>.
  if (raw.length > 4096 || !/^https?:\/\/[^/?#]/i.test(raw) || /[\x00-\x20\x7f\\]/.test(raw)) return
  const url = URL.parse(raw)
  if (!url || url.username || url.password) return
  url.hash = ''
  if (url.href.length <= 4096) return url.href
}

// Poste de développement ou réseau privé. Un visiteur ne peut pas ouvrir ces adresses.
const privateHost =
  /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\]|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2})$/
// https//site.fr, http:page et www.site.fr sont lus comme des chemins relatifs.
const mistyped = /^(?:https?\/\/|https?:(?!\/\/)|www\.)/i
/** Un rechargement périodique sans adresse n’est pas une redirection. */
function refreshes(content: string) {
  // Une espace suffit à séparer le délai et l’adresse, comme dans les navigateurs.
  const target = /^\s*[0-9.]+(?:\s*[;,]|\s)([^]*)$/.exec(content)?.[1].trim() ?? ''
  return !!target.replace(/^url\s*=\s*/i, '').replace(/^["']+|["']+$/g, '')
}

function decoded(fragment: string) {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

type Attribute = (name: string) => string | undefined

/** Ce que la page appelle et désigne, dans l’ordre du document. */
export type FoundResources = {
  /** Fichiers du même site. */
  files: Map<string, PageResource['kind']>
  /** Nombre de fichiers hébergés ailleurs. */
  external: number
  /** Liens vers d’autres sites. */
  outbound: Set<string>
}

// Reuse the HTML walk. No asset, social preview or alternate enters the crawl queue.
export function technicalCollector(page: URL, server?: Home) {
  const https = page.protocol === 'https:'
  const home: Home = server ?? ((url) => url)
  const data: TechnicalPage = {
    doctype: false,
    charset: false,
    titleCount: 0,
    descriptionCount: 0,
    canonicalCount: 0,
    misplaced: 0,
    refresh: false,
    nofollow: false,
    lang: '',
    viewport: false,
    viewportWidth: false,
    zoomBlocked: false,
    ogTitle: false,
    ogImage: false,
    ogType: false,
    ogUrl: '',
    twitterCard: false,
    headingSkips: 0,
    placeholder: false,
    emptyApp: false,
    images: 0,
    missingAlt: 0,
    emptyAlt: 0,
    missingDimensions: 0,
    nofollowLinks: [],
    emptyAnchors: 0,
    genericAnchors: 0,
    localUrls: 0,
    malformedLinks: 0,
    insecureLinks: 0,
    missingFragments: 0,
    insecureResources: 0,
    insecureForms: 0,
    hreflang: [],
    hreflangInvalid: 0,
    hreflangTruncated: false,
  }
  const files: FoundResources['files'] = new Map()
  const external = new Set<string>()
  const outbound = new Set<string>()
  const ids = new Set<string>()
  const fragments = new Set<string>()
  let shared: string | undefined
  let level = 0
  let bytes = 0
  let served = false

  /** Ramène au site une adresse du serveur, après avoir compté celles qu’un visiteur ne peut ouvrir. */
  function reach(url: URL, raw: string) {
    // Sur un serveur local, un lien relatif suit simplement l’adresse de la page.
    if (privateHost.test(url.hostname) && (url.origin !== page.origin || written(raw))) data.localUrls++
    return home(url)
  }
  // En développement, un outil sert souvent ses fichiers en HTTP depuis un autre port de ce Mac.
  const insecure = (url: URL) =>
    https && url.protocol === 'http:' && !(server && privateHost.test(url.hostname))
  function base(raw: string) {
    const url = resolveUrl(raw, page.href)
    if (!url) return page.href
    return home(url) === url ? url.href : reach(url, raw).href
  }
  /** Canonique, og:url et hreflang annoncent l’adresse publique. La page donne ici celle du serveur. */
  function announce(raw: string, base?: string) {
    const url = written(raw) ? URL.parse(raw, base) : null
    served ||= !!url && home(url) !== url
  }

  function alternate(raw: string, href = '') {
    const lang = raw.trim().toLowerCase()
    const found = variantUrl(href.trim())
    const url = found && variantUrl(home(new URL(found)).href)
    if (!url || !validHreflang(lang)) {
      data.hreflangInvalid++
      return
    }
    announce(href, page.href)
    // Both strings are now ASCII, including the serialized URL.
    bytes += lang.length + url.length
    if (data.hreflang.length >= maxVariants || bytes > maxVariantBytes) data.hreflangTruncated = true
    else data.hreflang.push({ lang, url })
  }

  function parsed(raw: string | undefined, base: string) {
    return raw && raw.length <= 4096 && raw.trim() ? URL.parse(raw, base) : null
  }
  function resource(raw = '', base: string, kind?: PageResource['kind']) {
    const found = parsed(raw, base)
    if (!found || !/^https?:$/.test(found.protocol)) return
    const url = reach(found, raw)
    if (insecure(url)) data.insecureResources++
    if (!kind || url.username || url.password) return
    url.hash = ''
    if (url.href.length > 4096) return
    if (url.origin !== page.origin) external.add(url.href)
    else if (!files.has(url.href)) files.set(url.href, kind)
  }

  function viewport(content: string) {
    data.viewport = true
    data.viewportWidth ||= /(?:^|[,;\s])width\s*=/i.test(content)
    const scale = /maximum-scale\s*=\s*([0-9]+(?:\.[0-9]+)?)/i.exec(content)?.[1]
    data.zoomBlocked ||=
      /user-scalable\s*=\s*(?:no|0)/i.test(content) || (scale !== undefined && Number(scale) < 2)
  }

  function meta(attr: Attribute, inBody: boolean, base: string) {
    const name = attr('name')?.trim().toLowerCase()
    const content = attr('content')?.trim()
    const http = attr('http-equiv')?.trim().toLowerCase()
    if (name === 'description') data.descriptionCount++
    if (inBody && (name === 'description' || name === 'robots')) data.misplaced++
    if (attr('charset')?.trim()) data.charset = true
    if (!content) return
    if (http === 'content-type') data.charset ||= /charset\s*=/i.test(content)
    if (http === 'refresh') data.refresh ||= refreshes(content)
    if (name === 'viewport') viewport(content)
    switch (attr('property')?.trim().toLowerCase() || name) {
      case 'og:title':
        data.ogTitle = true
        break
      case 'og:image':
      case 'og:image:url':
        data.ogImage = true
        break
      case 'og:type':
        data.ogType = true
        break
      case 'og:url': {
        const found = parsed(content, base)
        const url = found && home(found)
        if (url) url.hash = ''
        if (shared === undefined) announce(content, base)
        shared ??= url?.href ?? ''
        break
      }
      case 'twitter:card':
        data.twitterCard = true
    }
  }

  function inspect(tag: string, attr: Attribute, base: string, inBody: boolean) {
    switch (tag) {
      case 'html': {
        const lang = attr('lang')?.trim() ?? ''
        if (htmlLanguage.test(lang)) data.lang = lang
        break
      }
      case 'title':
        data.titleCount++
        if (inBody) data.misplaced++
        break
      case 'meta':
        meta(attr, inBody, base)
        break
      case 'link': {
        const rel = attr('rel')?.toLowerCase().split(/\s+/) ?? []
        const lang = rel.includes('alternate') ? attr('hreflang') : undefined
        if (rel.includes('canonical')) data.canonicalCount++
        if (inBody && (rel.includes('canonical') || lang !== undefined)) data.misplaced++
        if (lang !== undefined) alternate(lang, attr('href'))
        if (rel.includes('stylesheet')) resource(attr('href'), base, 'style')
        else if (rel.some((r) => ['icon', 'preload', 'modulepreload'].includes(r)))
          resource(attr('href'), base)
        break
      }
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const next = Number(tag[1])
        if (level && next > level + 1) data.headingSkips++
        level = next
        break
      }
      case 'form': {
        const action = attr('action') ?? ''
        const found = parsed(action, base)
        if (found && insecure(server ? reach(found, action) : found)) data.insecureForms++
        break
      }
      case 'img': {
        data.images++
        const alt = attr('alt')
        if (alt === undefined) data.missingAlt++
        else if (!alt.trim()) data.emptyAlt++
        if (['width', 'height'].some((k) => !/^0*[1-9][0-9]*$/.test(attr(k)?.trim() ?? '')))
          data.missingDimensions++
        resource(attr('src'), base, 'image')
        break
      }
      case 'video':
        resource(attr('poster'), base, 'image')
        resource(attr('src'), base)
        break
      case 'input':
        if (attr('type')?.toLowerCase() === 'image') resource(attr('src'), base, 'image')
        break
      case 'object':
        resource(attr('data'), base)
        break
      case 'script':
        resource(attr('src'), base, 'script')
        break
      case 'audio':
      case 'source':
      case 'track':
      case 'iframe':
      case 'embed':
        resource(attr('src'), base)
    }
  }

  /** Défauts de l’adresse écrite dans un lien, avant toute sélection des cibles à explorer. */
  function link(raw: string, base: string) {
    if (!raw.trim() || raw.length > 4096) return
    const found = URL.parse(raw, base)
    if (!found || mistyped.test(raw.trim())) {
      data.malformedLinks++
      return
    }
    if (!/^https?:$/.test(found.protocol)) return
    const url = reach(found, raw)
    if (https && url.protocol === 'http:' && url.hostname === page.hostname) data.insecureLinks++
    const fragment = url.hash.slice(1)
    url.hash = ''
    // #top, les routes d’application et les fragments de texte ne désignent aucun id.
    if (fragment && url.href === page.href && !/^(?:top$|[!/]|:~:)/i.test(fragment))
      fragments.add(fragment)
  }

  /** Un bouton de partage porte l’adresse de la page. Il change partout et n’a rien à vérifier. */
  const shares = (url: URL) =>
    [...url.searchParams.values()].some((value) =>
      value.split(/\s+/).some((word) => {
        const target = URL.parse(word)
        return !!target && home(target).origin === page.origin
      }),
    )
  /** Lien vers un autre site, quand son nom peut exister sur Internet. */
  function leave(url: URL) {
    if (!unowned(url) && !shares(url)) outbound.add(url.href)
  }

  /** Texte d’un lien interne tel qu’un lecteur d’écran l’annonce. */
  function anchor(name: string) {
    if (!name) data.emptyAnchors++
    else if (
      genericAnchors.has(
        name
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .trim(),
      )
    )
      data.genericAnchors++
  }

  function finish(reference: string) {
    for (const fragment of fragments)
      if (!ids.has(fragment) && !ids.has(decoded(fragment))) data.missingFragments++
    if (shared !== undefined) data.ogUrl = shared === reference ? 'same' : 'other'
  }

  return {
    data,
    ids,
    files,
    external,
    outbound,
    base,
    announce,
    inspect,
    link,
    leave,
    anchor,
    finish,
    get served() {
      return served
    },
  }
}
