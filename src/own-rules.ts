// Contrôles écrits par la personne pour un site. Chacun signale les pages où un relevé de l’audit remplit
// une condition. Ils s’appliquent aussi aux anciens audits, car rien n’est redemandé au site.
import { incomplete } from './compare.ts'
import { narrowed, readScope, validEntries, within } from './scope.ts'
import { html, weight, type Graph } from './technical-record.ts'
import {
  auditRules,
  severities,
  type AuditCode,
  type AuditRule,
  type Rules,
} from './technical-rules.ts'
import type { Crawl, Page } from './types.ts'
import { pathText } from './urls.ts'

type Kind = 'text' | 'list' | 'flag' | 'number'
type Shape = {
  label: string
  kind: Kind
  /** Contrôle de Sillage qui a les mêmes doutes sur un serveur local. */
  like?: AuditCode
  /** Le relevé dépend des liens suivis. */
  linked?: true
}
/** Relevés à examiner. */
export const fields = {
  title: { label: 'Titre', kind: 'text' },
  description: { label: 'Méta-description', kind: 'text' },
  h1: { label: 'H1', kind: 'text' },
  path: { label: 'Chemin', kind: 'text' },
  canonical: { label: 'Canonique', kind: 'text', like: 'canonical_external' },
  types: { label: 'Données structurées', kind: 'list' },
  noindex: { label: 'Noindex', kind: 'flag', like: 'noindex' },
  words: { label: 'Nombre de mots', kind: 'number' },
  titleLength: { label: 'Longueur du titre', kind: 'number' },
  descriptionLength: { label: 'Longueur de la méta-description', kind: 'number' },
  incoming: { label: 'Liens entrants', kind: 'number', linked: true },
  outgoing: { label: 'Liens internes', kind: 'number', linked: true },
  depth: { label: 'Profondeur', kind: 'number', linked: true },
  images: { label: 'Images', kind: 'number' },
  ms: { label: 'Temps de réponse en ms', kind: 'number', like: 'slow_response' },
  weight: { label: 'Poids du HTML en Kio', kind: 'number', like: 'html_large' },
} as const satisfies Record<string, Shape>
export type Field = keyof typeof fields

export const tests = {
  lacks: 'ne contient pas',
  contains: 'contient',
  starts: 'commence par',
  ends: 'finit par',
  absent: 'absent',
  present: 'présent',
  below: 'moins de',
  above: 'plus de',
} as const
export type Test = keyof typeof tests
/** Conditions de chaque sorte de relevé, la plus courante d’abord. */
const choices: Record<Kind, readonly Test[]> = {
  text: ['lacks', 'contains', 'starts', 'ends', 'absent', 'present'],
  list: ['lacks', 'contains', 'absent', 'present'],
  flag: ['present', 'absent'],
  number: ['below', 'above'],
}
export const testsOf = (field: Field) => choices[fields[field].kind]
export const isNumber = (field: Field) => fields[field].kind === 'number'
/** La condition se compare à un texte ou à un nombre. */
export const needsValue = (test: Test) => test !== 'absent' && test !== 'present'

export type OwnRule = {
  /** own_1, own_2… */
  code: string
  title: string
  severity: AuditRule['severity']
  field: Field
  test: Test
  /** Absent pour une condition de présence. */
  value?: string | number
  /** Chemins concernés, écrits comme dans robots.txt. Absent pour tout le site. */
  only?: string[]
  /** Ce qu’il faut faire, avec les mots de la personne. */
  fix?: string
}
/** Ce que la personne a saisi. */
export type RuleText = {
  title: string
  severity: OwnRule['severity']
  field: Field
  test: Test
  value: string
  only: string
  fix: string
}

const bounds = { title: 100, value: 200, fix: 500, number: 1e9 }
const number = new Intl.NumberFormat('fr-FR')
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim()
/** Ni caractère de contrôle, ni caractère qui inverse le sens de lecture. */
const readable = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)

/** Condition à lire d’un coup d’œil, par exemple Titre · ne contient pas « Maison Orme ». */
export function condition({ field, test, value }: Pick<OwnRule, 'field' | 'test' | 'value'>) {
  const told = typeof value === 'number' ? ' ' + number.format(value) : ` « ${value} »`
  return `${fields[field].label} · ${tests[test]}${needsValue(test) ? told : ''}`
}

/** Chemin d’une adresse collée en entier. Un autre texte revient tel quel. */
function pathIn(text: string, seed: string) {
  const url = URL.parse(text.trim())
  return url?.origin === new URL(seed).origin ? pathText(url.href) : text
}

/** Lire le formulaire. Une erreur dit quel champ corriger. */
export function readRule(text: RuleText, seed: string, code: string): OwnRule {
  const { field, severity } = text
  const test = testsOf(field).find((test) => test === text.test) ?? testsOf(field)[0]
  const typed = tidy(field === 'path' ? pathIn(text.value, seed) : text.value)
  let value: OwnRule['value']
  if (needsValue(test)) {
    if (!typed)
      throw new Error(isNumber(field) ? 'Écris le nombre à comparer.' : 'Écris le texte à chercher.')
    value = isNumber(field) ? Number(typed.replace(/\s/g, '').replace(',', '.')) : typed
    if (
      typeof value === 'number'
        ? !(value >= 0 && value <= bounds.number)
        : !readable(value, bounds.value)
    )
      throw new Error(
        isNumber(field)
          ? 'Écris un nombre positif, par exemple 300.'
          : 'Le texte à chercher compte 200 caractères au plus.',
      )
  }
  const only = readScope({ only: text.only }, seed)?.only
  const fix = tidy(text.fix)
  const rule = { code, severity, field, test, ...(value !== undefined && { value }) }
  // Sans nom, la condition suffit à la reconnaître.
  const title = tidy(text.title) || condition(rule).slice(0, bounds.title)
  if (!readable(title, bounds.title)) throw new Error('Le nom compte 100 caractères au plus.')
  if (fix && !readable(fix, bounds.fix)) throw new Error('La consigne compte 500 caractères au plus.')
  return { ...rule, title, ...(only && { only }), ...(fix && { fix }) }
}

/** Ce que la personne avait saisi, pour modifier sa règle. */
export const written = ({
  title,
  severity,
  field,
  test,
  value = '',
  only,
  fix = '',
}: OwnRule): RuleText => ({
  title,
  severity,
  field,
  test,
  value: String(value),
  only: only?.join('\n') ?? '',
  fix,
})

export function isOwnRule(rule: any): rule is OwnRule {
  if (!rule || typeof rule !== 'object' || !/^own_\d{1,9}$/.test(rule.code)) return false
  const { title, severity, field, test, value, only, fix } = rule
  if (typeof field !== 'string' || !Object.hasOwn(fields, field)) return false
  const known = field as Field
  return (
    readable(title, bounds.title) &&
    severities.includes(severity) &&
    testsOf(known).includes(test) &&
    (!needsValue(test)
      ? value === undefined
      : isNumber(known)
        ? typeof value === 'number' && value >= 0 && value <= bounds.number
        : readable(value, bounds.value)) &&
    (only === undefined || validEntries('only', only)) &&
    (fix === undefined || readable(fix, bounds.fix))
  )
}

/** La règle, décrite comme les contrôles de Sillage. */
export function described(rule: OwnRule): AuditRule {
  const { linked }: Shape = fields[rule.field]
  return {
    category: 'own',
    title: rule.title,
    severity: rule.severity,
    scope: 'Documents HTML 200 lus' + (rule.only ? ' · ' + rule.only.join(', ') : ''),
    fix: rule.fix ?? condition(rule) + '.',
    ...(linked && { linked }),
  }
}
/** Contrôles de Sillage, suivis de ces règles. */
export const withOwn = (rules: readonly OwnRule[]): Rules =>
  rules.length
    ? { ...auditRules, ...Object.fromEntries(rules.map((rule) => [rule.code, described(rule)])) }
    : auditRules

/** Valeurs relevées. more dit que d’autres ont pu échapper à la lecture. */
type Texts = { texts: string[]; more?: boolean }
/** bound dit que le vrai nombre peut être plus grand (least) ou plus petit (most). */
type Count = { number: number; bound?: 'least' | 'most' }
type Reading = Texts | Count | undefined

const counted = (number: number | undefined): Reading => (number === undefined ? undefined : { number })

function reader(data: Crawl, graph: Graph) {
  const chosen = narrowed(data)
  const given = data.scope?.list !== undefined
  return (page: Page, field: Field): Reading => {
    const { technical, http } = page
    switch (field) {
      case 'title':
      case 'description':
      case 'canonical':
        return { texts: [page[field]] }
      case 'h1':
        return { texts: page.h1, more: page.h1.length === 50 && data.reasons?.includes('headings') }
      case 'path':
        return { texts: [pathText(page.url)] }
      case 'types': {
        const doc = page.geo?.document
        return doc && { texts: doc.types, more: doc.limited || doc.invalidJson > 0 }
      }
      case 'noindex':
        return { texts: page.noindex ? ['noindex'] : [] }
      case 'words':
        return counted(page.wordCount)
      case 'titleLength':
        return { number: page.title.trim().length }
      case 'descriptionLength':
        return { number: page.description.trim().length }
      case 'incoming': {
        const sources = graph.incoming.get(page.url)?.filter((url) => url !== page.url) ?? []
        return { number: sources.length, bound: chosen || incomplete(data) ? 'least' : undefined }
      }
      case 'outgoing': {
        const targets = graph.outgoing.get(page.url)?.filter((url) => url !== page.url) ?? []
        // Une application JavaScript peut ajouter ses liens après le chargement.
        const cut = page.linksTruncated || (!data.javascript && technical?.emptyApp)
        return { number: targets.length, bound: cut ? 'least' : undefined }
      }
      case 'depth':
        // Une liste ne dit pas comment ses pages se découvrent. Un dossier laissé de côté peut en rapprocher.
        return given ? undefined : { number: page.depth, bound: chosen ? 'most' : undefined }
      case 'images':
        return counted(technical?.images)
      case 'ms':
        return counted(http?.ms)
      case 'weight':
        return counted(http && http.bytes / 1024)
    }
  }
}

/** Une majuscule, une apostrophe ou un espace double ne changent pas le sens d’un texte. */
const plain = (text: string) =>
  tidy(text.normalize('NFC').replace(/[’‘ʼ]/g, "'")).toLocaleLowerCase('fr')
const matching = {
  contains: (text: string, value: string) => text.includes(value),
  starts: (text: string, value: string) => text.startsWith(value),
  ends: (text: string, value: string) => text.endsWith(value),
}

/** La page remplit-elle la condition ? undefined quand l’audit ne permet pas de conclure. */
function holds({ field, test, value }: OwnRule, reading: Reading): boolean | undefined {
  if (!reading) return
  if ('number' in reading) {
    const { number, bound } = reading
    const limit = Number(value)
    const met = test === 'below' ? number < limit : number > limit
    // Un nombre qui peut encore augmenter prouve qu’il dépasse une limite, jamais qu’il reste dessous.
    if (bound === (test === 'below' ? 'least' : 'most')) return met ? undefined : false
    if (bound) return met || undefined
    return met
  }
  const texts = reading.texts.map(plain).filter(Boolean)
  const wanted = plain(String(value ?? ''))
  // Un type de données est un mot entier. ProductGroup n’est pas Product.
  const same = (text: string) =>
    fields[field].kind === 'list'
      ? text === wanted
      : matching[test === 'starts' || test === 'ends' ? test : 'contains'](text, wanted)
  const found = needsValue(test) ? texts.some(same) : texts.length > 0
  const known = found || !reading.more
  if (test === 'lacks' || test === 'absent') return known ? !found : undefined
  return known ? found : undefined
}

function evidence(rule: OwnRule, reading: Reading) {
  if (!reading || !('number' in reading)) return condition(rule)
  return rule.field === 'weight'
    ? 'HTML décompressé · ' + weight(reading.number * 1024)
    : `${fields[rule.field].label} · ${number.format(Math.round(reading.number))}`
}

export type Verdict = { url: string; failed: boolean | undefined; evidence: string; like?: AuditCode }
/** Applique un contrôle à chaque page HTML lue de son périmètre. */
export function* applied(rule: OwnRule, data: Crawl, graph: Graph): Generator<Verdict> {
  const kept = within({ only: rule.only }, new URL(data.seed).origin)
  const read = reader(data, graph)
  const { like }: Shape = fields[rule.field]
  for (const page of data.pages) {
    if (!html(page) || !kept(page.url)) continue
    const reading = read(page, rule.field)
    const failed = holds(rule, reading)
    yield { url: page.url, failed, evidence: failed ? evidence(rule, reading) : '', like }
  }
}
