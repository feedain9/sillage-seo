// Où un lien interne manque · les pages qui citent le sujet d’une autre sans la lier, et celles que le site
// relie peu alors que Google les montre beaucoup. Un audit garde les mots des textes sous forme d’empreintes.
// Les mots affichés viennent donc toujours de la page à relier, jamais du texte qui la cite.
import { shortened } from './exports.ts'
import type { GoogleReport } from './google-types.ts'
import { graphIndex } from './insights.ts'
import { subjects } from './subjects.ts'
import { indexable, isRedirect, type Graph } from './technical-record.ts'
import { asPublished } from './technical-server.ts'
import { cited, ticket, type TicketSource } from './ticket.ts'
import { designates, type Target } from './triage.ts'
import type { Crawl } from './types.ts'

/** Code de ces idées dans le tri d’un site. Aucun contrôle de l’audit ne le porte. */
export const ideaCode = 'link_idea'
export const ideaTitle = 'Lien à ajouter'
/** Page qui cite le sujet d’une autre sans la lier. */
export type LinkIdea = { url: string; words: string; times: number }
export type LinkTarget = {
  url: string
  /** Pages qui lui font un lien, comme dans le maillage. */
  incoming: number
  /** Place parmi les pages classées, selon les liens suivis qu’elle reçoit et la place de leurs sources. */
  rank: number
  /** Autres pages à la même place. */
  tied: number
  /** Mesures Google. Absentes sans Search Console, ou si Google n’a pas montré la page. */
  impressions?: number
  clicks?: number
  position?: number
  /**
   * Parmi le quart des pages les plus vues sur Google, et dans la moitié la moins bien reliée du site. Une page
   * que la moitié des autres lient ne l’est jamais.
   */
  priority: boolean
  /** Les pages les mieux reliées d’abord. */
  ideas: LinkIdea[]
}
export type Linking = {
  /** Pages prioritaires, puis celles qu’une autre pourrait lier. */
  targets: LinkTarget[]
  /** Pages qui peuvent figurer dans un index. */
  ranked: number
  /** Parmi elles, celles dont l’audit ne garde pas les mots. */
  unread: number
  /** Celles dont l’audit ne connaît pas tous les liens. Un lien y existe peut-être déjà. */
  unsure: number
  /** Les mesures de Search Console ont servi. */
  measured: boolean
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Page où mène un lien, une fois les redirections puis la canonique suivies. */
function destinations({ pages }: Graph) {
  const known = new Map<string, string>()
  return (start: string) => {
    if (!known.has(start)) {
      let url = start
      for (let hops = 0; hops < 10; hops++) {
        const page = pages.get(url)
        const next = page && (isRedirect(page) ? page.redirect : page.canonical)
        if (!next || next === url) break
        url = next
      }
      known.set(start, url)
    }
    return known.get(start)!
  }
}

type Place = Pick<LinkTarget, 'rank' | 'tied'>
/** Place de chaque valeur, la plus grande d’abord. Les ex æquo la partagent. */
function placed(values: number[]): Place[] {
  const first = new Map<number, number>()
  const same = new Map<number, number>()
  for (const [i, value] of values.toSorted((a, b) => b - a).entries()) {
    if (!first.has(value)) first.set(value, i + 1)
    same.set(value, (same.get(value) ?? 0) + 1)
  }
  return values.map((value) => ({ rank: first.get(value)!, tied: same.get(value)! - 1 }))
}
/** Des ex æquo occupent plusieurs places à la suite. Celle du milieu dit de quel côté du classement ils sont. */
const middle = ({ rank, tied }: Place) => rank + tied / 2

/**
 * Place de chaque page, sur le principe de PageRank. Une page transmet 85 % de son poids à celles qu’elle lie,
 * à parts égales. Le reste se partage entre toutes.
 */
function ranking(links: number[][]) {
  const total = links.length
  let weights = new Float64Array(total).fill(1 / total)
  for (let round = 0; round < 50; round++) {
    const next = new Float64Array(total)
    let shared = 0
    for (const [i, targets] of links.entries()) {
      if (!targets.length) shared += weights[i]
      for (const target of targets) next[target] += weights[i] / targets.length
    }
    weights = next.map((weight) => (0.15 + 0.85 * (weight * total + shared)) / total)
  }
  // L’ordre des additions change les dernières décimales. Deux pages reliées pareil gardent la même place.
  return placed(Array.from(weights, (weight) => Math.round(weight * total * 1e6)))
}

export function linking(audit: Crawl, report?: GoogleReport): Linking {
  const data = asPublished(audit)
  const graph = graphIndex(data)
  const { pages } = data
  const arrive = destinations(graph)
  const nodes = [...pages.keys()].filter((i) => indexable(pages[i]))
  const order = new Map(nodes.map((i, n) => [pages[i].url, n]))
  const closed = nodes.map((i) => !!pages[i].technical?.nofollow || !!pages[i].http?.nofollow)
  const links = nodes.map((i, n) => {
    if (closed[n]) return []
    const nofollow = new Set(pages[i].technical?.nofollowLinks)
    const followed = pages[i].links.filter((_, position) => !nofollow.has(position))
    const targets = new Set(followed.map((link) => order.get(arrive(link))))
    return [...targets].filter((target) => target !== undefined && target !== n) as number[]
  })
  const places = ranking(links)
  const place = (i: number) => places[order.get(pages[i].url)!]
  const texts = nodes.filter((i) => pages[i].prose !== undefined)
  const { original, hidden, homes, mentions } = subjects(data, nodes, texts, report)

  const received = new Uint32Array(nodes.length)
  for (const targets of links) for (const target of targets) received[target]++
  /** Dans la moitié la moins bien reliée du site. Un menu complet met tout le monde à la même place, ou presque. */
  const weak = nodes.map(
    (_, n) => middle(places[n]) > (nodes.length + 1) / 2 && received[n] * 2 < nodes.length,
  )
  const shown = (i: number) => report?.rows[i]?.impressions ?? 0
  const seen = nodes.filter(shown)
  const views = placed(seen.map(shown))
  /** Dans le quart le plus vu. Des ex æquo à cheval sur sa limite comptent aussi, s’ils ne sont pas trop nombreux. */
  const popular = ({ rank, tied }: Place) =>
    rank <= Math.ceil(seen.length / 4) && rank + tied <= Math.ceil(seen.length / 2)
  /** Une suite de liste ou un tri n’est pas une page à relier, même très vus. */
  const priorities = new Set(
    seen.filter(
      (i, n) =>
        popular(views[n]) && weak[order.get(pages[i].url)!] && original(i) === i && !homes.has(i),
    ),
  )
  const { origin } = new URL(data.seed)
  const reached = new Map<string, number[]>()
  /** Pages que relie un lien. Un lien vers une suite, un tri ou un doublon y mène aussi, même hors de l’index. */
  function reach(link: string) {
    if (!reached.has(link)) {
      const url = arrive(link)
      const n = order.get(url)
      if (n !== undefined) reached.set(link, [original(nodes[n])])
      else reached.set(link, URL.parse(url)?.origin === origin ? hidden(url, graph.pages.get(url)) : [])
    }
    return reached.get(link)!
  }
  const targets = new Map<number, LinkTarget>()
  function target(i: number) {
    const { url } = pages[i]
    const { impressions, clicks, position } = report?.rows[i] ?? {}
    if (!targets.has(i))
      targets.set(i, {
        url,
        incoming: graph.incoming.get(url)?.filter((from) => from !== url).length ?? 0,
        ...place(i),
        ...(impressions ? { impressions, clicks, position } : {}),
        priority: priorities.has(i),
        ideas: [],
      })
    return targets.get(i)!
  }
  priorities.forEach(target)

  // Les pages les mieux reliées d’abord. Leur lien transmet davantage.
  const best = (a: number, b: number) =>
    place(a).rank - place(b).rank || byName(pages[a].url, pages[b].url)
  const sources = new Map<number, number[]>()
  for (const i of texts) {
    if (!sources.has(original(i))) sources.set(original(i), [])
    sources.get(original(i))!.push(i)
  }
  for (const source of [...sources.keys()].sort(best)) {
    const addresses = sources
      .get(source)!
      .sort((a, b) => Number(b === source) - Number(a === source) || best(a, b))
    let linked: Set<number> | undefined
    const found = new Map<number, LinkIdea>()
    for (const i of addresses) {
      const { url, linksTruncated } = pages[i]
      if (linksTruncated || closed[order.get(url)!]) continue
      for (const { page, words } of mentions(i)) {
        if (page === source || homes.has(page)) continue
        linked ??= new Set(addresses.flatMap((i) => pages[i].links.flatMap(reach)))
        if (linked.has(page)) continue
        const idea = found.get(page) ?? { url, words, times: 0 }
        // La suite d’une page ou son tri n’ajoute rien à ce que dit déjà une adresse plus simple.
        if (idea.url !== url) continue
        idea.times++
        if (words.length > idea.words.length) idea.words = words
        found.set(page, idea)
      }
    }
    for (const [page, idea] of found) target(page).ideas.push(idea)
  }
  const below = ({ url }: LinkTarget) => Number(weak[order.get(url)!])
  return {
    targets: [...targets.values()].sort(
      (a, b) =>
        Number(b.priority) - Number(a.priority) ||
        (b.impressions ?? 0) - (a.impressions ?? 0) ||
        below(b) - below(a) ||
        b.ideas.length - a.ideas.length ||
        b.rank - a.rank ||
        byName(a.url, b.url),
    ),
    ranked: nodes.length,
    unread: nodes.length - texts.length,
    unsure: texts.filter((i) => pages[i].linksTruncated).length,
    measured: !!report?.gsc,
  }
}

/** Dit si la personne ignore une idée, ou la page à relier quand url est la sienne. */
export function ignoredIdeas(ignored: Target[], origin: string) {
  const ignores = designates(ignored, origin)
  return (target: string, url = target) => !!ignores?.({ code: ideaCode, url, target })
}
/** Idées que la personne n’a pas ignorées. Une page sans idée ne reste que si elle est prioritaire. */
export function sorted(linking: Linking, ignored: Target[], origin: string): Linking {
  const hidden = ignoredIdeas(ignored, origin)
  const targets = linking.targets.flatMap((target) => {
    if (hidden(target.url)) return []
    const ideas = target.ideas.filter(({ url }) => !hidden(target.url, url))
    return ideas.length || target.priority ? [{ ...target, ideas }] : []
  })
  return { ...linking, targets }
}

/** Ce que l’analyse ne sait pas, en phrases. */
export function linkNotes(
  { ranked, unread, unsure }: Pick<Linking, 'ranked' | 'unread' | 'unsure'>,
  { truncated }: Pick<Crawl, 'truncated'>,
) {
  const pages = (n: number, one: string, many: string) =>
    n > 1 ? `${n.toLocaleString('fr-FR')} pages ${many}` : `Une page ${one}`
  return [
    truncated && 'Crawl partiel. Les pages qui n’ont pas été lues ne comptent pas.',
    unread > 0 && unread === ranked
      ? 'Cet audit ne garde pas les mots des pages. Relance un crawl pour savoir lesquelles se citent.'
      : unread > 0 &&
        pages(unread, 'n’a pas gardé ses mots', 'n’ont pas gardé leurs mots') +
          '. Ce qu’on y cite reste inconnu.',
    unsure > 0 &&
      pages(unsure, 'a trop de liens', 'ont trop de liens') +
        ' pour que Sillage les connaisse tous. Rien n’y est proposé.',
  ].filter((note) => typeof note === 'string')
}

/** Pourquoi aucun lien n’est proposé. L’analyse est celle d’avant le tri de la personne. */
export function linkless({ targets, ranked, unread }: Linking) {
  if (!ranked) return 'Aucune page lue ne peut figurer dans un moteur de recherche.'
  if (targets.some(({ ideas }) => ideas.length))
    return 'Tu ignores toutes les idées trouvées dans cet audit.'
  if (unread === ranked)
    return 'Rien n’a pu être cherché. Relance un crawl, il gardera de quoi savoir quelles pages se citent.'
  return 'Aucune page lue ne cite le sujet d’une autre sans la lier.'
}

/** Les liens à ajouter vers une page, à confier à quelqu’un. */
export function linkTicket({ url, ideas }: LinkTarget, source: TicketSource) {
  return ticket(
    {
      rule: {
        title: 'Liens internes à ajouter',
        severity: 'notice',
        fix: `Dans chaque page ci-dessous, faire un lien vers ${cited(url)} depuis les mots cités.`,
      },
      proofs: ideas.map(({ url: from, words, times }) => ({
        url: from,
        target: url,
        evidence: `« ${words} »` + (times > 1 ? `, cité ${times} fois` : ''),
      })),
      goal: 'Ces liens ne doivent plus figurer dans « Liens à ajouter ».',
    },
    source,
  )
}

/** Toutes les idées, une par ligne, à coller dans un tableur. Les paramètres d’URL y sont masqués. */
export const linkTable = (targets: LinkTarget[]) =>
  [
    ['Page à relier', 'Page qui la cite', 'Mots', 'Fois', 'Liens entrants', 'Impressions Google'],
    ...targets.flatMap(({ url, incoming, impressions = '', ideas }) =>
      ideas.map((idea) => [
        shortened(url),
        shortened(idea.url),
        idea.words,
        idea.times,
        incoming,
        impressions,
      ]),
    ),
  ]
    .map((row) => row.join('\t'))
    .join('\n')
