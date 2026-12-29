import { comparisonIntent } from './comparison-chat.ts'
import { wantsFewLinks, wantsIdeas, withoutFewLinks } from './link-questions.ts'
import { createQuery, normalize, queryLabels, type PageFilter, type PageQuery } from './query-engine.ts'
import type { Crawl, Page } from './types.ts'
import { mapping } from './urls.ts'

export { createQuery, type PageQuery } from './query-engine.ts'

type QueryAnswer = { text: string; urls: string[]; label: string }
type Index = ReturnType<typeof createQuery>

function direct(index: Index, address: string, question: string): QueryAnswer {
  let page: Page
  try {
    page = index.locate(address)
  } catch {
    return {
      text: 'Cette URL ne figure pas dans le crawl. Vérifie le chemin exact et la couverture.',
      urls: [],
      label: 'Page introuvable',
    }
  }
  const { graph } = index
  const inbound =
    /point\w* vers|renvoi\w* vers|mene\w* (?:a|vers)|sources?|liens? (?:internes? )?(?:entrants?|vers)|qui lie/.test(
      question,
    )
  const outbound = /sortant|liens? (?:de|sur|depuis)|ou pointe|vers (?:quoi|quelles)/.test(question)
  const note = index.partial ? ' La couverture est partielle.' : ''
  if (inbound || outbound) {
    const paths = (inbound ? graph.incoming : graph.outgoing).get(page.url) ?? []
    const urls = paths.filter((url) => graph.pages.has(url))
    const label = inbound ? 'Liens entrants' : 'Liens sortants'
    const missing = paths.length - urls.length
    const unknown = missing ? ' ' + missing + ' cible(s) sans fiche dans le crawl.' : ''
    return {
      text: label + ' · ' + paths.length + ' URL distinctes observées.' + unknown + note,
      urls,
      label,
    }
  }
  const detail = index.detail(page.url)
  const status = page.status ? 'HTTP ' + page.status : 'Sans statut HTTP'
  const first = detail.findings[0]
  const reason = first
    ? first.label + '. ' + first.recommendation
    : 'Aucun problème détecté par les contrôles disponibles.'
  const facts = [
    status,
    'profondeur ' + page.depth,
    detail.page.incoming + ' liens entrants',
    detail.page.outgoing + ' liens sortants',
  ]
  return { text: facts.join(' · ') + '. ' + reason + note, urls: [page.url], label: 'Fiche de la page' }
}

// Les seuils de longueur et de profondeur sont ceux de la question.
// On retire les quantités avant d’interpréter les nombres comme des codes HTTP.
function numeric(text: string, query: PageQuery, parts: string[]) {
  const pattern =
    /(?<!\w)(plus de|moins de|au moins|au maximum|au plus|max(?:imum)?|min(?:imum)?|exactement|a|de|>=|<=|>|<)?\s*(\d{1,6})\s+(clics?|mots?|liens? entrants?|liens? sortants?|caracteres?|h1)\b(?:\s+((?:ou|au) (?:plus|moins)|et (?:plus|moins)(?!\s+d(?:['’]|e\b(?!\s+(?:l.accueil|la\s+(?:page|racine|home)|\W*$))))|(?:au )?(?:min|max)(?:imum)?)\b(?!\s+(?:(?:de\s+)?\d|bien\b|mal\b|(?:re)?liee|maillee)))?/g
  return text.replace(
    pattern,
    (match: string, before: string, raw: string, unit: string, after: string, index: number) => {
      // « 2 clics ou plus » vaut « au moins 2 clics ».
      const op = after ? (/(?:ou|et) plus|au moins|min/.test(after) ? 'au moins' : 'au plus') : before
      const quantity = Number(raw)
      const min =
        op === 'plus de' || op === '>'
          ? quantity + 1
          : ['moins de', 'au plus', 'au maximum', 'maximum', 'max', '<', '<='].includes(op)
            ? undefined
            : quantity
      const max =
        op === 'moins de' || op === '<'
          ? quantity - 1
          : ['plus de', 'au moins', 'minimum', 'min', '>', '>='].includes(op)
            ? undefined
            : quantity
      const prefix = text.slice(0, index)
      if (unit.startsWith('clic')) {
        query.minDepth = min
        query.maxDepth = max
      } else if (unit.startsWith('mot')) {
        query.minWords = min
        query.maxWords = max
      } else if (unit.includes('entrant')) {
        query.minIncoming = min
        query.maxIncoming = max
      } else if (unit.includes('sortant')) {
        query.minOutgoing = min
        query.maxOutgoing = max
      } else if (unit === 'h1') {
        query.minH1Count = min
        query.maxH1Count = max
      } else if (/description/.test(prefix)) {
        query.minDescriptionLength = min
        query.maxDescriptionLength = max
      } else if (/title|titre/.test(prefix)) {
        query.minTitleLength = min
        query.maxTitleLength = max
      } else return match
      parts.push(
        (unit.startsWith('caractere')
          ? query.minDescriptionLength !== undefined || query.maxDescriptionLength !== undefined
            ? 'description '
            : 'titre '
          : '') +
          match
            .trim()
            .replace(/^(?:a|de) (?=\d)/, '')
            .replace('caractere', 'caractère'),
      )
      return ' '
    },
  )
}

/** Interprétation locale déterministe. Les intentions simples restent traitées par audit et insight-chat. */
export function queryAnswer(data: Crawl, question: string): QueryAnswer | undefined {
  const raw = question.trim()
  const address = raw.match(/(?:^|\s|[«"'(])((?:https?:\/\/|\/)[^\s»"')]*?)(?=[.,!?]?(?:\s|[»"')]|$))/i)
  const asked = normalize(raw)
  if (wantsIdeas(asked)) return
  const few = wantsFewLinks(asked)
  let q = normalize(address ? raw.replace(address[0], ' ') : raw)
  if (comparisonIntent(q, 'title') && !(address && /liens? (?:sortants? )?depuis/.test(q))) return
  const query: PageQuery = {}
  const parts: string[] = []
  const terms: PageFilter[] = []
  const term = raw.match(/[«“"]([^»”"]+)[»”"]/)
  if (term && !address) {
    const target = /titre|title/.test(q)
      ? 'titleContains'
      : /description/.test(q)
        ? 'descriptionContains'
        : /h1/.test(q)
          ? 'h1Contains'
          : /url/.test(q)
            ? 'urlContains'
            : 'text'
    query[target] = term[1].trim()
    q = q.replace(normalize(term[0]), ' ')
    parts.push('« ' + query[target] + ' »')
  }
  const top =
    q.match(/\btop\s*(\d{1,3})\b/) ??
    q.match(/\bles\s+(\d{1,2})\s+(?=(?:pages|url|plus|moins|premier))/)
  if (top) q = q.replace(top[0], ' ')
  q = q
    .replace(/superieure?s? a/g, 'plus de')
    .replace(/inferieure?s? a/g, 'moins de')
    .replace(
      /profondeur\s*(?:de\s+)?(plus de|moins de|au moins|au plus|>=|<=|>|<|=|a)?\s*(\d+)\b/,
      (match, op, value) => (op && op !== '=' ? op + ' ' : '') + value + ' clics',
    )
  if (few) q = withoutFewLinks(q)
  q = numeric(q, query, parts)
  if (
    /le plus de liens entrants|plus (?:(?:re)?liees|maillees)|plus de liens? internes? entrants?/.test(
      q,
    )
  ) {
    query.orderBy = 'incoming'
    query.direction = 'desc'
    parts.push('plus de liens entrants')
  } else if (few || /le moins de liens entrants|moins (?:(?:re)?liees|maillees)/.test(q)) {
    query.orderBy = 'incoming'
    parts.push('moins de liens entrants')
  } else if (/le plus de liens sortants/.test(q)) {
    query.orderBy = 'outgoing'
    query.direction = 'desc'
    parts.push('plus de liens sortants')
  } else if (/plus profond/.test(q)) {
    query.orderBy = 'depth'
    query.direction = 'desc'
    parts.push('plus grande profondeur')
  } else if (/sans (?:aucun )?lien entrant|aucun lien entrant/.test(q)) {
    query.maxIncoming = 0
    query.htmlOnly = true
    parts.push('sans lien entrant observé')
  }
  const link = q.match(
    /\b(?:sources?|point\w* vers|renvoi\w* vers|liens?)\b[^0-9]{0,40}\b([1-5]\d\d)\b/,
  )
  if (link) {
    if (link[1] === '404') terms.push('incoming404')
    else {
      query.linksToStatus = [Number(link[1])]
      parts.push('liens vers HTTP ' + link[1])
    }
    q = q.replace(link[0], ' ')
  } else if (/liens? (?:casses?|morts?|brises?)/.test(q)) terms.push('incoming')
  const codes = [...new Set(Array.from(q.matchAll(/\b([1-5]\d\d)\b/g), (m) => Number(m[1])))]
  if (codes.length) {
    query.status = codes
    parts.push('HTTP ' + codes.join(' ou '))
  }
  const families = [...new Set(q.match(/\b[1-5]xx\b/g))]
  if (families.length) {
    query.status = [
      ...codes,
      ...families.flatMap((f) => Array.from({ length: 100 }, (_, i) => Number(f[0]) * 100 + i)),
    ]
    parts.push('HTTP ' + families.join(' ou '))
  }
  if (/no[ -]?index/.test(q)) {
    if (/sans no[ -]?index|hors no[ -]?index/.test(q)) {
      query.exclude = ['noindex']
      query.htmlOnly = true
      parts.push('sans directive noindex')
    } else terms.push('noindex')
  }
  if (/robots|bloqu/.test(q)) terms.push('robots')
  if (/reseau|echecs?/.test(q)) terms.push('failed')
  if (/erreurs? (?:http|serveur)|en erreur/.test(q) && !codes.length && !families.length)
    terms.push('broken')
  const missing = /\b(?:sans|manquant|absen|manque|ni|vide|pas de|aucun)\w*/.test(q)
  function field(key: 'title' | 'description' | 'h1' | 'canonical', pattern: string, label: string) {
    if (!new RegExp(pattern).test(q)) return
    // Dans « sans description avec un titre », les deux champs n'ont pas la même polarité.
    const present = new RegExp(
      '(?:avec|ayant|qui ont) (?:un |une |des )?(?:' + pattern + ')(?!s? (?:manquant|absent|vide))',
    )
    if (present.test(q)) {
      query.exclude = [...(query.exclude ?? []), key]
      query.htmlOnly = true
      parts.push('avec ' + label)
    } else if (missing) terms.push(key)
  }
  if (/(?:titre|title)/.test(q) && /dupli|doublon|identiqu/.test(q)) terms.push('duplicate')
  else if (
    !query.titleContains &&
    query.minTitleLength === undefined &&
    query.maxTitleLength === undefined
  )
    field('title', 'titre|title', 'titre')
  if (
    !query.descriptionContains &&
    query.minDescriptionLength === undefined &&
    query.maxDescriptionLength === undefined
  )
    field('description', '(?:meta[- ]?)?description', 'description')
  if (/(?:plusieurs|multiples?) h1|h1 multiples?/.test(q)) terms.push('multipleH1')
  else if (!query.h1Contains) field('h1', 'h1', 'H1')
  if (/canon/.test(q) && /differ|autre/.test(q)) terms.push('otherCanonical')
  else field('canonical', 'canonique|canonical', 'canonique')
  if (/boucle/.test(q)) terms.push('loop')
  else if (/redir/.test(q) && !codes.length) terms.push('redirects')
  if (/(?:contenu|texte).*(?:dupli|identiq)|doublons? de contenu/.test(q))
    terms.push('duplicateContent')
  if (/orphelin/.test(q)) terms.push('orphan')
  else if (/sitemap/.test(q)) {
    if (/(?:hors|absentes?|manquantes?|sans) (?:du |le )?sitemap/.test(q)) terms.push('outsideSitemap')
    else {
      query.inSitemap = true
      parts.push('dans le sitemap')
    }
  }
  if (address) {
    // « Les pages de /blog » sont celles d’un dossier. « /blog manque de liens face aux autres pages » nomme une page.
    const before = normalize(raw.slice(0, address.index))
    const prefix =
      /dans|sous|commenc|dossier|prefixe/.test(q) ||
      (few && /\b(?:pages|urls)\b(?!.*\b(?:a|avec|vers)[\s«"'(]*$)/.test(before))
    if (
      !prefix &&
      (few ||
        (!terms.length && !parts.length) ||
        /point\w* vers|liens?|source|fiche|analys|diagnostic/.test(q))
    )
      return direct(createQuery(data, true), address[1], q)
    // La personne peut citer l’adresse du serveur. Les pages portent celle du site.
    const { origin } = new URL(data.seed)
    const given = URL.parse(address[1], data.seed)
    const url = given && mapping(origin, data.server).home(given)
    if (url?.origin !== origin) return direct(createQuery(data, true), address[1], q)
    query.pathPrefix = url.pathname
    parts.push('chemin ' + url.pathname)
  }
  if (terms.length) {
    const disjunction = /\bou\b/.test(q) && codes.length < 2
    if (disjunction) query.anyFilters = terms
    else query.filters = terms
    parts.push(terms.map((k) => queryLabels[k]).join(disjunction ? ' ou ' : ' et '))
  }
  const special = terms.some((key) => ['multipleH1', 'otherCanonical'].includes(key))
  if (
    !parts.length ||
    (!top &&
      !special &&
      parts.length === 1 &&
      terms.length < 2 &&
      !address &&
      !query.orderBy &&
      (terms.length === 1 || query.inSitemap || (codes.length === 1 && codes[0] === 404)))
  )
    return
  // Sans autre critère, l’écran des liens à ajouter répond mieux qu’un classement de tout le site.
  if (few && !top && !Object.keys(query).some((key) => key !== 'orderBy')) return
  const index = createQuery(data, true)
  const limit = top ? Math.max(1, Number(top[1])) : undefined
  let matches: Page[]
  try {
    matches = index.select(query)
  } catch (e) {
    return { text: (e as Error).message, urls: [], label: 'Données indisponibles' }
  }
  const pages = matches.slice(0, limit)
  const urls = pages.map((p) => p.url)
  const label = parts.join(' · ')
  const counts =
    limit && limit < matches.length ? urls.length + ' URL sur ' + matches.length : urls.length + ' URL'
  const note = index.partial ? ' Le crawl est partiel.' : ''
  const sample = pages[0]
  const examples = sample
    ? pages
        .slice(0, 3)
        .map((p) => new URL(p.url).pathname)
        .join(', ')
    : ''
  const first = sample ? index.detail(sample.url) : undefined
  const recommendation = first?.findings.find((f) => terms.includes(f.code))?.recommendation
  const ranked = first && query.orderBy ? first.page[query.orderBy] : null
  const message = [
    label + ' · ' + counts + '.',
    examples ? examples + '.' : '',
    ranked !== null ? 'Première valeur du classement · ' + ranked + '.' : '',
    recommendation,
  ]
  return { text: message.filter(Boolean).join(' ') + note, urls, label }
}
