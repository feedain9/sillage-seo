// Tri d’un site · ce que la personne ignore, ce qu’elle dit avoir corrigé et ses propres contrôles. Il
// vaut pour tous les audits du site et n’en modifie aucun.
import { isOwnRule, type OwnRule } from './own-rules.ts'
import { validEntries, within } from './scope.ts'
import { perTarget } from './technical-rules.ts'

/**
 * Constats désignés. Chaque champ rempli en restreint le nombre · un contrôle entier avec code, une page
 * entière avec url, la même cible sur toutes les pages avec code et target.
 */
export type Target = {
  code?: string
  url?: string
  /** Lien, image ou fichier que la page appelle. */
  target?: string
  /** Dossier, écrit comme dans robots.txt. Il remplace url et target. */
  path?: string
}
/** Constat d’un contrôle. Sans url, le contrôle entier. */
export type Subject = { code: string; url?: string; target?: string }
/** Correction annoncée par la personne. */
export type Mark = Subject & { at: string }
export type Triage = { ignored: Target[]; done: Mark[]; rules: OwnRule[] }
export const untouched: Triage = { ignored: [], done: [], rules: [] }

export const bounds = { ignored: 2000, done: 2000, rules: 50 } as const

const fields = ['code', 'url', 'target', 'path'] as const
const address = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' && value.length <= 8192 && /^https?:\/\/[^\0-\x20]+$/.test(value))
function isTarget(value: any): value is Target {
  if (!value || typeof value !== 'object') return false
  const { code, url, target, path } = value
  return (
    fields.some((field) => value[field] !== undefined) &&
    (code === undefined || (typeof code === 'string' && /^[a-z0-9_]{3,40}$/.test(code))) &&
    address(url) &&
    address(target) &&
    (path === undefined || (validEntries('only', [path]) && url === undefined && target === undefined))
  )
}
const isMark = (value: any): value is Mark =>
  isTarget(value) &&
  !!value.code &&
  !value.path &&
  (!value.target || !!value.url) &&
  typeof (value as Mark).at === 'string' &&
  Number.isFinite(Date.parse((value as Mark).at))
const isList = <T>(value: unknown, max: number, check: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.length <= max && value.every(check)

/** Tri que Sillage saura relire. */
export const isTriage = ({ ignored, done, rules }: any): boolean =>
  isList(ignored, bounds.ignored, isTarget) &&
  isList(done, bounds.done, isMark) &&
  isList(rules, bounds.rules, isOwnRule) &&
  new Set(rules.map(({ code }) => code)).size === rules.length

/** Tri lu sur le disque. Un tri abîmé se dit, il ne passe jamais pour un tri vide. */
export function parseTriage(value: any): Triage {
  if (value === undefined || value === null) return untouched
  const { ignored, done, rules } = value
  if (isTriage(value)) return { ignored, done, rules }
  throw new Error(
    'Le tri de ce site est illisible. Il vient peut-être d’une version plus récente de Sillage.',
  )
}

export const isEmpty = ({ ignored, done, rules }: Triage) =>
  !ignored.length && !done.length && !rules.length
const pick = ({ code, url, target, path }: Target): Target => ({
  ...(code && { code }),
  ...(url && { url }),
  ...(target && { target }),
  ...(path && { path }),
})
export const sameTarget = (a: Target, b: Target) => fields.every((field) => a[field] === b[field])
/** Une adresse ne contient jamais d’espace. */
export const keyOf = (target: Target) => fields.map((field) => target[field] ?? '').join(' ')
/**
 * Ce qui désigne un constat d’un audit à l’autre. Sa cible n’en fait partie que si chacune est un défaut à
 * part. Ailleurs, comme pour un titre dupliqué, elle n’est qu’un exemple et peut changer sans correction.
 */
export const identify = ({ code, url, target }: Subject): Subject => ({
  code,
  ...(url && { url }),
  ...(target && perTarget.has(code) && { target }),
})
export const subjectKey = (subject: Subject) => keyOf(identify(subject))
const sameSubject = (a: Subject, b: Subject) => subjectKey(a) === subjectKey(b)

export function ignore(triage: Triage, target: Target): Triage {
  const ignored = [...restore(triage, target).ignored, pick(target)]
  if (ignored.length > bounds.ignored)
    throw new Error(
      'Tu ignores déjà 2 000 constats un par un. Ignore plutôt le dossier ou le contrôle entier.',
    )
  return { ...triage, ignored }
}
export const restore = (triage: Triage, target: Target): Triage => ({
  ...triage,
  ignored: triage.ignored.filter((item) => !sameTarget(item, target)),
})

export function mark(triage: Triage, subject: Subject, now = new Date()): Triage {
  const next = { ...identify(subject), at: now.toISOString() }
  // Tout le contrôle est fait, ses preuves n’ont plus à le dire une par une.
  const kept = triage.done.filter((old) =>
    next.url ? !sameSubject(old, next) : old.code !== next.code,
  )
  // Les plus anciennes sont vérifiées depuis longtemps.
  return { ...triage, done: [...kept, next].slice(-bounds.done) }
}
export const unmark = (triage: Triage, subject: Subject): Triage => ({
  ...triage,
  done: triage.done.filter((old) => !sameSubject(old, subject)),
})
/** Correction annoncée pour ce constat, ou pour tout son contrôle. */
export function marks({ done }: Pick<Triage, 'done'>) {
  const known = new Map(done.map((mark) => [subjectKey(mark), mark]))
  return (subject: Subject) =>
    known.get(subjectKey(subject)) ?? known.get(keyOf({ code: subject.code }))
}

/** Code du prochain contrôle créé. */
export const nextCode = ({ rules }: Triage) =>
  'own_' + (Math.max(0, ...rules.map(({ code }) => Number(code.slice(4)))) + 1)
/** Ajoute un contrôle, ou remplace celui du même code sans le changer de place. */
export function withRule(triage: Triage, rule: OwnRule): Triage {
  const { rules } = triage
  const known = rules.some(({ code }) => code === rule.code)
  if (!known && rules.length >= bounds.rules)
    throw new Error('Tu as déjà créé 50 contrôles pour ce site. Supprimes-en un d’abord.')
  return {
    ...triage,
    rules: known ? rules.map((old) => (old.code === rule.code ? rule : old)) : [...rules, rule],
  }
}
/** Retire un contrôle, avec ce qui ne portait que sur lui. */
export const withoutRule = ({ ignored, done, rules }: Triage, code: string): Triage => ({
  ignored: ignored.filter((target) => target.code !== code),
  done: done.filter((target) => target.code !== code),
  rules: rules.filter((rule) => rule.code !== code),
})

/** Contrôles ignorés en entier. */
export const dismissed = ({ ignored }: Triage) =>
  new Set(
    ignored.flatMap(({ code, url, target, path }) => (code && !url && !target && !path ? [code] : [])),
  )

type Group = {
  whole: boolean
  urls: Set<string>
  targets: Set<string>
  links: Set<string>
  paths: string[]
}
/** Dit si un constat est désigné par l’une de ces décisions. Absent quand il n’y en a aucune. */
export function designates(targets: Target[], origin: string) {
  if (!targets.length) return
  const groups = new Map<string, Group>()
  for (const { code = '', url, target, path } of targets) {
    if (!groups.has(code))
      groups.set(code, {
        whole: false,
        urls: new Set(),
        targets: new Set(),
        links: new Set(),
        paths: [],
      })
    const group = groups.get(code)!
    if (path) group.paths.push(path)
    else if (url && target) group.links.add(url + ' ' + target)
    else if (url) group.urls.add(url)
    else if (target) group.targets.add(target)
    else group.whole = true
  }
  const rows = new Map(
    Array.from(groups, ([code, { paths, ...group }]) => {
      const inside = paths.length ? within({ only: paths }, origin) : () => false
      const known = new Map<string, boolean>()
      const folder = (url: string) => {
        if (!known.has(url)) known.set(url, inside(url))
        return known.get(url)!
      }
      return [code, { ...group, folder }]
    }),
  )
  const one = (code: string, url: string, target?: string) => {
    const row = rows.get(code)
    if (!row) return false
    return (
      row.whole ||
      row.urls.has(url) ||
      (!!target && (row.targets.has(target) || row.links.has(url + ' ' + target))) ||
      row.folder(url)
    )
  }
  return ({ code, url, target }: { code: string; url: string; target?: string }) =>
    one(code, url, target) || one('', url, target)
}
