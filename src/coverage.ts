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
