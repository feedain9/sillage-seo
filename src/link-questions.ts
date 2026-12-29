// Questions du chat sur les liens internes à ajouter. L’écran y répond, sauf si elles visent des pages précises.
// q est en minuscules et sans accent.

/** « Mal reliées », « sous-maillées », « pas très bien liées »… */
const poorly = '(?:peu|mal|sous|assez|moins bien|pas (?:\\w+ )?bien)[ -](?:re)?(?:liee?|maillee?)s?'

/** « Quels liens internes ajouter ? » */
const ideas = [
  // Le verbe porte sur les liens. « Créer un tableau des liens » demande autre chose.
  /(?:\b(?:r?ajouter|creer|poser|placer|mettre|faire)|^(?:r?ajoute|cree|pose|place|mets|fais)) (?:(?:de|des|du|un|les?|mes|nos|plus|autres?|nouveaux?|quelques) )*liens?\b/,
  /\bliens?\b.*\b(?:r?ajouter|creer|poser|placer)\b/,
  /\bliens?(?: internes?)?(?: me| nous)? manqu|\bmanqu(?:e|ent|er) des liens?\b/,
  /\b(?:idee|suggestion|opportunite|piste)s?\b.*\b(?:liens?|maillage)\b/,
  /\b(?:conseill|recommand|propos|sugger)\w*\b.*\bliens?\b|\bliens?\b.*\b(?:conseill|recommand|propos|sugger)/,
  /\bpages?\b.*\b(?:re)?lier\b|\b(?:re)?lier\b.*\bpages?\b|\bcite(?:nt|r)?\b.*\bsans (?:aucun )?liens?\b/,
  /\b(?:amelior|renforc|optimis)\w*\b.*\bmaillage\b/,
  new RegExp(`\\b(?:${poorly}|moins (?:re)?liees?) (?:a|avec|vers) /`),
]
/** « Quelles pages sont trop peu liées ? » */
const few = [
  /\bmanqu(?:e|ent|er)(?: d\S+ \S+ (?:et|ni))? de liens?\b(?: internes?\b| entrants?\b)*/,
  /\b(?:peu|assez|besoin|merite(?:nt)?) (?:plus )?(?:de |des |d.)(?:plus de )?liens?\b(?: internes?\b| entrants?\b)*/,
  new RegExp(`\\b${poorly}\\b`),
]
/** « Peu de liens vers /blog » demande les liens de cette page. Une adresse citée avant nomme un dossier. */
const toward = /^[^/]*\bliens?(?: internes?| entrants?)* vers \//
/** « Manquent de liens et de titre » dit deux manques. */
const both =
  /\b(manqu(?:e|ent|er))( d\S+ \S+(?= (?:et|ni) ))?(?: (?:et|ni))? de liens?\b(?: internes?\b| entrants?\b)*( (?:et|ni)(?= d(?:e |['’])))?/
/** Ces mots parlent de liens déjà posés, ou qui sortent du site. */
const other =
  /\b(?:casse|brise)e?s?\b|\bmorts?\b|\b(?:40\d|[45]xx)\b|erreur|redir|\bextern|sortant|backlink|autres? sites?|no-?follow|hreflang|canoni|\bancres?\b|\bsans (?:texte|titre)|\bliens?\b.*manqu\w* de (?:texte|titre)|textes? d\w+ liens?/

const address = '(?:https?://|/)[^\\s»”"]*'
const addresses = new RegExp(`(^|[\\s('])(?:[«“"]\\s*${address}\\s*[»”"]|${address})`, 'g')
/** Une adresse et un texte cité disent où chercher. Leurs mots ne comptent pas. « / » garde la place d’une adresse. */
const bare = (q: string) => q.replace(addresses, '$1/').replace(/[«“"][^»”"]*[»”"]/g, ' ')
const asks = (patterns: RegExp[], except?: RegExp) => (question: string) => {
  const q = bare(question)
  return !other.test(q) && !except?.test(q) && patterns.some((pattern) => pattern.test(q))
}
export const wantsIdeas = asks(ideas)
export const wantsFewLinks = asks(few, toward)
export const wantsLinks = (q: string) => wantsIdeas(q) || wantsFewLinks(q)
/** Ce que la question dit d’autre. « Manquent de liens » ne parle pas d’un titre manquant. */
export const withoutFewLinks = (q: string) =>
  few.reduce(
    (rest, pattern) => rest.replace(pattern, ' '),
    q.replace(both, (_, verb, before = '', after = '') => (before || after ? verb + before : ' ')),
  )
