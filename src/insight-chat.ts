import { knownMeasures } from './google-demo.ts'
import type { GoogleReport } from './google-types.ts'
import { insights } from './insights.ts'
import { wantsLinks } from './link-questions.ts'
import { linking, linkless, linkNotes, sorted } from './linking.ts'
import type { Triage } from './triage.ts'
import type { Crawl } from './types.ts'
import type { Reply } from './audit.ts'

export type MapTab = 'graph' | 'links' | 'duplicates' | 'chains' | 'sitemap'
export const mapLabels: Record<MapTab, string> = {
  graph: 'Voir le maillage',
  links: 'Voir les liens à ajouter',
  chains: 'Voir les redirections',
  duplicates: 'Voir les contenus dupliqués',
  sitemap: 'Voir le sitemap',
}

function linkAnswer(data: Crawl, loaded?: GoogleReport, triage?: Triage): [number, string] {
  const n = (v: number, one: string, many = one + 's') =>
    v.toLocaleString('fr-FR') + ' ' + (v > 1 ? many : one)
  const google = knownMeasures(data, loaded)
  const found = linking(data, google)
  const { measured, unread, ranked } = found
  const { targets } = sorted(found, triage?.ignored ?? [], new URL(data.seed).origin)
  const cited = targets.filter(({ ideas }) => ideas.length)
  const count = cited.reduce((sum, { ideas }) => sum + ideas.length, 0)
  const s = cited.length > 1 ? 's' : ''
  const priority = targets.filter((target) => target.priority).length
  const text = [
    count
      ? `J’ai trouvé ${n(count, 'lien')} à ajouter vers ${n(cited.length, 'page')}, citée${s} ailleurs sans être liée${s}.`
      : // Sans les mots des pages, la note plus bas le dit déjà.
        (!unread || unread < ranked) && linkless(found),
    priority > 0 &&
      `${n(priority, 'page très vue', 'pages très vues')} sur Google ${priority > 1 ? 'sont' : 'est'} dans la moitié la moins bien reliée du site.`,
    priority > 0 && google?.demo && 'Ces mesures Google sont fictives.',
    !measured &&
      ranked > 0 &&
      'Charge Search Console pour voir d’abord les pages que Google montre le plus.',
    ...linkNotes(found, { truncated: false }),
  ]
  return [count, text.filter(Boolean).join(' ')]
}

export function insightAnswer(
  data: Crawl,
  question: string,
  cached?: ReturnType<typeof insights>,
  { google, triage }: { google?: GoogleReport; triage?: Triage } = {},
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
        : wantsLinks(q)
          ? 'links'
          : /maillage|graphe|carte (?:du site|des liens)/.test(q)
            ? 'graph'
            : undefined
  if (!map) return
  const report = cached ?? insights(data)
  const n = (v: number, word: string) => v + ' ' + word + (v > 1 ? 's' : '')
  const s = report.sitemap
  const answers: Record<Exclude<MapTab, 'links'>, [number, string]> = {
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
        ? `${s.covered} URL vérifiées sur ${s.total} dans le sitemap. ${s.orphans ? n(s.orphans.length, 'page') + ' sans lien entrant observé, à vérifier.' : 'Cette visite ne suivait pas tous les liens du site, donc les pages orphelines restent inconnues.'} ${s.issues.length} URL en redirection, en erreur ou en noindex.`
        : 'Ce crawl ne contient aucun sitemap. Renseigne son adresse dans les options du crawl.',
    ],
  }
  const [count, text] = map === 'links' ? linkAnswer(data, google, triage) : answers[map]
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
