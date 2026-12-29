import assert from 'node:assert/strict'
import test from 'node:test'
import {
  condition,
  described,
  fields,
  isOwnRule,
  readRule,
  tests,
  testsOf,
  withOwn,
  written,
  type Field,
  type OwnRule,
  type RuleText,
  type Test,
} from '../src/own-rules.ts'
import { auditRules, technicalAudit } from '../src/technical-audit.ts'
import { categories } from '../src/technical-rules.ts'
import { withRule, untouched } from '../src/triage.ts'
import type { Crawl, Page } from '../src/types.ts'
import { healthyMarkup } from './technical-markup.ts'

const seed = 'https://atelier.example/'
const url = (path: string) => seed + path

function page(path: string, values: Partial<Page> = {}): Page {
  return {
    url: url(path),
    depth: path ? 1 : 0,
    status: 200,
    contentType: 'text/html',
    title: `Fiche ${path || 'accueil'} | Maison Orme`,
    description: 'Présentation, horaires et tarifs.',
    canonical: url(path),
    h1: ['Rubrique ' + (path || 'accueil')],
    noindex: false,
    links: ['', 'guide'].map(url),
    error: '',
    redirect: '',
    wordCount: 400,
    technical: healthyMarkup({ images: 3 }),
    http: {
      ms: 200,
      bytes: 9 * 1024,
      gzip: true,
      charset: true,
      nofollow: false,
      hsts: true,
      csp: true,
      nosniff: true,
      frame: true,
    },
    geo: {
      bots: {},
      document: {
        h2: 0,
        h3: 0,
        types: ['Product', 'Offer'],
        invalidJson: 0,
        faq: false,
        limited: false,
      },
    } as unknown as Page['geo'],
    ...values,
  }
}
const site = (pages: Page[], values: Partial<Crawl> = {}): Crawl => ({
  seed,
  pages,
  truncated: false,
  created: '2026-12-01T08:00:00.000Z',
  rulesVersion: '0.4',
  ...values,
})
const rule = (field: Field, test: Test, value?: OwnRule['value'], extra: Partial<OwnRule> = {}) => ({
  code: 'own_1',
  title: 'Contrôle fictif',
  severity: 'warning' as const,
  field,
  test,
  ...(value !== undefined && { value }),
  ...extra,
})
/** Résultat d’un contrôle sur une page, dans un petit site. */
function verdict(own: OwnRule, data: Crawl, path = 'guide') {
  assert.ok(isOwnRule(own), JSON.stringify(own))
  return technicalAudit(data, withRule(untouched, own)).state(own.code, url(path))
}

/** Pour chaque relevé, une condition, une page saine, une page en défaut et une page qui n’en dit rien. */
const cases: [OwnRule, Partial<Page>, Partial<Page>, Partial<Page>?][] = [
  [rule('title', 'lacks', 'Maison Orme'), {}, { title: 'Accueil' }],
  [rule('title', 'contains', 'lorem'), {}, { title: 'Lorem ipsum' }],
  [rule('title', 'starts', 'fiche'), { title: 'Guide' }, {}],
  [rule('title', 'ends', '| maison orme'), { title: 'Guide' }, {}],
  [rule('title', 'absent'), {}, { title: '  ' }],
  [rule('description', 'present'), { description: '' }, {}],
  [rule('description', 'lacks', 'horaires'), {}, { description: 'Autre texte' }],
  [rule('h1', 'lacks', 'rubrique'), { h1: ['Bienvenue', 'Rubrique'] }, { h1: ['Bienvenue'] }],
  [rule('h1', 'absent'), {}, { h1: [] }],
  [rule('path', 'contains', 'gui'), {}, {}],
  [rule('canonical', 'absent'), {}, { canonical: '' }],
  [
    rule('types', 'lacks', 'product'),
    {},
    {
      geo: { bots: {}, document: { types: ['ProductGroup'], invalidJson: 0, limited: false } } as never,
    },
    { geo: undefined },
  ],
  [
    rule('types', 'absent'),
    {},
    { geo: { bots: {}, document: { types: [], invalidJson: 0, limited: false } } as never },
    { geo: { bots: {}, document: { types: [], invalidJson: 1, limited: false } } as never },
  ],
  [rule('noindex', 'present'), {}, { noindex: true }],
  [rule('noindex', 'absent'), { noindex: true }, {}],
  [rule('words', 'below', 300), {}, { wordCount: 120 }, { wordCount: undefined }],
  [rule('titleLength', 'above', 60), {}, { title: 'm'.repeat(61) }],
  [rule('descriptionLength', 'below', 30), {}, { description: 'Courte' }],
  [
    rule('images', 'above', 10),
    {},
    { technical: healthyMarkup({ images: 11 }) },
    { technical: undefined },
  ],
  [rule('depth', 'above', 2), {}, { depth: 3 }],
  [rule('outgoing', 'below', 1), {}, { links: [] }, { links: [], linksTruncated: true }],
]

test('each reading tells a sound page, a defect and what it cannot know', () => {
  for (const [own, sound, faulty, unknown] of cases) {
    const about = condition(own)
    if (own.field !== 'path')
      assert.equal(verdict(own, site([page(''), page('guide', sound)])), 'clear', about)
    assert.equal(verdict(own, site([page(''), page('guide', faulty)])), 'affected', about)
    if (unknown) assert.equal(verdict(own, site([page(''), page('guide', unknown)])), 'unknown', about)
  }
  const heavy = { ...page('').http!, bytes: 300 * 1024, ms: 900 }
  for (const [own, limit] of [
    [rule('weight', 'above', 200), heavy],
    [rule('ms', 'above', 800), heavy],
  ] as const) {
    assert.equal(verdict(own, site([page(''), page('guide')])), 'clear', own.field)
    assert.equal(verdict(own, site([page(''), page('guide', { http: limit })])), 'affected', own.field)
    assert.equal(
      verdict(own, site([page(''), page('guide', { http: undefined })])),
      'unknown',
      own.field,
    )
  }
  // Chaque relevé et chaque condition ont au moins un cas.
  const covered = [...cases.map(([own]) => own), rule('weight', 'above', 1), rule('ms', 'above', 1)]
  const seen = new Set<string>(covered.map(({ field }) => field))
  // Les liens entrants dépendent de tout le crawl. Leurs cas viennent plus bas.
  assert.deepEqual(
    Object.keys(fields).filter((field) => !seen.has(field)),
    ['incoming'],
  )
  assert.deepEqual(new Set(covered.map(({ test }) => test)), new Set(Object.keys(tests)))
})

test('a page that is not a readable document is outside the control', () => {
  const own = rule('title', 'lacks', 'Maison Orme')
  for (const values of [
    { status: 404, title: '' },
    { status: 301, title: '', redirect: url('') },
    { contentType: 'application/pdf', title: '' },
    { status: null, title: '', error: 'timeout' },
  ])
    assert.equal(verdict(own, site([page(''), page('guide', values)])), 'outside')
})

test('letters, quotes and spaces that look alike do not change the result', () => {
  const title = 'L’Atelier  d’Orme'
  const at = (own: OwnRule) => verdict(own, site([page(''), page('guide', { title })]))
  assert.equal(at(rule('title', 'lacks', "l'atelier d'orme")), 'clear')
  assert.equal(at(rule('title', 'contains', 'ATELIER')), 'affected')
  // Un accent, lui, change le mot.
  assert.equal(at(rule('title', 'contains', 'âtelier')), 'clear')
})

test('a count that the visit may have cut never proves too few links', () => {
  const pages = [page(''), page('guide', { links: [] }), page('seul', { links: [] })]
  const few = rule('incoming', 'below', 2)
  const many = rule('incoming', 'above', 0)
  assert.equal(verdict(few, site(pages)), 'affected')
  assert.equal(verdict(many, site(pages), 'seul'), 'clear')
  // Une visite incomplète a pu manquer d’autres liens vers cette page.
  const cut = site(pages, { truncated: true, reasons: ['limit'] })
  assert.equal(verdict(few, cut), 'unknown')
  assert.equal(verdict(many, cut), 'affected')
  assert.equal(verdict(many, cut, 'seul'), 'unknown')
  // Dans une visite de quelques dossiers, un chemin plus court a pu être laissé de côté.
  const deep = [page(''), page('guide', { depth: 5 })]
  const narrow = site(deep, { scope: { only: ['/guide'] } })
  assert.equal(verdict(rule('depth', 'above', 3), site(deep)), 'affected')
  assert.equal(verdict(rule('depth', 'above', 3), narrow), 'unknown')
  assert.equal(verdict(rule('depth', 'below', 9), narrow), 'affected')
  assert.equal(verdict(rule('depth', 'above', 3), site(deep, { scope: { list: 2 } })), 'unknown')
  // Une application peut ajouter ses liens après le chargement.
  const app = page('guide', { links: [], technical: healthyMarkup({ emptyApp: true }) })
  assert.equal(verdict(rule('outgoing', 'below', 1), site([page(''), app])), 'unknown')
  const rendered = site([page(''), app], { javascript: true })
  assert.equal(verdict(rule('outgoing', 'below', 1), rendered), 'affected')
})

test('a link of a page to itself does not count', () => {
  const pages = [page('', { links: [] }), page('guide', { links: [url('guide')] })]
  assert.equal(verdict(rule('incoming', 'below', 1), site(pages)), 'affected')
  assert.equal(verdict(rule('outgoing', 'below', 1), site(pages)), 'affected')
})

test('a control limited to some folders ignores the rest of the site', () => {
  const own = rule('title', 'lacks', 'Prix', { only: ['/produits/', '/*?tri='] })
  const data = site([page(''), page('guide'), page('produits/chaise'), page('guide?tri=nom')])
  assert.equal(verdict(own, data), 'outside')
  assert.equal(verdict(own, data, 'produits/chaise'), 'affected')
  assert.equal(verdict(own, data, 'guide?tri=nom'), 'affected')
  assert.equal(described(own).scope, 'Documents HTML 200 lus · /produits/, /*?tri=')
})

test('a local server is not judged on what only the online site can show', () => {
  const server = { origin: 'http://localhost:4000', network: 'local' } as const
  const pages = [page(''), page('guide', { noindex: true, http: { ...page('').http!, ms: 5000 } })]
  const local = site(pages, { server })
  assert.equal(verdict(rule('noindex', 'present'), site(pages)), 'affected')
  assert.equal(verdict(rule('ms', 'above', 1000), site(pages)), 'affected')
  assert.equal(verdict(rule('ms', 'above', 1000), local), 'unknown')
  assert.equal(verdict(rule('titleLength', 'below', 100), local), 'affected')
})

test('the evidence gives a measure or the condition, never a text of the site', () => {
  const pages = [page(''), page('guide', { title: 'SECRET-FICTIF', wordCount: 1234 })]
  const found = (own: OwnRule) =>
    technicalAudit(site(pages), withRule(untouched, own)).findings.filter(
      (row) => row.code === own.code && row.url === url('guide'),
    )
  const [text] = found(rule('title', 'lacks', 'Maison Orme'))
  assert.equal(text.evidence, 'Titre · ne contient pas « Maison Orme »')
  const [count] = found(rule('words', 'above', 1000))
  assert.match(count.evidence, /^Nombre de mots · 1\s234$/)
  const [weight] = found(rule('weight', 'above', 1))
  assert.equal(weight.evidence, 'HTML décompressé · 9 Kio')
})

const text = (values: Partial<RuleText> = {}): RuleText => ({
  title: '',
  severity: 'warning',
  field: 'title',
  test: 'lacks',
  value: 'Maison Orme',
  only: '',
  fix: '',
  ...values,
})
test('the form becomes a control, and each error names the field to correct', () => {
  const own = readRule(
    text({ title: ' Marque  absente ', only: 'blog/\n/guide', fix: 'Ajoute-la.' }),
    seed,
    'own_4',
  )
  assert.deepEqual(own, {
    code: 'own_4',
    title: 'Marque absente',
    severity: 'warning',
    field: 'title',
    test: 'lacks',
    value: 'Maison Orme',
    only: ['/blog/', '/guide'],
    fix: 'Ajoute-la.',
  })
  assert.ok(isOwnRule(own))
  // Le formulaire rouvert donne la même règle.
  assert.deepEqual(readRule(written(own), seed, 'own_4'), own)
  // Sans nom, sa condition la désigne.
  const unnamed = readRule(text(), seed, 'own_1')
  assert.equal(unnamed.title, 'Titre · ne contient pas « Maison Orme »')
  assert.equal(described(unnamed).fix, 'Titre · ne contient pas « Maison Orme ».')
  const number = readRule(text({ field: 'words', test: 'below', value: ' 1 200,5 ' }), seed, 'own_1')
  assert.equal(number.value, 1200.5)
  assert.match(number.title, /^Nombre de mots · moins de 1\s200,5$/)
  // Une présence n’a pas de valeur, même si le champ en garde une.
  assert.equal(readRule(text({ test: 'absent' }), seed, 'own_1').value, undefined)
  // Une condition d’un autre relevé ne convient plus. La plus courante la remplace.
  assert.equal(readRule(text({ field: 'words', value: '9' }), seed, 'own_1').test, 'below')
  // Une adresse collée depuis le navigateur donne son chemin, tel qu’il s’écrit à l’écran.
  const path = readRule(text({ field: 'path', value: url('caf%C3%A9?tri=nom') }), seed, 'own_1')
  assert.equal(path.value, '/café?tri=nom')
  assert.throws(() => readRule(text({ value: ' ' }), seed, 'own_1'), /Écris le texte à chercher/)
  assert.throws(() => readRule(text({ field: 'words', value: '' }), seed, 'own_1'), /Écris le nombre/)
  for (const value of ['beaucoup', '-2', '1e99', 'Infinity'])
    assert.throws(
      () => readRule(text({ field: 'words', value }), seed, 'own_1'),
      /nombre positif/,
      value,
    )
  assert.throws(() => readRule(text({ value: 'm'.repeat(201) }), seed, 'own_1'), /200 caractères/)
  assert.throws(() => readRule(text({ title: 'm'.repeat(101) }), seed, 'own_1'), /Le nom/)
  assert.throws(() => readRule(text({ fix: 'm'.repeat(501) }), seed, 'own_1'), /La consigne/)
  assert.throws(
    () => readRule(text({ only: 'https://ailleurs.example/blog/' }), seed, 'own_1'),
    /n’est pas sur atelier\.example/,
  )
})

test('a control read from the disk is refused as soon as one field is wrong', () => {
  const good = rule('title', 'lacks', 'Maison Orme')
  assert.ok(isOwnRule(good))
  const wrong: unknown[] = [
    null,
    'own_1',
    { ...good, code: 'broken_link' },
    { ...good, code: 'own_' },
    { ...good, title: '' },
    { ...good, title: 'Deux\nlignes' },
    { ...good, title: 'à l’envers \u202e' },
    { ...good, severity: 'critique' },
    { ...good, field: 'constructor' },
    { ...good, field: ['title'] },
    { ...good, test: 'below' },
    { ...good, value: undefined },
    { ...good, value: 12 },
    { ...good, field: 'words', test: 'below', value: '12' },
    { ...good, field: 'words', test: 'below', value: Number.NaN },
    { ...good, field: 'words', test: 'below', value: -1 },
    { ...good, test: 'absent' },
    { ...good, only: [] },
    { ...good, only: ['blog'] },
    { ...good, fix: '' },
  ]
  for (const value of wrong) assert.equal(isOwnRule(value), false, JSON.stringify(value))
})

test('own controls join those of Sillage without replacing any', () => {
  assert.equal(withOwn([]), auditRules)
  const rules = withOwn([rule('incoming', 'below', 3, { fix: 'Ajoute des liens.' })])
  assert.deepEqual(rules.own_1, {
    category: 'own',
    title: 'Contrôle fictif',
    severity: 'warning',
    scope: 'Documents HTML 200 lus',
    fix: 'Ajoute des liens.',
    linked: true,
  })
  assert.equal(Object.keys(rules).length, Object.keys(auditRules).length + 1)
  assert.ok(Object.hasOwn(categories, 'own'))
  assert.ok(!Object.keys(auditRules).some((code) => code.startsWith('own_')))
  for (const field of Object.keys(fields) as Field[]) assert.ok(testsOf(field).length > 1, field)
})
