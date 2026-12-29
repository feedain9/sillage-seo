// Adresses qu’une visite doit lire · liste d’URL, dossiers et paramètres ignorés. La fenêtre, la
// ligne de commande et les agents écrivent ces réglages de la même façon. Les moteurs ne reçoivent
// que des chemins du site.
import robotsParser from 'robots-parser'
import type { Crawl, Page, Scope } from './types.ts'
import { resolveUrl, typedUrl, type Home } from './urls.ts'

/** Réglages d’une visite. list porte les chemins à lire, dont l’audit ne garde que le nombre. */
export type ScopeOptions = Omit<Scope, 'list'> & { list?: string[] }
/** Texte saisi, une ligne par entrée, ou entrées déjà séparées. */
export type ScopeText = { [key in keyof Scope]?: string | readonly string[] }

export const maxList = 9999
/** Limite qui laisse lire une liste, car chaque adresse peut rediriger vers une autre. */
export const listLimit = (count: number) => Math.min(2 * (count + 1), maxList + 1)
const bounds = {
  list: { count: maxList, length: 4096 },
  only: { count: 100, length: 2000 },
  exclude: { count: 100, length: 2000 },
  ignore: { count: 100, length: 100 },
} as const satisfies Record<keyof Scope, unknown>
const keys = Object.keys(bounds) as (keyof Scope)[]

const shape = {
  list: /^\/[^\0-\x20#]*$/,
  only: /^[/*][^\0-\x20#]*$/,
  exclude: /^[/*][^\0-\x20#]*$/,
  ignore: /^(?:\*|[^\0-\x20*]+\*?)$/,
} as const satisfies Record<keyof Scope, RegExp>

/** Vrai pour une liste de chemins ou de noms sous la forme que les moteurs attendent. */
export function validEntries(key: keyof Scope, value: unknown): value is string[] {
  const { count, length } = bounds[key]
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= count &&
    value.every(
      (entry) => typeof entry === 'string' && entry.length <= length && shape[key].test(entry),
    )
  )
}

/** Réglages reçus par un moteur, toujours dans le même ordre pour se comparer à une reprise. */
export function scopeOptions(value: unknown): ScopeOptions | undefined {
  if (value === undefined) return
  const given = Object.entries(value && typeof value === 'object' ? value : { invalid: value })
  if (
    given.some(([key, entries]) => !keys.includes(key as never) || !validEntries(key as never, entries))
  )
    throw new Error('Réglages des pages à lire invalides.')
  const found = Object.fromEntries(given)
  const options = Object.fromEntries(keys.flatMap((key) => (found[key] ? [[key, found[key]]] : [])))
  return given.length ? options : undefined
}

/** Lignes remplies d’un texte saisi. */
export const entries = (text: string | readonly string[]) =>
  (typeof text === 'string' ? text.split(/[\r\n]+/) : text).map((line) => line.trim()).filter(Boolean)
const quoted = (line: string) => '« ' + (line.length > 80 ? line.slice(0, 80) + '…' : line) + ' »'
const hostIn = (raw = '') => URL.parse(typedUrl(raw))?.host

/**
 * Chemin d’une ligne saisie. Un hôte n’y est accepté que s’il est celui du site ou du serveur. Un motif
 * garde son étoile initiale, car *\/page/ désigne /page/2 comme /blog/page/2.
 */
function pathOf(line: string, hosts: Set<string | undefined>, folder: boolean) {
  const star = folder && line.startsWith('*')
  let path = star ? '/' + line : line
  if (!path.startsWith('/')) {
    const url = URL.parse(typedUrl(line))
    // blog/ désigne un dossier. page.html ou exemple.fr pourraient désigner un site.
    if (folder && /^[^.:?]+(?:\/|$)/.test(line)) path = '/' + line
    else if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password)
      throw new Error(
        `${quoted(line)} n’est pas une adresse. Écris une URL entière, ou un chemin qui commence par /.`,
      )
    else if (!hosts.has(url.host))
      throw new Error(
        `${quoted(line)} n’est pas sur ${[...hosts].find(Boolean) ?? 'le site à explorer'}. Retire cette ligne, ou change l’adresse du site.`,
      )
    else path = url.href.slice(url.origin.length)
  }
  const url = URL.parse('http://site.invalid' + path)
  if (!url) throw new Error(`${quoted(line)} n’est pas un chemin.`)
  url.hash = ''
  const found = url.href.slice(url.origin.length)
  return star ? found.replace(/^\/\*/, '*') : found
}

function parameter(line: string) {
  const name = line.replace(/^[?&]+/, '').replace(/=.*$/, '')
  if (!shape.ignore.test(name))
    throw new Error(
      `${quoted(line)} n’est pas un nom de paramètre. Une étoile se place à la fin, comme utm_*.`,
    )
  return name
}

const counted = {
  list: 'La liste compte plus de 9 999 adresses.',
  only: 'Plus de 100 dossiers à explorer.',
  exclude: 'Plus de 100 dossiers à exclure.',
  ignore: 'Plus de 100 paramètres à ignorer.',
} as const satisfies Record<keyof Scope, string>

/**
 * Lire ce que la personne ou l’agent a écrit. site et server sont les adresses saisies, dont l’hôte
 * est le seul accepté. Une erreur cite la ligne à corriger.
 */
export function readScope(text: ScopeText, site: string, server?: string): ScopeOptions | undefined {
  const hosts = new Set([hostIn(site), ...(server ? [hostIn(server)] : [])])
  const options: ScopeOptions = {}
  for (const key of keys) {
    const lines = entries(text[key] ?? '')
    const read =
      key === 'ignore'
        ? lines.flatMap((line) => line.split(/[\s,;]+/).filter(Boolean)).map(parameter)
        : lines.map((line) => pathOf(line, hosts, key !== 'list'))
    const found = [...new Set(read)]
    if (!found.length) continue
    if (found.length > bounds[key].count) throw new Error(counted[key])
    const long = found.find((entry) => entry.length > bounds[key].length)
    if (long) throw new Error(`${quoted(long)} est trop long.`)
    options[key] = found
  }
  return scopeOptions(options)
}

/** Adresses qu’un des motifs désigne, avec les règles de robots.txt. */
function covers(origin: string, patterns: string[]) {
  const rules = robotsParser(
    origin + '/robots.txt',
    ['User-agent: *', ...patterns.map((pattern) => 'Disallow: ' + pattern)].join('\n'),
  )
  return (url: string) => rules.isAllowed(url) === false
}

/** Adresses que les dossiers laissent dans la visite. Une exclusion l’emporte toujours. */
export function within({ only, exclude }: Pick<Scope, 'only' | 'exclude'>, origin: string) {
  const kept = only && covers(origin, only)
  const dropped = exclude && covers(origin, exclude)
  /** entry désigne la page de départ, ou celle où elle redirige. */
  return (url: string, entry = false) => (entry || !kept || kept(url)) && !dropped?.(url)
}

/**
 * Adresses lues en premier · la page de départ, puis celles de la liste que les dossiers gardent. home
 * écrit chacune comme la visite la lira.
 */
export function firstUrls(start: URL, scope: ScopeOptions = {}, limit: number, home: Home) {
  const { list = [], ...folders } = scope
  const kept = within(folders, start.origin)
  const given = list.flatMap((path) => resolveUrl(start.origin + path, undefined, home) ?? [])
  const found = given.filter((url) => url.origin === start.origin && kept(url.href))
  const first = [...new Set([start, ...found].map((url) => url.href))]
  if (first.length > limit)
    throw new Error(
      `La liste demande ${first.length} URL avec la page de départ. Augmente la limite, fixée à ${limit}.`,
    )
  return first
}

/** Retire d’une adresse les paramètres ignorés. Le reste garde son écriture. */
export function cleaner(ignore: string[] = []): Home {
  const names = new Set(ignore.filter((name) => !name.endsWith('*')))
  const starts = ignore.filter((name) => name.endsWith('*')).map((name) => name.slice(0, -1))
  if (!ignore.length) return (url) => url
  return (url) => {
    const parts = url.search.slice(1).split('&')
    const kept = parts.filter((part) => {
      // Le & empêche de prendre un ? qui commence le nom pour celui de l’adresse.
      const [name] = new URLSearchParams('&' + part).keys()
      return name === undefined || !(names.has(name) || starts.some((start) => name.startsWith(start)))
    })
    if (kept.length === parts.length) return url
    const clean = new URL(url)
    const query = kept.join('&')
    clean.search = query && '?' + query
    return clean
  }
}

/** Vrai quand la visite ne devait pas lire tout le site. Une absence n’y prouve rien. */
export const narrowed = ({ scope }: Pick<Crawl, 'scope'>) =>
  !!scope && (scope.list !== undefined || !!scope.only || !!scope.exclude)

/** Parmi les adresses qui n’ont pas été lues, celles que les réglages laissaient de côté. */
export function outside({ scope = {}, seed, pages }: Bounded) {
  const kept = within(scope, new URL(seed).origin)
  const dropped = (url: string) => url !== seed && !kept(url)
  // Arrêtée avant la fin de sa liste, la visite ne sait plus dire quelles adresses lui manquent.
  if (scope.list === undefined || pages.length <= scope.list) return dropped
  // Elle devait aussi lire la page où chaque adresse redirige.
  const wanted = new Set(pages.flatMap((page) => [page.url, page.redirect]))
  return (url: string) => !wanted.has(url) || dropped(url)
}

/** Adresses données par la personne. Elles suivent la page de départ. */
export const listed = ({ scope, pages }: Pick<Crawl, 'scope' | 'pages'>) =>
  scope?.list === undefined ? undefined : pages.slice(1, scope.list + 1).map((page) => page.url)

/** Réglages à redonner pour refaire cette visite. Une liste vide ne lisait que la page de départ. */
export function repeated({ scope = {}, seed, pages }: Pick<Crawl, 'scope' | 'seed' | 'pages'>) {
  const list = scope.list === 0 ? [seed] : listed({ scope, pages })
  return { ...scope, list } satisfies ScopeText
}

type Bounded = Pick<Crawl, 'scope' | 'seed'> & { pages: Pick<Page, 'url' | 'redirect'>[] }
const same = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && new Set([...a, ...b]).size === new Set(a).size
type Read = Pick<Crawl, 'scope' | 'pages'>
/** Les deux visites devaient lire les mêmes adresses. */
export const sameScope = (a: Read, b: Read) =>
  a.scope?.list === b.scope?.list &&
  same(listed(a), listed(b)) &&
  same(a.scope?.only, b.scope?.only) &&
  same(a.scope?.exclude, b.scope?.exclude)
export const sameParameters = (a: Pick<Crawl, 'scope'>, b: Pick<Crawl, 'scope'>) =>
  same(a.scope?.ignore, b.scope?.ignore)

function some(names: string[]) {
  const shown = names.slice(0, 3)
  if (names.length > shown.length)
    return shown.join(', ') + ` et ${names.length - shown.length} de plus`
  return shown.length > 1 ? shown.slice(0, -1).join(', ') + ' et ' + shown.at(-1) : shown.join('')
}

/**
 * Ce que ces réglages changent à la lecture de l’audit, en phrases courtes. redact masque les valeurs
 * de paramètres, qu’un motif peut citer.
 */
export function scopeNotes({ scope, mobile }: { scope?: Scope; mobile?: boolean }, redact = false) {
  const { list, only, exclude, ignore } = scope ?? {}
  const named = (paths: string[]) =>
    some(redact ? paths.map((path) => path.replace(/\?.+/, '?…')) : paths)
  const notes: string[] = []
  if (list === 0) notes.push('Page de départ seule, sans suivre ses liens.')
  else if (list !== undefined)
    notes.push(
      `Liste de ${list} adresse${list > 1 ? 's, sans suivre leurs' : ', sans suivre ses'} liens.`,
    )
  if (only) notes.push(`Seulement ${named(only)}.`)
  if (exclude) notes.push(`Sans ${named(exclude)}.`)
  if (ignore) notes.push(`Paramètres ignorés · ${some(ignore)}.`)
  if (mobile) notes.push('Version mobile.')
  return notes
}
