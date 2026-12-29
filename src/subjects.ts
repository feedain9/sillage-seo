// Mots qui désignent chaque page, d’après son H1, son titre, son adresse et ses recherches Google. Ils servent à
// retrouver les textes qui parlent d’elle.
import { extended, gather, locate } from './addresses.ts'
import type { GoogleReport } from './google-types.ts'
import { alphabet, code, passages, stem, visible, type Word } from './prose.ts'
import { gone, html } from './technical-record.ts'
import type { Page } from './types.ts'

/** Part du sens d’un titre qu’une mention doit reprendre, selon la rareté de ses mots. */
const enough = 0.6
/** Avance qu’une page doit avoir sur une autre pour qu’un titre incomplet la désigne. */
const margin = 0.15
/** Un texte présent sur autant de pages vient du gabarit du site. */
const template = 4
/** Caractères lus dans un titre. Au-delà, personne ne le cite et un site hostile ferait durer le calcul. */
const longest = 500

/** Dernière partie d’un chemin, sans son extension ni un long numéro. */
function slug(path: string) {
  let last = path.split('/').findLast(Boolean) ?? ''
  try {
    last = decodeURIComponent(last)
  } catch {
    // Mal encodée, elle se lit telle quelle.
  }
  return last
    .replace(/\.[a-z]{3,5}$/i, '')
    .replace(/[-_+.]+/g, ' ')
    .replace(/(?<!\S)\d{5,}(?!\S)/g, '')
}

type Subject = { text: string; words: Word[]; codes: string[] }
/** Numéro de chapitre, comme « 3.2. », « F.12. » ou « Annexe B : ». */
const numbered =
  /^\s*(?:(\p{L}+)\s+(?:\d{1,3}(?:\.\d+)*|[IVXLC]+|\p{Lu})\s*[.):–—-]|(?:\p{Lu}\.)?\d{1,3}(?:\.\d+)*[.)])\s+/u
/** Seuls ces mots annoncent un numéro. « iPhone 15 : prix et avis » parle bien de l’iPhone 15. */
const chapters = new Set(
  'annexe chapitre épisode étape leçon partie section annex appendix chapter lesson part step abschnitt anhang kapitel lektion schritt teil anexo apéndice capítulo episodio lección parte paso sección allegato appendice capitolo lezione passo sezione apêndice lição seção'
    .split(' ')
    .map(stem),
)
/** Numéro d’une page de liste, à la fin d’un titre. */
const paging =
  /(?<![\p{L}\p{N}])(?:page|p[aá]gina|seite)\s+\d+(?:\s*(?:\/|sur|of|de|von|di)\s*\d+)?[\s)]*$/iu
function subject(raw: string): Subject {
  const text = visible(raw)
    .replace(paging, '')
    .replace(numbered, (start, word?: string) => (!word || chapters.has(stem(word)) ? '' : start))
  const words = [...passages(text)].flat()
  return { text, words, codes: words.map(({ term }) => code(term)) }
}
const key = ({ codes }: Subject) => codes.join('')
/** H1 d’une page, et chaque partie de son titre. */
type Names = { heading: Subject; titles: Map<string, Subject> }
function names({ h1, title }: Page): Names {
  const heading = h1.find((text) => text.trim()) ?? ''
  const parts = title
    .slice(0, longest)
    .split(/\s+[|–—·•»:/-]+\s+|\|/u)
    .map(subject)
    .filter(({ codes }) => codes.length)
  return {
    heading: subject(heading.slice(0, longest)),
    titles: new Map(parts.map((part) => [key(part), part])),
  }
}
/** Tous les titres de la seconde sont déjà ceux de la première. */
const alike = (first: Names, second: Names) =>
  key(first.heading) === key(second.heading) &&
  [...second.titles.keys()].every((part) => first.titles.has(part))
/** Un mot seul est trop vague. Au-delà de douze, personne ne cite un titre. */
const citable = ({ words }: Subject) => words.length > 1 && words.length <= 12

/** Toutes les façons de garder au moins deux mots, dans l’ordre. Un long titre ne se coupe qu’à ses deux bouts. */
const choices = new Map<number, number[][]>()
function chosen(size: number) {
  let found = choices.get(size)
  if (found) return found
  found = []
  if (size > 8)
    for (let from = 0; from < size; from++)
      for (let to = from + 2; to <= size; to++)
        found.push(Array.from({ length: to - from }, (_, i) => from + i))
  else
    for (let mask = 3; mask < 1 << size; mask++) {
      const kept = Array.from({ length: size }, (_, i) => i).filter((i) => mask & (1 << i))
      if (kept.length > 1) found.push(kept)
    }
  choices.set(size, found)
  return found
}

/** Mots cités, écrits comme dans le titre. Aucune ponctuation n’en sort, ce texte vient du site. */
function phrase({ text, words }: Subject, kept: number[]) {
  let out = ''
  let end = -1
  for (const i of kept) {
    const gap = end < 0 ? '' : text.slice(end, words[i].start)
    const joined = words[i - 1]?.end === end && /^[\s\p{L}\p{N}\p{M}'’-]*$/u.test(gap)
    out +=
      (end < 0 ? '' : joined ? gap.replace(/\s+/gu, ' ') : ' ') +
      text.slice(words[i].start, words[i].end)
    end = words[i].end
  }
  return out
}

/** Langue de chaque page. La région ne compte que si le site en a plusieurs pour cette langue. */
function languages(pages: Page[], seed: string) {
  const tag = (page?: Page) => (page?.technical?.lang ?? '').toLowerCase()
  const usual = tag(pages.find(({ url }) => url === seed))
  const regions = new Map<string, Set<string>>()
  const tags = pages.map((page) => (tag(page) || usual).split('-'))
  for (const [language, region] of tags)
    if (region) regions.set(language, (regions.get(language) ?? new Set()).add(region))
  return tags.map(([language, region = '']) =>
    (regions.get(language)?.size ?? 0) > 1 ? language + '-' + region : language,
  )
}

const digits = new Uint8Array(128)
for (const [i, letter] of [...alphabet].entries()) digits[letter.charCodeAt(0)] = i
/** Mot d’un relevé, en nombre. Zéro reste libre pour séparer deux passages. */
const numberAt = (prose: string, at: number) =>
  1 +
  ((digits[prose.charCodeAt(at)] << 18) |
    (digits[prose.charCodeAt(at + 1)] << 12) |
    (digits[prose.charCodeAt(at + 2)] << 6) |
    digits[prose.charCodeAt(at + 3)])

/** Un comptage par page. Un mot ou un passage répété dans la même page n’y compte qu’une fois. */
function tally() {
  const counts = new Map<number, number>()
  const last = new Map<number, number>()
  return {
    counts,
    add(key: number, page: number) {
      if (last.get(key) === page) return
      last.set(key, page)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
  }
}

/** Page que ces mots désignent, et ce qu’en reprend la meilleure des autres. */
type Claim = { page: number; share: number; words: string; rival: number }
const exactly = ({ share, rival }: Claim) => share === 1 && rival < 1
const clear = (claim: Claim) => exactly(claim) || claim.share - claim.rival >= margin

/** Sujets connus dans une langue. */
function book() {
  const claims = new Map<string, Claim>()
  /** Longueur du plus long sujet qui commence par ces deux mots. */
  const starts = new Map<string, number>()
  // Presque aucune suite de deux mots n’ouvre un sujet. Ce filtre l’écarte sans chercher plus loin.
  const known = new Uint8Array(1 << 18)
  const slot = (a: number, b: number) => (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b)) >>> 11
  return {
    claims,
    write(codes: string[], claim: Claim) {
      const key = codes.join('')
      const start = key.slice(0, 8)
      const place = slot(numberAt(key, 0), numberAt(key, 4))
      known[place >> 3] |= 1 << (place & 7)
      starts.set(start, Math.max(starts.get(start) ?? 0, codes.length))
      claims.set(key, claim)
    },
    /** Sujets cités entre ces deux positions. Le plus précis l’emporte sur ceux qu’il contient. */
    *read(prose: string, from: number, to: number) {
      let next = numberAt(prose, from)
      for (let at = from; at + 8 <= to;) {
        const word = next
        next = numberAt(prose, at + 4)
        const place = slot(word, next)
        let size = 0
        if (known[place >> 3] & (1 << (place & 7))) {
          size = Math.min(4 * (starts.get(prose.slice(at, at + 8)) ?? 0), to - at)
          while (size >= 8 && !claims.has(prose.slice(at, at + size))) size -= 4
          if (size >= 8) yield claims.get(prose.slice(at, at + size))!
        }
        at += size < 8 ? 4 : size
        if (size >= 8 && at < to) next = numberAt(prose, at)
      }
    },
  }
}

/** Chaque passage d’un relevé, avec une empreinte de son contenu. */
function* spans(prose: string) {
  for (let from = 0; from < prose.length;) {
    let to = prose.indexOf('.', from)
    if (to < 0) to = prose.length
    let sum = 0
    for (let at = from; at < to; at += 4) sum = Math.imul(sum ^ numberAt(prose, at), 0x01000193) >>> 0
    // Un entier de 31 bits reste rapide à chercher, dans la fenêtre aussi.
    yield { from, to, sum: sum >>> 1 }
    from = to + 1
  }
}

/**
 * Pages citées par chaque texte. nodes désigne celles qui peuvent figurer dans un index, texts celles dont
 * l’audit garde les mots. original donne la page dont une autre n’est qu’une suite, un tri ou un doublon,
 * et hidden celles qu’une adresse hors de l’index montre peut-être. homes réunit les accueils, qui
 * n’attendent pas de liens de plus.
 */
export function subjects(
  { pages, seed }: { pages: Page[]; seed: string },
  nodes: number[],
  texts: number[],
  report?: GoogleReport,
) {
  const at = new Map(nodes.map((i) => [i, locate(pages[i])]))
  const named = new Map(nodes.map((i) => [i, names(pages[i])]))
  const known = gather(pages, at, (a, b) => alike(named.get(a)!, named.get(b)!))
  const original = (i: number) => known.original.get(i)!
  const homes = new Set(nodes.filter((i) => at.get(original(i))!.home))
  function hidden(url: string, page?: Page) {
    // Une page disparue ne montre rien, un PDF ou une image non plus.
    if (page && !page.error && (gone.has(page.status ?? 0) || (page.status === 200 && !html(page))))
      return []
    const near = known.around(locate(page ?? { url }))
    if (!page || !html(page)) return near.map(original)
    const own = names(page)
    return near.filter((i) => alike(named.get(i)!, own)).map(original)
  }

  // Le nom du site revient d’un titre à l’autre. Il ne désigne aucune page.
  const distinct = [...known.original.keys()].filter((i) => original(i) === i)
  const owners = new Map<string, number>()
  for (const i of distinct)
    for (const part of named.get(i)!.titles.keys()) owners.set(part, (owners.get(part) ?? 0) + 1)
  const found = new Map<number, { text: Subject; exact: boolean }[]>()
  for (const i of distinct) {
    if (homes.has(i)) continue
    const { heading, titles } = named.get(i)!
    const path = subject(slug(at.get(i)!.path))
    // La partie du titre qui ressemble le plus au H1 et à l’adresse, sinon la première.
    const near = new Set([...heading.codes, ...path.codes])
    const common = ({ codes }: Subject) => codes.filter((word) => near.has(word)).length / codes.length
    const [own] = [...titles.values()]
      .filter((part) => citable(part) && owners.get(key(part)) === 1)
      .sort((a, b) => common(b) - common(a))
    found.set(
      i,
      [
        { text: heading, exact: true },
        { text: own, exact: true },
        { text: path, exact: false },
      ].filter(({ text }) => text && citable(text)),
    )
  }

  // Un mot présent sur presque toutes les pages ne distingue rien. Un passage répété vient du gabarit.
  const wanted = new Map<number, number>()
  const numberOf = (word: string) => numberAt(word, 0)
  for (const list of found.values())
    for (const word of new Set(list.flatMap(({ text }) => text.codes.map(numberOf))))
      wanted.set(word, (wanted.get(word) ?? 0) + 1)
  const spread = tally()
  const repeated = tally()
  // Les adresses d’une même page se suivent, et n’y comptent que pour une.
  for (const i of texts.toSorted((a, b) => original(a) - original(b))) {
    const page = original(i)
    const prose = pages[i].prose!
    for (const { from, to, sum } of spans(prose)) {
      repeated.add(sum, page)
      for (let at = from; at < to; at += 4) {
        const word = numberAt(prose, at)
        if (wanted.has(word)) spread.add(word, page)
      }
    }
  }
  const counted = new Set(texts.map(original)).size
  const weight = (word: string) =>
    Math.log((counted + 2) / ((spread.counts.get(numberOf(word)) ?? 0) + 1))
  /** Poids sous lequel des mots sont trop courants pour désigner une page à eux seuls. */
  const least = 0.4 * Math.log(counted + 2)

  const tongues = languages(pages, seed)
  const books = new Map<string, ReturnType<typeof book>>()
  function bookOf(page: number) {
    const tongue = tongues[page]
    if (!books.has(tongue)) books.set(tongue, book())
    return books.get(tongue)!
  }
  function claim(page: number, text: Subject, kept: number[], share: number) {
    const codes = kept.map((n) => text.codes[n])
    const { claims, write } = bookOf(page)
    const old = claims.get(codes.join(''))
    const next = () => ({ page, share, words: phrase(text, kept), rival: 0 })
    if (!old) return write(codes, next())
    if (extended(at.get(old.page)!, at.get(page)!)) {
      // Un tri sous un titre à lui reprend les mots de sa liste. Le lien va à la plus simple des adresses.
      if (share > old.share) Object.assign(old, { ...next(), page: old.page, rival: old.rival })
    } else if (share > old.share) Object.assign(old, { ...next(), rival: old.share })
    else old.rival = Math.max(old.rival, share)
  }
  for (const [i, list] of found)
    for (const { text, exact } of list) {
      const weights = text.codes.map(weight)
      const total = weights.reduce((sum, value) => sum + value)
      const own = text.codes.map((word) => wanted.get(numberOf(word)) === 1)
      const numbers = text.words.flatMap(({ term }, n) => (/^\p{N}+$/u.test(term) ? [n] : []))
      for (const kept of chosen(text.words.length)) {
        const sense = kept.reduce((sum, n) => sum + weights[n], 0)
        const whole = kept.length === weights.length
        if (
          // Un titre incomplet doit garder un mot qu’aucun autre n’emploie. « Lampe de bureau » va à toutes.
          (!whole && (sense < enough * total || !kept.some((n) => own[n]))) ||
          (!(whole && exact) && sense < least) ||
          // « iPhone 15 » n’est ni un iPhone ni un 15.
          numbers.length === kept.length ||
          !numbers.every((n) => kept.includes(n))
        )
          continue
        claim(i, text, kept, whole ? 1 : sense / total)
      }
    }
  // Une recherche désigne la page que Google montre le plus. Le titre exact d’une autre l’emporte.
  const searches = (report?.queries ?? [])
    .filter(({ page, impressions }) => impressions >= 10 && at.has(page))
    .toSorted((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.page - b.page)
  const asked = new Set<string>()
  for (const { page, query } of searches) {
    if (asked.has(query)) continue
    asked.add(query)
    const text = subject(query)
    const { claims, write } = bookOf(page)
    const old = claims.get(text.codes.join(''))
    if (!citable(text) || (old && exactly(old))) continue
    const words = phrase(text, [...text.codes.keys()])
    write(text.codes, { page: original(page), share: 1, words, rival: 0 })
  }

  /** Pages dont ce texte cite le sujet, une fois par mention. */
  function* mentions(i: number): Generator<Pick<Claim, 'page' | 'words'>> {
    const prose = pages[i].prose!
    const { read } = bookOf(i)
    for (const { from, to, sum } of spans(prose))
      if (repeated.counts.get(sum)! < template)
        for (const claim of read(prose, from, to)) if (clear(claim)) yield claim
  }
  return { original, hidden, homes, mentions }
}
