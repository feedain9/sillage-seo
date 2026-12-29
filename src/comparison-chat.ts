import { checks, isLinkCheck, type Change, type Check, type Comparison } from './contracts.ts'
import type { Filter, Reply } from './audit.ts'

export const checkByFilter: Partial<Record<Filter, Check>> = {
  incoming404: 'links404',
  incoming: 'linksBroken',
  notFound: 'notFound',
  broken: 'broken',
  title: 'title',
  noindex: 'noindex',
  description: 'description',
  h1: 'h1',
  canonical: 'canonical',
  redirects: 'redirects',
}
export type Focus = { check: Check; change?: Change; baseline?: number }
export type ChatReply = Reply & {
  evidence?: { label: string; urls: string[] }
  focus?: Focus
  map?: import('./insight-chat.ts').MapTab
  track?: import('./evolution-chat.ts').Track
}
/** Question sans accents, ni adresse, ni texte cité. Ceux-là disent où chercher, pas quoi faire. */
export const wording = (question: string) =>
  question
    .replace(/[«“"][^»”"]*[»”"]/g, ' ')
    .replace(/(^|[\s('])(?:https?:\/\/|\/)\S*/gi, '$1')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
/** Participes et noms seulement. « Comment changer un titre ? » demande un conseil. */
export const changed = /\bchang(?:e|es|ee|ees|ements?)\b|\bmodifi(?:e|es|ee|ees|cations?)\b/
export function comparisonIntent(question: string, filter: Filter): Focus | undefined {
  const q = wording(question)
  if (
    !changed.test(q) &&
    !/compar|precedent|dernier crawl|depuis|nouve(?:au|lle)|persist|resolu|corrige(?:e|s|\b)|non verifie|regress|evolu|entre (?:les )?deux/.test(
      q,
    )
  )
    return
  const check = checkByFilter[filter]
  if (!check) return
  const change = /non verifie/.test(q)
    ? 'unknown'
    : /resolu|corrige(?:e|s|\b)/.test(q)
      ? 'resolved'
      : /persist/.test(q)
        ? 'persistent'
        : /nouve(?:au|lle)|regress/.test(q)
          ? 'new'
          : undefined
  return { check, change }
}

const groups: Record<Change, string> = {
  new: 'Nouveaux',
  persistent: 'Persistants',
  resolved: 'Résolus',
  unknown: 'Non vérifiés',
}
export function comparisonAnswer(diff: Comparison, focus: Focus, reply: Reply): ChatReply {
  const rows = diff.rows.filter((row) => !focus.change || row.change === focus.change)
  const n = rows.length
  const targets = new Set(rows.map((r) => r.target)).size
  const links = isLinkCheck(diff.check)
  const subject = links
    ? `${n} lien${n === 1 ? '' : 's'} vers ${targets} cible${targets === 1 ? '' : 's'}`
    : `${n} page${n === 1 ? '' : 's'}`
  const group = focus.change ? groups[focus.change] : 'Tous les états'
  const text =
    `${checks[diff.check]} · ${group}. Je compte ${subject} par rapport au crawl précédent.` +
    (diff.partial ? ' La couverture est partielle, le résultat reste incomplet.' : '')
  return { ...reply, count: n, text, focus }
}

export function comparisonPrompt(diff: Comparison, question: string) {
  const counts = Object.entries(groups).map(([change, name]) => {
    const rows = diff.rows.filter((r) => r.change === change)
    return { groupe: name, observations: rows.length, cibles: new Set(rows.map((r) => r.target)).size }
  })
  return [
    'Réponds en français sur ces deux audits SEO en 120 mots maximum. Utilise Markdown quand il facilite la lecture.',
    'Aucun outil, aucun fichier, aucune recherche.',
    'Ne donne aucun chiffre absent, ne crée aucune URL. Une observation non vérifiée ne prouve pas une correction.',
    'Pour les liens, chaque observation est un couple source-cible. Les autres contrôles comptent par page.',
    JSON.stringify({ contrôle: checks[diff.check], partiel: diff.partial, counts }),
    'Question de l’utilisateur',
    question,
  ].join('\n')
}
