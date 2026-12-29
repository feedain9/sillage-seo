import assert from 'node:assert/strict'
import test from 'node:test'
import { corrections } from '../src/corrections.ts'
import { crawlWithTransport, type CrawlOptions, type Transport } from '../src/crawler.ts'
import { evolutionPrompt, countChanges, firstHealth } from '../src/evolution-chat.ts'
import { evolution, evolve } from '../src/evolution.ts'
import { auditView } from '../src/mcp-audit.ts'
import { alike, healthBeside, measure, valueOf } from '../src/measure.ts'
import { outcome } from '../src/outcome.ts'
import type { OwnRule } from '../src/own-rules.ts'
import { createQuery } from '../src/query-engine.ts'
import { auditRules, examine, sift, technicalAudit } from '../src/technical-audit.ts'
import { ticket } from '../src/ticket.ts'
import {
  bounds,
  designates,
  ignore,
  isEmpty,
  isTriage,
  mark,
  marks,
  nextCode,
  parseTriage,
  restore,
  sameTarget,
  unmark,
  untouched,
  withoutRule,
  withRule,
  type Target,
  type Triage,
} from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'

const origin = 'https://exemple.test'
type Reply = Awaited<ReturnType<Transport>>
type Site = Record<string, Reply | string>
let day = 0
const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString()

function page(name: string, links: string[] = [], title = `Atelier ${name}, rubrique complète`) {
  const body = links.map((path) => `<a href="${path}">Voir ${path}</a>`).join(' ')
  return `<!doctype html><html lang="fr"><head><title>${title}</title><meta name="description" content="Tout savoir sur ${name}"></head><body><h1>${name}</h1>${body}</body></html>`
}
/** Lire un petit site fictif avec le vrai moteur. Chaque visite a lieu un jour plus tard. */
async function visit(site: Site, options: CrawlOptions = {}): Promise<Crawl> {
  const transport: Transport = async (url) => {
    const reply = site[url.slice(origin.length)] ?? { status: 404 }
    return typeof reply === 'string'
      ? { status: 200, headers: { 'content-type': 'text/html' }, body: reply }
      : reply
  }
  const data = await crawlWithTransport(origin + '/', transport, { limit: 50, ...options })
  const created = at(++day)
  return { ...data, started: created, created }
}
/** Deux liens cassés sur /a, un sur /b, et un titre manquant. */
const broken: Site = {
  '/': page('accueil', ['/a', '/b', '/blog/c']),
  '/a': page('a', ['/perdue', '/disparue']),
  '/b': page('b', ['/perdue']),
  '/blog/c': page('c', [], ''),
}
const code = 'broken_link'
const url = (path: string) => origin + path
const sorted = (triage: Triage, target: Target) => ignore(triage, target)
const own: OwnRule = {
  code: 'own_1',
  title: 'Nom de l’atelier absent',
  severity: 'error',
  field: 'title',
  test: 'lacks',
  value: 'Atelier',
}

test('a decision covers exactly the findings that it names', () => {
  const finding = (code: string, path: string, target?: string) => ({
    code,
    url: url(path),
    ...(target && { target: url(target) }),
  })
  const rows = [
    finding(code, '/a', '/perdue'),
    finding(code, '/a', '/disparue'),
    finding(code, '/blog/b', '/perdue'),
    finding('title_missing', '/a'),
    finding('title_missing', '/blog/b'),
    finding('redirected_link', '/a', '/perdue'),
  ]
  const kept = (...targets: Target[]) => {
    const ignores = designates(targets, origin)
    return rows.flatMap((row, i) => (ignores?.(row) ? [i] : []))
  }
  assert.equal(designates([], origin), undefined)
  assert.deepEqual(kept({ code }), [0, 1, 2])
  assert.deepEqual(kept({ code, url: url('/a') }), [0, 1])
  assert.deepEqual(kept({ code, url: url('/a'), target: url('/perdue') }), [0])
  assert.deepEqual(kept({ code, target: url('/perdue') }), [0, 2])
  assert.deepEqual(kept({ code, path: '/blog/' }), [2])
  assert.deepEqual(kept({ url: url('/a') }), [0, 1, 3, 5])
  assert.deepEqual(kept({ path: '/blog/' }), [2, 4])
  assert.deepEqual(kept({ code: 'title_missing' }, { code, url: url('/blog/b') }), [2, 3, 4])
  assert.deepEqual(kept({ code: 'title_missing', url: url('/ailleurs') }), [])
  // Un ancien code, que Sillage n’a plus, ne désigne rien et ne gêne rien.
  assert.deepEqual(kept({ code: 'ancien_code' }), [])
})

test('an ignored finding leaves the counts, and the page keeps its other defects', async () => {
  const data = await visit(broken)
  const row = (triage: Triage) => {
    const report = technicalAudit(data, triage)
    const { affected, ignored, checked, unknown } = report.stats.find((row) => row.code === code)!
    return { affected, ignored, checked, unknown, state: report.state(code, url('/a')) }
  }
  const before = row(untouched)
  assert.deepEqual(before, { affected: 2, ignored: 0, checked: 4, unknown: 0, state: 'affected' })
  // /a garde son autre lien cassé.
  const one = sorted(untouched, { code, url: url('/a'), target: url('/perdue') })
  assert.deepEqual(row(one), before)
  const both = sorted(one, { code, url: url('/a'), target: url('/disparue') })
  assert.deepEqual(row(both), { ...before, affected: 1, ignored: 1, state: 'ignored' })
  assert.deepEqual(row(sorted(untouched, { code })), {
    ...before,
    affected: 0,
    ignored: 2,
    state: 'ignored',
  })
  // Rétablir rend l’audit d’avant.
  assert.deepEqual(row(restore(both, { code, url: url('/a'), target: url('/disparue') })), before)
  const report = technicalAudit(data, both)
  assert.deepEqual(
    report.ignored.map(({ target }) => target),
    [url('/perdue'), url('/disparue')],
  )
  assert.equal(report.dismissed.size, 0)
  assert.deepEqual([...technicalAudit(data, sorted(untouched, { code })).dismissed], [code])
})

test('an ignored finding does not hide a target that was never checked', async () => {
  const data = await visit({ ...broken, '/disparue': { status: 503 } }, { limit: 50 })
  const pages = data.pages.map((page) =>
    page.url === url('/disparue') ? { ...page, status: null, error: 'timeout' } : page,
  )
  const cut = { ...data, pages }
  const triage = sorted(untouched, { code, url: url('/a'), target: url('/perdue') })
  assert.equal(technicalAudit(cut).state(code, url('/a')), 'affected')
  assert.equal(technicalAudit(cut, triage).state(code, url('/a')), 'unknown')
  assert.equal(technicalAudit(cut, triage).thorough(code, url('/a')), false)
})

test('one examination serves every triage, and an empty one changes nothing', async () => {
  const data = await visit(broken)
  const examined = examine(data)
  const first = sift(examined)
  const sorted = sift(examined, ignore(untouched, { code }))
  assert.equal(sorted.findings.length, first.findings.length - 3)
  assert.deepEqual(sift(examined).stats, first.stats)
  assert.deepEqual(sift(examined).findings, technicalAudit(data).findings)
  assert.equal(first.rules, auditRules)
})

test('health, curves and totals follow the triage on every audit', async () => {
  const [before, after] = [await visit(broken), await visit(broken)]
  const triage = sorted(untouched, { code })
  assert.equal(measure(after).health, 33)
  assert.equal(measure(after).found[code], 2)
  // Les deux adresses en 404 restent en erreur.
  assert.equal(measure(after, triage).health, 67)
  assert.equal(measure(after, triage).found[code], undefined)
  assert.equal(valueOf(measure(after, triage), code), 0)
  assert.ok(alike(measure(before, triage), measure(after, triage), 'health'))
  assert.deepEqual(healthBeside(after, triage)(before), {
    health: 67,
    errorUrls: 2,
    comparable: true,
  })
  assert.match(firstHealth(after, triage)!, /^La santé du site est à 67\s%/)
  const mine = withRule(untouched, own)
  assert.equal(measure(after, mine).found.own_1, 1)
  assert.equal(measure(after, mine).health, 17)
})

test('a control ignored as a whole no longer keeps two audits apart', async () => {
  const data = await visit(broken)
  const { sitemap: _, ...rest } = data
  const listed = { ...rest, sitemap: { url: url('/sitemap.xml'), urls: [url('/')], errors: [] } }
  const [none, full] = [rest, listed as unknown as Crawl]
  assert.equal(alike(measure(none), measure(full), 'warning'), false)
  const missing = technicalAudit(none).stats.flatMap(({ code }) =>
    auditRules[code].category === 'sitemap' ? [{ code }] : [],
  )
  const triage = missing.reduce(sorted, untouched)
  assert.ok(alike(measure(none, triage), measure(full, triage), 'warning'))
  assert.equal(
    Object.keys(measure(none, triage).blind).some((code) => code.startsWith('sitemap')),
    false,
  )
})

test('what is ignored is neither new nor resolved, and an own control can be both', async () => {
  const [before, after] = [
    await visit({ ...broken, '/a': page('a', ['/perdue']), '/b': page('b') }),
    await visit({ ...broken, '/': page('accueil', ['/a', '/b', '/blog/c'], 'Bienvenue à toutes') }),
  ]
  const changes = (triage: Triage, code: string, earlier = before, later = after) =>
    Object.fromEntries(
      evolve(earlier, later, triage)
        .rules()
        .filter((row) => row.code === code)
        .map(({ url, change }) => [url.slice(origin.length), change]),
    )
  assert.deepEqual(changes(untouched, code), { '/a': 'persistent', '/b': 'new' })
  assert.deepEqual(changes(sorted(untouched, { code, url: url('/b') }), code), { '/a': 'persistent' })
  // Sans le lien déjà connu, celui qui s’y ajoute rend la page fautive.
  const known = sorted(untouched, { code, target: url('/perdue') })
  assert.deepEqual(changes(known, code), { '/a': 'new' })
  assert.deepEqual(changes(sorted(untouched, { code }), code), {})
  assert.deepEqual(changes(withRule(untouched, own), 'own_1'), { '/blog/c': 'persistent', '/': 'new' })
  assert.deepEqual(changes(withRule(untouched, own), 'own_1', after, { ...before, created: at(40) }), {
    '/blog/c': 'persistent',
    '/': 'resolved',
  })
  const { parts } = evolution(evolve(before, after, withRule(untouched, own)))
  assert.deepEqual(
    parts.new.groups.map(({ code, urls }) => [code, urls]).filter(([code]) => code !== 'http_4xx'),
    [
      [code, 2],
      ['own_1', 1],
    ],
  )
})

test('with other ignored parameters, an own control on links cannot be compared', async () => {
  const [before, after] = [await visit(broken), await visit(broken, { scope: { ignore: ['ref'] } })]
  const incoming: OwnRule = { ...own, field: 'incoming', test: 'below', value: 1, title: 'Trop seule' }
  const changes = (rule: OwnRule) =>
    new Set(
      evolve(before, after, withRule(untouched, rule))
        .rules()
        .flatMap((row) => (row.code === 'own_1' ? [row.change] : [])),
    )
  assert.deepEqual([...changes(incoming)], ['unknown'])
  assert.deepEqual([...changes(own)], ['persistent'])
})

test('a planned visit stays silent on what is ignored, and names an own control', async () => {
  const [before, after] = [
    await visit({ ...broken, '/a': page('a'), '/b': page('b') }),
    await visit({ ...broken, '/': page('accueil', ['/a', '/b', '/blog/c'], 'Bienvenue à toutes') }),
  ]
  const alert = (triage?: Triage) => outcome(after, () => before, triage && (() => triage)).alert
  assert.match(alert()!, /Lien interne en erreur \(2 pages\)/)
  const calm = [{ code }, { code: 'http_4xx' }].reduce(sorted, untouched)
  assert.equal(alert(calm), undefined)
  assert.equal(alert(withRule(calm, own)), 'Nom de l’atelier absent (1 page)')
  // Un tri illisible ne retire rien à la visite, mais rien ne se dit sans lui.
  const lost = outcome(
    after,
    () => before,
    () => parseTriage('abîmé'),
  )
  assert.deepEqual(lost, {
    message:
      after.pages.length +
      ' URL · Le tri de ce site est illisible. Il vient peut-être d’une version plus récente de Sillage.',
    uncertain: true,
  })
})

test('the assistant receives neither the name nor the text of an own control', async () => {
  const [before, after] = [await visit(broken), await visit(broken)]
  const pages = before.pages.map((page) => ({ ...page, title: 'Atelier ' + page.title }))
  const counted = countChanges({ ...before, pages }, after, withRule(untouched, own))
  const prompt = evolutionPrompt(counted, 'Qu’est-ce qui a changé ?')
  assert.match(prompt, /Contrôle personnel 1/)
  assert.doesNotMatch(prompt, /Nom de l’atelier|exemple\.test/)
})

test('a correction is only checked by an audit made after it', async () => {
  const before = await visit(broken)
  const proof = (path: string, target: string) => ({ code, url: url(path), target: url(target) })
  const now = new Date(Date.parse(before.created!) + 3600_000)
  const triage = [
    proof('/a', '/perdue'),
    proof('/a', '/disparue'),
    proof('/b', '/perdue'),
    { code: 'title_missing', url: url('/blog/c') },
    { code: 'h1_missing' },
    { code: 'http_4xx' },
  ].reduce((sum, item) => mark(sum, item, now), untouched)
  const steps = (data: Crawl, from = triage) =>
    corrections(data, technicalAudit(data, from), from).map(({ progress }) => progress)
  assert.deepEqual(steps(before), Array(6).fill('pending'))
  // Marquer ne change aucun compte.
  assert.deepEqual(technicalAudit(before, triage).stats, technicalAudit(before).stats)

  day += 1
  const fixed: Site = {
    ...broken,
    '/a': page('a', ['/disparue']),
    '/b': page('b'),
    '/blog/c': page('c'),
  }
  const after = await visit(fixed)
  assert.deepEqual(steps(after), ['fixed', 'present', 'fixed', 'fixed', 'fixed', 'present'])
  // Relire deux pages prouve qu’un lien en est parti. Celui qui reste écrit a une cible à relire.
  const some = await visit(fixed, { scope: { list: ['/a', '/b'] } })
  assert.deepEqual(steps(some), ['fixed', 'unknown', 'fixed', 'unknown', 'unknown', 'unknown'])
  const more = await visit(fixed, { scope: { list: ['/a', '/b', '/disparue'] } })
  assert.deepEqual(steps(more), ['fixed', 'present', 'fixed', 'unknown', 'unknown', 'present'])
  // Une page supprimée ou redirigée n’a plus ce défaut. Une page en panne n’en dit rien.
  for (const [reply, step] of [
    [{ status: 404 }, 'fixed'],
    [{ status: 301, headers: { location: '/' } }, 'fixed'],
    [{ status: 503 }, 'unknown'],
  ] as [Reply, string][])
    assert.equal(steps(await visit({ ...fixed, '/b': reply }))[2], step, String(reply.status))
  // Une page absente de l’audit non plus.
  const gone = await visit({ ...fixed, '/': page('accueil', ['/a']) })
  assert.equal(steps(gone)[2], 'unknown')
  // Ce qui est ignoré n’attend plus de vérification.
  const calm = [{ code: 'http_4xx' }, { url: url('/b') }].reduce(sorted, triage)
  assert.equal(steps(after, calm).length, 4)
  // Un audit sans date ne prouve rien.
  assert.deepEqual(steps({ ...after, created: undefined }), Array(6).fill('pending'))
})

test('a defect that cites another example is still the same defect', async () => {
  const same = 'Atelier, le même titre partout'
  const site: Site = {
    '/': page('accueil', ['/a', '/b', '/c', '/compte', '/panier']),
    '/a': page('a', [], same),
    '/b': page('b', [], same),
    '/c': page('c', [], same),
    '/compte': { status: 302, headers: { location: '/connexion' } },
    '/panier': { status: 302, headers: { location: '/connexion' } },
    '/connexion': page('connexion'),
  }
  const before = await visit(site)
  const found = (data: Crawl, code: string, path: string, triage?: Triage) =>
    technicalAudit(data, triage).findings.find((row) => row.code === code && row.url === url(path))
  const duplicate = found(before, 'duplicate_title', '/b')!
  assert.equal(duplicate.target, url('/a'))
  const moved = found(before, 'redirect_temporary', '/compte')!
  assert.equal(moved.target, url('/connexion'))
  const triage = [duplicate, moved].reduce((sum, row) => mark(sum, row, new Date(0)), untouched)
  // La cible n’est qu’un exemple. Seule la page désigne ce constat.
  assert.deepEqual(
    triage.done.map(({ at: _, ...subject }) => subject),
    [
      { code: 'duplicate_title', url: url('/b') },
      { code: 'redirect_temporary', url: url('/compte') },
    ],
  )
  const steps = (data: Crawl, from = triage) =>
    corrections(data, technicalAudit(data, from), from).map(({ progress }) => progress)
  // /b cite maintenant /c, et /compte mène ailleurs. Rien n’est corrigé.
  const after = await visit({
    ...site,
    '/': page('accueil', ['/b', '/c', '/compte', '/panier']),
    '/a': { status: 404 },
    '/compte': { status: 302, headers: { location: '/bienvenue' } },
    '/bienvenue': page('bienvenue'),
  })
  const again = found(after, 'duplicate_title', '/b')!
  assert.equal(again.target, url('/c'))
  assert.ok(marks(triage)(again))
  assert.deepEqual(steps(after), ['present', 'present'])
  assert.ok(isEmpty([again, moved].reduce(unmark, triage)))
  const fixed = { ...site, '/b': page('b'), '/compte': page('compte') }
  assert.deepEqual(steps(await visit(fixed)), ['fixed', 'fixed'])
  // Ignorer une redirection par sa destination n’annonce pas qu’elle est corrigée.
  const login = ignore(triage, { code: 'redirect_temporary', target: url('/connexion') })
  assert.equal(found(before, 'redirect_temporary', '/panier', login), undefined)
  assert.deepEqual(steps(before, login), ['present'])
  // Un tri écrit autrement garde le même sens, et s’annule.
  const [first] = triage.done
  const old = { ...triage, done: [{ ...first, target: url('/a') }] }
  assert.deepEqual(steps(after, old), ['present'])
  assert.ok(isEmpty(unmark(old, again)))
})

test('a correction announced during a visit waits for the next one', async () => {
  const [before, fixed] = [await visit(broken), await visit({ ...broken, '/b': page('b') })]
  const proof = { code, url: url('/b'), target: url('/perdue') }
  const triage = [proof, { code }].map((subject) => mark(untouched, subject, new Date(at(20))))
  const steps = (data: Crawl, started: number | undefined, created: number) =>
    triage.map((from) => {
      const visited = { ...data, started: started ? at(started) : undefined, created: at(created) }
      return corrections(visited, technicalAudit(visited, from), from)[0].progress
    })
  // La page a pu être lue avant sa correction.
  assert.deepEqual(steps(before, 19, 21), ['pending', 'pending'])
  assert.deepEqual(steps(before, 20, 21), ['present', 'present'])
  assert.deepEqual(steps(before, 18, 19), ['pending', 'pending'])
  // Le constat est parti. L’heure de lecture n’y change rien.
  assert.deepEqual(steps(fixed, 19, 21), ['fixed', 'pending'])
  // Un ancien audit ne connaît que sa fin.
  assert.deepEqual(steps(before, undefined, 21), ['present', 'present'])
})

test('a whole control is only corrected when the whole site was read again', async () => {
  const triage = mark(untouched, { code }, new Date(0))
  const [step] = [await visit({ ...broken, '/a': page('a'), '/b': page('b') })].map(
    (data) => corrections(data, technicalAudit(data, triage), triage)[0].progress,
  )
  assert.equal(step, 'fixed')
  const cut = await visit({ ...broken, '/a': page('a'), '/b': page('b') }, { limit: 2 })
  assert.equal(corrections(cut, technicalAudit(cut, triage), triage)[0].progress, 'unknown')
  // Un contrôle que cet audit ne pouvait pas faire non plus.
  const external = mark(untouched, { code: 'broken_external' }, new Date(0))
  const data = await visit({ '/': page('accueil', ['https://ailleurs.example/']) })
  assert.equal(corrections(data, technicalAudit(data, external), external)[0].progress, 'unknown')
})

test('decisions replace each other, and each limit says what to do instead', () => {
  const target = { code, url: url('/a') }
  const once = ignore(ignore(untouched, target), { ...target })
  assert.deepEqual(once.ignored, [target])
  assert.ok(isEmpty(untouched))
  assert.ok(!isEmpty(once))
  assert.ok(isEmpty(restore(once, target)))
  assert.ok(!sameTarget(target, { code }))
  // Aucune décision ne modifie le tri reçu.
  assert.deepEqual(untouched, { ignored: [], done: [], rules: [] })

  const proof = { ...target, target: url('/perdue') }
  const one = mark(mark(untouched, proof, new Date(1)), proof, new Date(2))
  assert.deepEqual(one.done, [{ ...proof, at: new Date(2).toISOString() }])
  assert.equal(marks(one)(proof)?.at, new Date(2).toISOString())
  assert.equal(marks(one)({ ...target }), undefined)
  // Tout le contrôle remplace ses preuves une par une.
  const all = mark(one, { code }, new Date(3))
  assert.deepEqual(all.done, [{ code, at: new Date(3).toISOString() }])
  assert.equal(marks(all)(proof)?.at, new Date(3).toISOString())
  assert.ok(isEmpty(unmark(all, { code })))

  const full = {
    ...untouched,
    ignored: Array.from({ length: bounds.ignored }, (_, i) => ({ url: url('/' + i) })),
  }
  assert.throws(() => ignore(full, target), /Ignore plutôt le dossier ou le contrôle entier/)
  assert.equal(ignore(full, { url: url('/7') }).ignored.length, bounds.ignored)
  assert.ok(isTriage(full))
  assert.ok(!isTriage({ ...full, ignored: [{ code, path: '/' + 'a/'.repeat(1000) }] }))
  const many = Array.from({ length: bounds.done }, (_, i) => ({ code, url: url('/' + i), at: at(1) }))
  const last = mark({ ...untouched, done: many }, target)
  assert.equal(last.done.length, bounds.done)
  assert.deepEqual(last.done[0].url, url('/1'))
})

test('an own control keeps its place and its code, and leaves with its decisions', () => {
  assert.equal(nextCode(untouched), 'own_1')
  let triage = withRule(untouched, own)
  triage = withRule(triage, { ...own, code: nextCode(triage), title: 'Deuxième' })
  assert.deepEqual(
    triage.rules.map(({ code }) => code),
    ['own_1', 'own_2'],
  )
  triage = withRule(triage, { ...own, title: 'Renommé' })
  assert.deepEqual(
    triage.rules.map(({ title }) => title),
    ['Renommé', 'Deuxième'],
  )
  triage = mark(ignore(ignore(triage, { code: 'own_1' }), { code }), { code: 'own_1', url: url('/') })
  const left = withoutRule(triage, 'own_1')
  assert.deepEqual([left.ignored, left.done, left.rules.length], [[{ code }], [], 1])
  // Le code d’un contrôle supprimé ne resservirait qu’à la fin de la liste.
  assert.equal(nextCode(left), 'own_3')
  const full = {
    ...untouched,
    rules: Array.from({ length: 50 }, (_, i) => ({ ...own, code: 'own_' + (i + 1) })),
  }
  assert.throws(() => withRule(full, { ...own, code: 'own_51' }), /Supprimes-en un/)
  assert.equal(withRule(full, { ...own, title: 'Changé' }).rules.length, 50)
})

test('a damaged triage is refused, never taken for an empty one', () => {
  assert.equal(parseTriage(undefined), untouched)
  assert.equal(parseTriage(null), untouched)
  const good: Triage = {
    ignored: [{ code }, { url: url('/a') }, { code, target: url('/b') }, { code, path: '/blog/' }],
    done: [
      { code, at: at(1) },
      { code, url: url('/a'), target: url('/b'), at: at(2) },
    ],
    rules: [own],
  }
  assert.deepEqual(parseTriage(JSON.parse(JSON.stringify(good))), good)
  const wrong: unknown[] = [
    'texte',
    [],
    {},
    { ...good, ignored: undefined },
    { ...good, ignored: [{}] },
    { ...good, ignored: [null] },
    { ...good, ignored: [{ code: 'Broken Link' }] },
    { ...good, ignored: [{ url: 'javascript:alert(1)' }] },
    { ...good, ignored: [{ url: url('/deux mots') }] },
    { ...good, ignored: [{ code, path: 'blog' }] },
    { ...good, ignored: [{ code, path: '/blog/', url: url('/a') }] },
    { ...good, ignored: Array(bounds.ignored + 1).fill({ code }) },
    { ...good, done: [{ url: url('/a'), at: at(1) }] },
    { ...good, done: [{ code, at: 'hier' }] },
    { ...good, done: [{ code, target: url('/b'), at: at(1) }] },
    { ...good, done: [{ code, path: '/blog/', at: at(1) }] },
    { ...good, rules: [own, own] },
    { ...good, rules: [{ ...own, field: 'inconnu' }] },
  ]
  for (const value of wrong)
    assert.throws(() => parseTriage(value), /Le tri de ce site est illisible/, JSON.stringify(value))
})

test('an agent sees what is set aside, and which corrections were announced', async () => {
  const data = await visit(broken)
  let triage = ignore(ignore(untouched, { code: 'http_4xx' }), { code, url: url('/b') })
  triage = mark(
    triage,
    { code, url: url('/a'), target: url('/perdue') },
    new Date(Date.UTC(2027, 0, 5)),
  )
  triage = withRule(triage, { ...own, field: 'incoming', test: 'below', value: 5, title: 'Peu liée' })
  const view = auditView(data, undefined, createQuery(data), 'history', triage)
  const overview = view.overview({})
  assert.deepEqual(overview.ignored, { rules: 1, findings: 3 })
  assert.deepEqual(overview.corrections, { pending: 1 })
  assert.equal(overview.health, measure(data, triage).health)
  assert.equal(overview.ruleCount, Object.keys(auditRules).length + 1)
  const mine = overview.categories.find(({ category }) => category === 'own')
  assert.deepEqual(mine, {
    category: 'own',
    rules: 1,
    withFindings: 1,
    affectedUrls: 4,
    withUnknown: 0,
  })
  const listed = view.catalog({ category: 'own' }).rows[0]
  assert.equal(listed.title, 'Peu liée')
  assert.ok(!('linked' in listed))
  const [whole] = view.catalog({ code: 'http_4xx' }).rows
  assert.deepEqual([whole.affected, whole.ignored, whole.dismissed], [0, 2, true])
  const [part] = view.catalog({ code }).rows
  assert.deepEqual([part.affected, part.ignored, 'dismissed' in part], [1, 1, false])
  const found = view.evidence({ code })
  assert.ok('ignored' in found)
  assert.deepEqual(found.ignored, { rules: 0, findings: 1 })
  const rows = found.rows as { target?: { url: string } | null; done?: string }[]
  assert.deepEqual(
    rows.map(({ target, done }) => [target?.url, done]),
    [
      [url('/perdue'), '2027-01-05T00:00:00.000Z'],
      [url('/disparue'), undefined],
    ],
  )
  // Un seul dossier compte ses propres constats.
  const inside = view.overview({ pathPrefix: '/b' })
  assert.deepEqual(inside.ignored, { rules: 1, findings: 1 })
  assert.ok(!('corrections' in inside))
  assert.throws(() => view.overview({ category: 'autre' }), /Catégorie inconnue/)
  // Sans tri, aucune de ces lignes n’apparaît.
  const plain = auditView(data, undefined, createQuery(data), 'history')
  for (const name of ['ignored', 'corrections']) assert.ok(!(name in plain.overview({})), name)
  assert.ok(plain.catalog({ limit: 50 }).rows.every((row) => !('ignored' in row)))
})

test('a ticket says what to do, where, and how to check it, without any parameter', async () => {
  const data = await visit(broken)
  const { findings, rules } = technicalAudit(data)
  const proofs = findings.filter((row) => row.code === code)
  assert.equal(
    ticket({ rule: rules[code], proofs }, { ...data, created: '2026-12-29T12:00:00.000Z' }),
    `# Lien interne en erreur

- Site · https://exemple.test/
- Audit · 29 décembre 2026
- Gravité · Erreur, 2 pages

## À faire

Contrôle le statut de la cible. Rétablis la ressource ou remplace le lien dans le document source.

## Pages concernées

- https://exemple.test/a → https://exemple.test/perdue · Cible HTTP 404
- https://exemple.test/a → https://exemple.test/disparue · Cible HTTP 404
- https://exemple.test/b → https://exemple.test/perdue · Cible HTTP 404

## Vérifier

Relancer le crawl. Le contrôle « Lien interne en erreur » ne doit plus signaler ces pages.
`,
  )
  const many = Array.from({ length: 30 }, (_, i) => ({
    url: url(`/liste?page=${i}&jeton=SECRET-FICTIF`),
    evidence: 'HTTP 404',
  }))
  const server = { origin: 'http://localhost:4000', network: 'local' } as const
  const masked = ticket({ rule: rules[code], proofs: many }, { ...data, created: undefined, server })
  assert.doesNotMatch(masked, /SECRET|Audit ·/)
  assert.match(masked, /Site · https:\/\/exemple\.test\/, lu sur http:\/\/localhost:4000\n/)
  // Trente adresses que le masquage confond ne font qu’une ligne.
  assert.equal(masked.split('/liste').length, 2)
  assert.match(masked, /Erreur, 30 pages/)
  assert.match(masked, /Les paramètres de ces adresses sont masqués/)
  const long = Array.from({ length: 30 }, (_, i) => ({ url: url('/' + i), evidence: 'HTTP 404' }))
  const cut = ticket({ rule: rules[code], proofs: long, urls: 1200, total: 1500 }, data)
  assert.match(cut, /Erreur, 1\s200 pages/)
  assert.match(cut, /\/19 · HTTP 404\n- et 1\s480 autres dans l’audit\n/)
  assert.doesNotMatch(cut, /\/20 ·|masqués/)
  // Un chemin ne devient pas un lien vers un autre site.
  const trap = [{ url: url('/[cliquer](https://piege.example)'), evidence: 'HTTP 404' }]
  assert.match(ticket({ rule: rules[code], proofs: trap }, data), /\/%5Bcliquer%5D\(https/)
})
