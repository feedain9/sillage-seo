// Liens vers d’autres sites, quand leur contrôle a été demandé.
import { gone, html, type Recorder } from './technical-record.ts'
import type { Crawl } from './types.ts'

export function checkOutbound(data: Crawl, { check, unknown }: Recorder) {
  const links = data.pages.flatMap((page) => page.outbound?.checked ?? [])
  // link-check.ts a vérifié la connexion d’un site en ligne. Un serveur local répond même sans elle. Il
  // faut alors qu’un autre site ait répondu ensuite.
  const online = (data.server?.network ?? 'public') === 'public'
  const answered = links.findLastIndex((link) => link.status !== null)
  for (const page of data.pages) {
    if (!html(page)) continue
    const { url, outbound } = page
    if (!outbound || outbound.unchecked) unknown(url, ['broken_external'])
    else check('broken_external', url, false, '')
    for (const position of outbound?.used ?? []) {
      const link = links[position]
      const missing = link?.error === 'dns' && (online || position < answered)
      const status = link?.status ?? null
      check(
        'broken_external',
        url,
        missing || gone.has(status ?? 0)
          ? true
          : status !== null && status >= 200 && status < 300
            ? false
            : undefined,
        missing ? 'Domaine introuvable' : 'HTTP ' + status,
        link?.url,
      )
    }
  }
}
