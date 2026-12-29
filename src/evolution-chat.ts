import type { Filter } from './audit.ts'
import { changed, comparisonIntent, wording, type ChatReply } from './comparison-chat.ts'
import { evolution, evolve, pageTitles, type Group, type PageChange, type Part } from './evolution.ts'
import { alike, measure } from './measure.ts'
import type { Rules } from './technical-rules.ts'
import type { Triage } from './triage.ts'
import type { Crawl } from './types.ts'

/** Partie de l’écran Suivi à ouvrir, et audit auquel comparer. */
export type Track = { part?: Part; baseline?: number }

/** Partie du suivi que demande une question, ou all pour un bilan. filter vient de l’analyse locale. */
export function evolutionIntent(question: string, filter: Filter): Part | 'all' | undefined {
  const q = wording(question)
  // Ces évolutions-là viennent de Google.
  if (/\bclics?\b|impression|position|requete|google|search console|trafic|visiteur/.test(q)) return
  if (changed.test(q)) {
    if (/\b(?:titres?|descriptions?|h1|canoniques?|textes?|contenus?)\b/.test(q)) return 'edited'
    // « Quels liens vers des 404 ont changé ? » porte sur un contrôle. La comparaison y répond mieux.
    if (comparisonIntent(question, filter)) return
    return /\bpages?\b/.test(q) ? 'edited' : 'all'
  }
  // « Quelles nouvelles pages en 404 ? » porte sur un contrôle. La comparaison y répond mieux.
  if (filter !== 'all') return
  const page = /\b(?:pages?|urls?|adresses)\b/.test(q)
  if (page && /\b(?:dispar(?:u|ue|us|ues)|(?:supprim|retir|enlev)ee?s?)\b/.test(q)) return 'gone'
  if (/\b(?:problemes?|defauts?|constats?)\b/.test(q)) {
    if (/\b(?:resolu|corrige)e?s?\b/.test(q)) return 'resolved'
    if (/\b(?:nouveaux?|apparus?)\b/.test(q)) return 'new'
  }
  if (page && /\b(?:ajoute|apparu|cree)e?s?\b|\bnouvelles?\b/.test(q)) return 'added'
  if (/quoi de neuf|regress|\bevolu|\bsante\b/.test(q)) return 'all'
}

const n = (value: number, one: string, many = one + 's') =>
  value.toLocaleString('fr-FR') + ' ' + (value > 1 ? many : one)
const list = new Intl.ListFormat('fr')
const names: Record<Part, [string, string]> = {
  new: ['problème apparu', 'problèmes apparus'],
  resolved: ['problème résolu', 'problèmes résolus'],
  added: ['page ajoutée', 'pages ajoutées'],
  gone: ['page retirée', 'pages retirées'],
  edited: ['page modifiée', 'pages modifiées'],
  unknown: ['page à revoir', 'pages à revoir'],
}
const order = Object.keys(names) as Part[]
const titleOf = ({ code, change }: Group, rules: Rules) =>
  code ? rules[code].title : pageTitles[change as PageChange]

/** Compte ce qui a changé. Un problème est un contrôle, comme dans l’écran Suivi. */
export function countChanges(before: Crawl, data: Crawl, triage?: Triage) {
  const change = evolve(before, data, triage)
  const { parts } = evolution(change)
  const size = (part: Part) =>
    part === 'new' || part === 'resolved'
      ? new Set(parts[part].groups.map(({ code }) => code)).size
      : parts[part].urls
  const [then, now] = [before, data].map((crawl) => measure(crawl, triage))
  const health = now.health
  const gap = health !== null && then.health !== null && alike(then, now, 'health')
  return {
    parts,
    size,
    rules: change.now.rules,
    partial: change.partial,
    health,
    gap: gap ? health - then.health! : undefined,
  }
}
type Counted = ReturnType<typeof countChanges>

const healthLine = (health: number, gap?: number) =>
  `La santé du site est à ${health}\u00a0%` +
  (gap === undefined
    ? '.'
    : gap
      ? `, soit ${n(Math.abs(gap), 'point')} de ${gap > 0 ? 'plus' : 'moins'}.`
      : ', comme avant.')

/** Sans audit antérieur, seule la santé se donne. */
export function firstHealth(data: Crawl, triage?: Triage) {
  const { health } = measure(data, triage)
  if (health === null) return
  return healthLine(health) + ' Relance le crawl depuis la même URL pour voir ce qui change.'
}

export function evolutionAnswer(
  { parts, size, rules, partial, health, gap }: Counted,
  part: Part | 'all',
  baseline: number,
): ChatReply {
  const lines: string[] = []
  if (part === 'all') {
    const found = order.filter((key) => key !== 'unknown' && size(key))
    if (health !== null) lines.push(healthLine(health, gap))
    lines.push(
      'Depuis l’audit précédent, ' +
        (found.length
          ? `je compte ${list.format(found.map((key) => n(size(key), ...names[key])))}.`
          : 'rien n’a changé.'),
    )
  } else {
    const { groups, urls } = parts[part]
    const defects = part === 'new' || part === 'resolved'
    lines.push(
      n(size(part), ...names[part]) +
        (defects && urls ? ` sur ${n(urls, 'page')}` : '') +
        ' depuis l’audit précédent.',
    )
    const cited = groups.slice(0, 3).map((group) => `${titleOf(group, rules)} (${group.urls})`)
    const others = groups.length - cited.length
    if (cited.length) lines.push(cited.join(', ') + (others ? ` et ${n(others, 'autre')}` : '') + '.')
  }
  if (partial || parts.unknown.urls)
    lines.push('Une partie n’a pas pu être vérifiée. Le suivi dit laquelle.')
  const track = part === 'all' ? { baseline } : { baseline, part }
  return { filter: 'all', count: part === 'all' ? 0 : size(part), text: lines.join(' '), track }
}

/** Seuls les compteurs partent. Ni adresse, ni texte du site, ni nom donné par la personne. */
export function evolutionPrompt(
  { parts, size, rules, partial, health, gap }: Counted,
  question: string,
) {
  const named = (group: Group) =>
    group.code && rules[group.code].category === 'own'
      ? 'Contrôle personnel ' + group.code.slice(4)
      : titleOf(group, rules)
  const counts = order.map((part) => [
    names[part][1],
    {
      total: size(part),
      pages: parts[part].urls,
      detail: Object.fromEntries(
        parts[part].groups.slice(0, 12).map((group) => [named(group), group.urls]),
      ),
    },
  ])
  return [
    'Réponds en français sur ce qui a changé entre deux audits SEO d’un même site, en 120 mots maximum. Utilise Markdown quand il facilite la lecture.',
    'Aucun outil, aucun fichier, aucune recherche.',
    'Ne donne aucun chiffre absent, ne crée aucune URL. Une page à revoir n’est ni corrigée, ni retirée. La santé est la part des pages lues sans erreur, en pourcentage.',
    JSON.stringify({ sante: health, ecart: gap, partiel: partial, ...Object.fromEntries(counts) }),
    'Question de l’utilisateur',
    question,
  ].join('\n')
}
