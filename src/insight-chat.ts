import { insights } from './insights.ts'
import type { Crawl } from './types.ts'
import type { Reply } from './audit.ts'

export type MapTab = 'graph' | 'duplicates' | 'chains' | 'sitemap'
export const mapLabels: Record<MapTab, string> = {
  graph: 'Voir le maillage',
  chains: 'Voir les redirections',
  duplicates: 'Voir les contenus dupliqués',
  sitemap: 'Voir le sitemap',
}

export function insightAnswer(
  data: Crawl,
  question: string,
  cached?: ReturnType<typeof insights>,
): (Reply & { map: MapTab }) | undefined {
  const q = question.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const map: MapTab | undefined = /site[ -]?map|orphelin/.test(q)
    ? 'sitemap'
    : /boucles?|chaines? (?:de |des )?redirection/.test(q)
      ? 'chains'
      : /(?:contenu|textes?|pages?).*(?:dupli|identique)|doublons? (?:de |des )?(?:contenu|texte|pages?)/.test(
            q,
          ) && !/titre/.test(q)
        ? 'duplicates'
        : /maillage|graphe|carte (?:du site|des liens)/.test(q)
          ? 'graph'
          : undefined
  if (!map) return
  const report = cached ?? insights(data)
  const n = (v: number, word: string) => v + ' ' + word + (v > 1 ? 's' : '')
  const s = report.sitemap
  const answers: Record<MapTab, [number, string]> = {
    graph: [
      report.links,
      `Le maillage contient ${n(report.links, 'lien')} entre pages du site. Chaque couple source et cible est compté une seule fois.`,
    ],
    chains: [
      report.chains.length + report.loops.length,
      `J’ai relevé ${n(report.chains.length, 'chaîne')} de redirection et ${n(report.loops.length, 'boucle')}. Les chaînes comptent au moins deux sauts.`,
    ],
    duplicates: [
      report.duplicates.length,
      report.hashed
        ? `Sur ${n(report.hashed, 'page')} avec une empreinte de texte, ${n(report.duplicates.length, 'groupe')} de contenus identiques.`
        : 'Aucune empreinte disponible. Relance le crawl pour comparer les textes.',
    ],
    sitemap: [
      s?.total ?? 0,
      s
        ? `${s.covered} URL vérifiées sur ${s.total} dans le sitemap. ${n(s.orphans.length, 'page')} sans lien entrant observé, à vérifier. ${s.issues.length} URL en redirection, en erreur ou en noindex.`
        : 'Ce crawl ne contient aucun sitemap. Renseigne son adresse dans les options du crawl.',
    ],
  }
  const [count, text] = answers[map]
  return { map, filter: 'all', count, text: text + (data.truncated ? ' Le crawl est partiel.' : '') }
}
export function insightPrompt(text: string, question: string) {
  return [
    'Explique en français ce diagnostic SEO en 120 mots maximum. Utilise Markdown quand il facilite la lecture.',
    'Aucun outil, aucun fichier, aucune recherche.',
    'N’invente ni URL ni chiffre. Une page sans lien entrant observé reste à vérifier.',
    text,
    'Question de l’utilisateur',
    question,
  ].join('\n')
}
