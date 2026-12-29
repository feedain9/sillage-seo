import { narrowed } from './scope.ts'
import type { Crawl, Page } from './types.ts'

export const labels = {
  all: 'Toutes les URL',
  success: 'Succès 2xx',
  broken: 'Erreurs HTTP',
  incoming: 'Sources de liens cassés',
  notFound: 'Pages 404',
  incoming404: 'Sources vers des 404',
  redirects: 'Redirections',
  noindex: 'Noindex',
  title: 'Sans titre',
  duplicate: 'Titres dupliqués',
  description: 'Sans description',
  h1: 'Sans H1',
  canonical: 'Sans canonique',
  robots: 'Bloquées par robots.txt',
  failed: 'Échecs réseau',
}
export type Filter = keyof typeof labels
export const keys = Object.keys(labels) as Filter[]
export type Audit = ReturnType<typeof audit>
export type Reply = { text: string; filter: Filter; count: number; explanation?: string }

export function audit(crawl: Crawl) {
  const pages = crawl.pages
  const html = pages.filter((p) => p.status === 200 && /html/i.test(p.contentType) && !p.error)
  const titles = new Map<string, number>()
  for (const p of html) if (p.title) titles.set(p.title, (titles.get(p.title) || 0) + 1)
  const broken = pages.filter((p) => (p.status ?? 0) >= 400)
  const brokenSet = new Set(broken.map((p) => p.url))
  const incoming = pages.filter((p) => p.links.some((url) => brokenSet.has(url)))
  const notFound = broken.filter((p) => p.status === 404)
  const missing = new Set(notFound.map((p) => p.url))
  const groups: Record<Filter, Page[]> = {
    all: pages,
    success: pages.filter((p) => p.status && p.status >= 200 && p.status < 300),
    broken,
    incoming,
    notFound,
    incoming404: incoming.filter((p) => p.links.some((url) => missing.has(url))),
    redirects: pages.filter((p) => p.status && p.status >= 300 && p.status < 400),
    noindex: pages.filter((p) => p.noindex),
    title: html.filter((p) => !p.title),
    duplicate: html.filter((p) => (titles.get(p.title) || 0) > 1),
    description: html.filter((p) => !p.description),
    h1: html.filter((p) => !p.h1.length),
    canonical: html.filter((p) => !p.canonical),
    robots: pages.filter((p) => p.error === 'robots'),
    failed: pages.filter((p) => p.error && p.error !== 'robots'),
  }
  const sources = new Map<string, string[]>()
  for (const p of pages)
    for (const target of new Set(p.links)) {
      const list = sources.get(target) ?? []
      list.push(p.url)
      sources.set(target, list)
    }
  return { groups, sources, brokenSet }
}

function intent(q: string): Filter | undefined {
  const text = q.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  if (/404/.test(text))
    return /source|pointent|lien|renvoient vers/.test(text) ? 'incoming404' : 'notFound'
  if (
    /^(bilan|resume|synthese)|overview|combien (de |d.)?(pages|url)\s*\??$|priorit|etat des lieux|summary/.test(
      text,
    )
  )
    return 'all'
  if (/redir|30[1278]/.test(text)) return 'redirects'
  if (/no[ -]?index|indexab/.test(text)) return 'noindex'
  if (/robot|bloqu/.test(text)) return 'robots'
  if (/dupli|doublon/.test(text)) return 'duplicate'
  if (/descr/.test(text)) return 'description'
  if (/titre|title/.test(text)) return 'title'
  if (/h1/.test(text)) return 'h1'
  if (/canon/.test(text)) return 'canonical'
  if (/reseau|echec/.test(text)) return 'failed'
  if (/pointent|source|contenant|ou sont|liens? (casse|mort|brise)|broken link/.test(text))
    return 'incoming'
  if (/erreur|404|4xx|5xx|500|casse|introuvable/.test(text)) return 'broken'
  if (/audit/.test(text)) return 'all'
}

export function answer(crawl: Crawl, question: string): Reply {
  const { groups: g } = audit(crawl)
  const which = intent(question)
  const filter = which ?? 'all'
  const count = g[filter].length
  const n = (value: number, one: string, plural: string) => value + ' ' + (value === 1 ? one : plural)
  const errors = g.broken.length + ' URL en erreur HTTP'
  const sources = n(g.incoming.length, 'page source', 'pages sources')
  const coverage = crawl.truncated ? ' Le périmètre vérifié est partiel.' : ''
  const hints: Record<Filter, string> = {
    all: `${g.all.length} URL recensées, dont ${errors} et ${n(g.redirects.length, 'redirection', 'redirections')}. ${g.incoming.length ? 'Vérifie les liens sur les pages sources.' : 'Vérifie les exclusions et les métadonnées.'}`,
    success: 'Le serveur a répondu avec succès.',
    notFound: 'Ces adresses répondent avec le code HTTP 404.',
    incoming404: `${n(count, 'page contient', 'pages contiennent')} des liens vers des URL en 404. Ouvre les fiches pour retrouver les liens à corriger.`,
    broken: `${errors}. Les fiches indiquent les pages qui y renvoient.`,
    incoming: `${sources} avec des liens vers des URL en erreur HTTP. Ouvre une source pour retrouver les cibles à corriger.`,
    redirects: 'Vérifie si les liens internes peuvent pointer directement sur la destination.',
    noindex:
      'Vérifie que ces exclusions sont intentionnelles. Le crawl ne mesure pas l’indexation réelle.',
    robots: 'Le robot n’a pas demandé ces pages. Leur contenu et leur indexation sont inconnus.',
    title: 'Ajoute un titre distinct qui résume la page.',
    duplicate: 'Compare les pages de même titre avant de modifier leur contenu.',
    h1: 'Vérifie le titre principal dans le HTML reçu, puis dans le navigateur si le site utilise JavaScript.',
    description: 'Rédige un résumé spécifique aux pages importantes.',
    canonical: 'Vérifie si plusieurs URL donnent accès au même contenu.',
    failed: 'Vérifie la disponibilité du site et de son fichier robots.txt avant de réessayer.',
  }
  if ([...question.matchAll(/\b([1-5]\d\d|[45]xx)\b/gi)].some((m) => m[1] !== '404')) {
    return {
      text:
        'Le mode local isole les 404. Pour les autres codes, consulte la colonne Statut dans le tableau complet.' +
        coverage,
      filter: 'all',
      count: g.all.length,
    }
  }
  const text = !which
    ? 'Le mode local répond sur les erreurs HTTP, liens cassés, titres, descriptions, H1, canoniques, redirections, robots.txt et noindex. Demande un bilan ou sélectionne un assistant IA.'
    : !count && which !== 'all'
      ? 'Aucun résultat dans le filtre « ' + labels[which] + ' ».'
      : (['all', 'broken', 'incoming', 'incoming404'].includes(filter)
          ? ''
          : labels[filter] + ' · ' + count + '. ') + hints[filter]
  return { filter, text: text + coverage, count }
}

// Exclude URLs, titles, markup, paths and anchor text. Only the user's question and counters leave the app.
export function promptFor(crawl: Crawl, question: string) {
  const { groups } = audit(crawl)
  const stats = Object.fromEntries(keys.map((key) => [labels[key], groups[key].length]))
  const { server } = crawl
  const place = server && (server.network === 'local' ? 'un serveur local' : 'une préproduction')
  return [
    'Tu aides un spécialiste SEO. Réponds en français en 120 mots maximum. Utilise Markdown quand il facilite la lecture.',
    'Analyse les compteurs uniquement. Aucun outil, aucun fichier, aucune recherche.',
    'Ne donne aucun chiffre absent, ne crée aucune URL. Si un détail manque, signale-le.',
    (crawl.javascript ? 'Rendu JavaScript demandé. ' : 'HTML initial. ') +
      (crawl.mobile ? 'Version mobile du site. ' : '') +
      (narrowed(crawl) ? 'Seule une partie choisie du site a été explorée. ' : '') +
      (place ? `Pages lues sur ${place}, pas sur le site en ligne. ` : '') +
      'Les groupes peuvent se recouper. Erreurs HTTP = 4xx et 5xx.',
    JSON.stringify({ stats, tronqué: crawl.truncated }),
    'Question de l’utilisateur',
    question,
  ].join('\n')
}
