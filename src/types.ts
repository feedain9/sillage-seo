/** Relevés du HTML reçu. Aucune ressource ni variante n’est téléchargée pour les établir. */
export type TechnicalPage = {
  // En-tête du document
  doctype: boolean
  charset: boolean
  titleCount: number
  descriptionCount: number
  canonicalCount: number
  /** Balises SEO placées dans body, donc ignorées par les moteurs. */
  misplaced: number
  refresh: boolean
  nofollow: boolean
  lang: string
  viewport: boolean
  viewportWidth: boolean
  zoomBlocked: boolean
  // Partage
  ogTitle: boolean
  ogImage: boolean
  ogType: boolean
  /** og:url comparée à la canonique ou, sans canonique, à l’adresse de la page. */
  ogUrl: '' | 'same' | 'other'
  twitterCard: boolean
  // Contenu
  headingSkips: number
  placeholder: boolean
  /** Conteneur d’application présent mais sans texte dans le HTML reçu. */
  emptyApp: boolean
  images: number
  missingAlt: number
  emptyAlt: number
  missingDimensions: number
  // Liens
  /** Positions dans links des cibles que cette page ne lie qu’en nofollow. */
  nofollowLinks: number[]
  emptyAnchors: number
  genericAnchors: number
  localUrls: number
  malformedLinks: number
  insecureLinks: number
  missingFragments: number
  // HTTPS
  insecureResources: number
  insecureForms: number
  // Langues
  hreflang: { lang: string; url: string }[]
  hreflangInvalid: number
  hreflangTruncated: boolean
}

/** Réponse HTTP du document HTML. ms est absent d’une simulation. */
export type PageHttp = {
  ms?: number
  bytes: number
  gzip: boolean
  charset: boolean
  nofollow: boolean
  hsts: boolean
  csp: boolean
  nosniff: boolean
  frame: boolean
}

type SearchEngine = (typeof import('./geo.ts').searchEngines)[number]

/** Image, feuille de style ou script du même site. Seuls ses en-têtes sont lus. */
export type PageResource = {
  url: string
  kind: 'image' | 'script' | 'style'
  status: number | null
  /** robots, tls ou fetch quand le fichier n’a donné aucune réponse. */
  error: string
  redirect: string
  /** Taille transférée, donc après compression. null si elle reste inconnue. */
  bytes: number | null
  compressed: boolean
  /** Durée de conservation annoncée au navigateur. */
  cached: boolean
  /** Page HTML reçue à la place du fichier. */
  html: boolean
  /** Moteurs de recherche refusés par robots.txt. */
  blocked: SearchEngine[]
}

/** Lien vers un autre site. Seul le statut de sa destination est lu, après ses redirections. */
export type PageLink = {
  url: string
  status: number | null
  /** robots, dns, tls ou fetch quand la destination n’a donné aucune réponse exploitable. */
  error: string
}

export type Page = {
  url: string
  status: number | null
  depth: number
  title: string
  description: string
  h1: string[]
  canonical: string
  noindex: boolean
  contentType: string
  redirect: string
  error: string
  links: string[]
  linksTruncated?: boolean
  contentHash?: string
  wordCount?: number
  /** Empreinte du texte éditorial, vide sous 50 mots. Deux textes proches ont des bits proches. */
  similarity?: string
  /**
   * Mots du texte courant, dans leur ordre et réduits à 24 bits chacun. Vide sans deux mots à la suite.
   * Absent d’un ancien audit, ou une fois leur place épuisée.
   */
  prose?: string
  geo?: import('./geo.ts').GeoPage
  technical?: TechnicalPage
  http?: PageHttp
  /** Moteurs de recherche refusés par robots.txt pour cette URL. */
  searchBlocked?: SearchEngine[]
  /** Fichiers appelés par la page. Présent seulement si leur contrôle a été demandé. */
  resources?: {
    /** Fichiers rencontrés pour la première fois sur cette page. */
    checked: PageResource[]
    /** Positions parmi tous les fichiers du crawl, dans l’ordre de leur contrôle. */
    used: number[]
    /** Fichiers du même site restés sans contrôle. */
    unchecked: number
    /** Fichiers hébergés sur un autre domaine, jamais demandés. */
    external: number
  }
  /** Liens vers d’autres sites. Présent seulement si leur contrôle a été demandé. */
  outbound?: {
    /** Liens rencontrés pour la première fois sur cette page. */
    checked: PageLink[]
    /** Positions parmi tous les liens externes du crawl, dans l’ordre de leur contrôle. */
    used: number[]
    /** Liens restés sans contrôle. */
    unchecked: number
  }
  /** robots.txt du site, relevé une fois avec la page de départ. */
  site?: {
    robots: number
    invalid: number
    sitemaps: number
    /** Ce serveur refuse tout le site aux moteurs, comme beaucoup de préproductions. */
    closed?: true
  }
  /** Canonique, og:url ou hreflang écrits avec l’adresse du serveur exploré. */
  serverUrls?: true
}

/** Cet ordinateur, un réseau privé ou Internet. */
export type Network = 'local' | 'private' | 'public'

/** Serveur de développement ou préproduction qui répond à la place du site en ligne. */
export type Server = {
  origin: string
  network: Network
  /** L’adresse publique vient de la canonique de sa page de départ. Personne ne l’a confirmée. */
  declared?: true
}

/** Adresses que la visite devait lire. */
export type Scope = {
  /** Nombre d’adresses données, en plus de la page de départ. Aucun lien n’est suivi. */
  list?: number
  /** Seuls chemins explorés après la page de départ, écrits comme dans robots.txt. */
  only?: string[]
  /** Chemins laissés de côté. Ils l’emportent sur only. */
  exclude?: string[]
  /** Paramètres retirés des adresses. Une étoile finale vaut pour tous ceux qui commencent ainsi. */
  ignore?: string[]
}

export type Crawl = {
  /** Page de départ. Avec server, les pages gardent leur adresse publique dès qu’elle est connue. */
  seed: string
  /** Absent quand la visite porte sur le site en ligne. */
  server?: Server
  /** Agent qui a demandé la visite. Absent quand la personne l’a lancée elle-même. */
  agent?: string
  pages: Page[]
  truncated: boolean
  /** Début de la visite, avant toute pause. Absent des anciens audits. */
  started?: string
  /** Fin de la visite. */
  created?: string
  limit?: number
  rulesVersion?: string
  reasons?: string[]
  javascript?: boolean
  /** Le site a reçu l’agent utilisateur d’un téléphone. */
  mobile?: true
  /** Absent quand la visite suit tous les liens du site. */
  scope?: Scope
  sitemap?: { url: string; urls: string[]; files: number; skipped: number; errors: string[] }
}
