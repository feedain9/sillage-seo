// Adresses d’une même page · la suite d’une liste, un tri, un fichier d’index ou un paramètre de suivi.
import type { Page } from './types.ts'

export type Address = {
  /** Chemin, sans barre finale, fichier d’index ni numéro de page. */
  path: string
  /** Ce qui s’y ajoute, comme « id=12 » ou « /page/2 ». */
  params: string[]
  /** Accueil du site ou de l’une de ses langues, comme « /en » ou « /?lang=en ». */
  home: boolean
}

/** Au-delà, les paramètres ne se comparent qu’en bloc. Un site peut en écrire des centaines. */
const most = 12
/**
 * Jusque-là, toutes leurs combinaisons sont essayées. Elles doublent à chaque paramètre. Au-delà, seules
 * celles où un ou deux manquent le sont.
 */
const combined = 6

export function locate({ url, technical }: Pick<Page, 'url' | 'technical'>): Address {
  const { pathname, search, searchParams } = new URL(url)
  const whole = pathname.replace(/\/(?:(?:index|default)\.\w+)?$/i, '')
  const path = whole.replace(/\/page\/\d+$/, '')
  const sequel = whole.slice(path.length)
  const tag = technical?.lang.toLowerCase() ?? ''
  const language = (part: string) =>
    !!part && [tag, tag.split('-')[0]].includes(part.replace('_', '-').toLowerCase())
  const pairs = [...searchParams]
  const params = pairs.length > most ? [search] : pairs.map((pair) => pair.join('='))
  return {
    path,
    params: [...params, ...(sequel ? [sequel] : [])].sort(),
    home:
      !sequel &&
      (!path || language(path.replaceAll('/', ''))) &&
      pairs.every(([name, value]) => language(value || name)),
  }
}

/** b ne fait qu’ajouter des paramètres à a. */
export const extended = (a: Address, b: Address) =>
  a.path === b.path && a.params.every((param) => b.params.includes(param))

/** Façons de garder une partie des paramètres, la plus courte d’abord. Chaque bit en garde un. */
function shorter(params: string[]) {
  const all = (1 << params.length) - 1
  const kept =
    params.length > combined
      ? [
          0,
          all,
          ...params.flatMap((_, i) => params.slice(i).map((_, n) => all & ~(1 << i) & ~(1 << (i + n)))),
        ]
      : Array.from({ length: all + 1 }, (_, bits) => bits)
  return kept
    .map((bits) => params.filter((_, i) => bits & (1 << i)))
    .sort((a, b) => a.length - b.length)
}

/**
 * Réunit les adresses d’une même page, la plus simple d’abord. alike dit si la seconde n’apporte aucun titre
 * de plus que la première. Sans cela, « /?p=12 » et « /?p=13 » passeraient pour l’accueil.
 */
export function gather(
  pages: Page[],
  at: Map<number, Address>,
  alike: (first: number, second: number) => boolean,
) {
  const simplest = [...at.keys()].sort((a, b) => {
    const [one, two] = [pages[a].url, pages[b].url]
    const longer = at.get(a)!.params.length - at.get(b)!.params.length || one.length - two.length
    return longer || (one < two ? -1 : 1)
  })
  /** Pages d’un même chemin, par paramètres. */
  const known = new Map<string, Map<string, number>>()
  const written = (params: string[]) => params.join('\n')
  /** Pages dont cette adresse ne fait qu’ajouter des paramètres, la plus simple d’abord. */
  function around(address: Address) {
    const near = known.get(address.path)
    if (!near) return []
    // Un chemin a peu de pages, ou des milliers comme « /index.php?id=12 ». On prend le plus court.
    return near.size <= 1 << Math.min(address.params.length, combined)
      ? [...near.values()].filter((page) => extended(at.get(page)!, address))
      : shorter(address.params).flatMap((kept) => near.get(written(kept)) ?? [])
  }
  /** Page que chaque adresse représente. */
  const original = new Map<number, number>()
  for (const i of simplest) {
    const address = at.get(i)!
    const first = around(address).find((page) => alike(page, i))
    original.set(i, first === undefined ? i : original.get(first)!)
    if (!known.has(address.path)) known.set(address.path, new Map())
    const near = known.get(address.path)!
    if (!near.has(written(address.params))) near.set(written(address.params), i)
  }
  return { original, around }
}
