import type { Crawl } from './types.ts'

const reasons = new Map([
  ['limit', 'limite d’URL atteinte'],
  ['render', 'rendu JavaScript incomplet'],
  ['sitemap', 'lecture partielle du sitemap'],
  ['storage-budget', 'plafond de stockage atteint'],
  ['links', 'liens d’une page tronqués'],
  ['link-budget', 'plafond de liens atteint'],
  ['headings', 'liste de H1 tronquée'],
  ['fetch', 'échec de lecture'],
  ['size', 'document de plus de 2 Mio'],
  ['tls', 'certificat HTTPS non vérifiable'],
  ['robots-unavailable', 'robots.txt inaccessible ou délai trop long'],
  ['rate-limit', 'HTTP 429'],
  ['unavailable', 'HTTP 503'],
  ['stopped', 'crawl arrêté avant la fin'],
])

export function partialReasons(crawl: Crawl) {
  return [...new Set(crawl.reasons?.map((code) => reasons.get(code)).filter(Boolean))].join(', ')
}

/** Faux quand chaque page a répondu par une erreur, comme pendant une panne. */
export const answered = ({ pages }: Pick<Crawl, 'pages'>) => pages.some((page) => page.status === 200)

/** Pourquoi la visite n’a rien pu lire. Absent dès qu’une page a répondu. */
export function failure({ pages, server }: Pick<Crawl, 'pages' | 'server'>) {
  if (pages.some((page) => page.status !== null)) return
  switch (pages[0]?.error) {
    case 'robots':
      return server
        ? `robots.txt de ${server.origin} interdit cette adresse. Pour l’ouvrir à Sillage, ajoute-y User-agent: SillageBot, puis Allow: / à la ligne suivante.`
        : 'robots.txt interdit cette adresse à Sillage.'
    case 'robots-unavailable':
      return server
        ? `robots.txt de ${server.origin} est inaccessible ou demande un délai trop long. Un accès protégé par mot de passe n’est pas pris en charge.`
        : 'robots.txt est inaccessible ou demande un délai trop long.'
    case 'tls':
      return `Le certificat HTTPS ${server ? 'de ' + server.origin : 'du site'} n’est pas vérifiable.`
    case 'size':
      return 'La première page dépasse 2 Mio, la limite de lecture de Sillage.'
    default:
      return 'Impossible de lire la première page. Vérifie son adresse.'
  }
}
