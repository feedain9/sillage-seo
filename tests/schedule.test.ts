import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { alertTitle, outcome } from '../src/outcome.ts'
import { Schedules, nextRun, type Plan } from '../src/schedule.ts'
import type { Crawl, Page } from '../src/types.ts'

const start = new Date(2027, 2, 24, 8, 15).getTime()
const plan: Plan = {
  seed: 'https://demo.test',
  limit: 20,
  javascript: false,
  sitemap: '/sitemap.xml',
  cadence: 'daily',
  start,
}
test('schedules coalesce missed visits, keep local time and preserve an early manual trigger', () => {
  const db = new Schedules(':memory:')
  try {
    const [j] = db.update({ action: 'add', plan }, start - 1000)
    assert.equal(j.sitemap, 'https://demo.test/sitemap.xml')
    assert.equal(db.due(start - 1), undefined)
    assert.equal(db.claim(j.id, start - 1).next, start)
    db.finish(j.id, { message: 'OK', auditId: 42 }, start - 1)
    const late = new Date(2027, 2, 29, 9).getTime()
    assert.equal(db.due(late)?.auditId, 42)
    assert.equal(db.claim(j.id, late).next, new Date(2027, 2, 30, 8, 15).getTime())
    assert.equal(db.due(late), undefined)
    assert.throws(() => db.claim(j.id, late))
    assert.throws(() => db.update({ action: 'remove', id: j.id }))
    assert.equal(db.finish(j.id, { message: 'Erreur' }, late).state, 'failed')
    assert.equal(nextRun({ ...plan, cadence: 'weekly' }, late), new Date(2027, 2, 31, 8, 15).getTime())
    db.update({ action: 'pause', id: j.id })
    assert.equal(db.due(late + 7 * 86400000), undefined)
    assert.ok(
      db.update({ action: 'enable', id: j.id }, late + 7 * 86400000)[0].next > late + 7 * 86400000,
    )
    assert.deepEqual(db.update({ action: 'remove', id: j.id }), [])
  } finally {
    db.close()
  }
})
test('schedule rejects invalid origins, credentials, duplicate or invalid times and ranges', () => {
  const db = new Schedules(':memory:')
  try {
    for (const bad of [
      { seed: 'file:///tmp' },
      { seed: 'http://127.0.0.1' },
      { seed: 'https://x:y@demo.test' },
      { sitemap: '//evil.test/' },
      { limit: 10001 },
      { start: start - 2 },
      { cadence: 'minute' },
      { mobile: 'oui' },
      { scope: { only: ['blog'] } },
    ]) {
      assert.throws(() => db.update({ action: 'add', plan: { ...plan, ...bad } as Plan }, start - 1))
    }
    db.update({ action: 'add', plan }, start - 1)
    assert.throws(() => db.update({ action: 'add', plan }, start - 1), /déjà prévue/)
  } finally {
    db.close()
  }
})
test('a planned visit keeps every crawl setting and refuses a list it could not read', () => {
  const db = new Schedules(':memory:')
  try {
    const scope = { list: ['/a', '/a?utm_source=x', '/b'], ignore: ['utm_*'] }
    const chosen = {
      ...plan,
      sitemap: undefined,
      scope,
      mobile: true,
      external: true,
      resources: false,
    }
    // La page de départ et deux adresses, car le paramètre ignoré n’en fait pas une troisième.
    const add = (more: object) => db.update({ action: 'add', plan: { ...chosen, ...more } }, start - 1)
    assert.throws(() => add({ limit: 2 }), /demande 3 URL avec la page de départ/)
    const [job] = add({
      limit: 3,
      seed: 'https://demo.test/?utm_source=mail',
      server: 'http://10.0.0.1',
    })
    const { id, enabled, next, state, message, ...kept } = job
    assert.deepEqual(kept, {
      seed: 'https://demo.test/',
      limit: 3,
      javascript: false,
      external: true,
      mobile: true,
      scope,
      cadence: 'daily',
      start,
    })
    assert.equal(db.visits()[0].scope?.list, 3)
    assert.deepEqual(db.claim(id, start).scope, scope)
    // Le même site, à la même heure, en version classique.
    assert.equal(add({ limit: 3, mobile: false }).length, 2)
  } finally {
    db.close()
  }
})
test('reopening the database records interruption and does not duplicate the claimed slot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-jobs-'))
  try {
    const path = join(dir, 'jobs.sqlite')
    let db = new Schedules(path)
    const [j] = db.update({ action: 'add', plan }, start - 1)
    db.claim(j.id, start)
    db.close()
    db = new Schedules(path)
    assert.equal(db.list()[0].state, 'failed')
    assert.equal(db.due(start + 1), undefined)
    // Un résultat qui n’a pas pu s’écrire ne bloque pas les visites suivantes.
    const later = start + 2 * 86400000
    db.claim(j.id, later)
    db.recover()
    assert.match(db.list()[0].message, /^Résultat perdu/)
    assert.equal(db.due(later + 2 * 86400000)?.id, j.id)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('an alert waits for the person, even when the next visits fail', () => {
  const db = new Schedules(':memory:')
  try {
    const [{ id }] = db.update({ action: 'add', plan }, start - 1)
    const visit = (result: Parameters<Schedules['finish']>[1]) => {
      db.claim(id, start)
      return db.finish(id, result, start).alert
    }
    const failed = (text: string) => visit({ message: text, alert: { text } })
    const found = { text: 'Lien interne en erreur (1 page)', pair: { a: 4, b: 5 } }
    assert.equal(visit({ message: '3 URL', auditId: 4 }), undefined)
    assert.deepEqual(visit({ message: '3 URL', auditId: 5, alert: found }), found)
    assert.equal(alertTitle(db.list()[0]), 'Nouveau sur demo.test')
    // Le site est en panne, puis la personne arrête une visite. Le lien cassé reste à voir.
    assert.deepEqual(failed('Le site ne répond pas.'), found)
    assert.deepEqual(visit({ message: 'Visite arrêtée.' }), found)
    // Vu, il laisse la place à l’échec suivant.
    db.claim(id, start)
    assert.throws(() => db.update({ action: 'seen', id }), /en cours/)
    db.finish(id, { message: 'Visite arrêtée.' }, start)
    assert.equal(db.update({ action: 'seen', id })[0].alert, undefined)
    failed('Le site ne répond pas.')
    assert.deepEqual(failed('Le site demande un mot de passe.'), {
      text: 'Le site demande un mot de passe.',
    })
    assert.equal(alertTitle(db.list()[0]), 'Visite en échec sur demo.test')
    // Le site répond de nouveau. Une panne finie ne reste pas à voir.
    assert.equal(visit({ message: '3 URL', auditId: 6, uncertain: true }), undefined)
    // Un lien cassé, si. Seule une visite sans doute prouve sa réparation.
    visit({ message: '3 URL', auditId: 7, alert: found })
    assert.deepEqual(visit({ message: '2 URL', auditId: 8, uncertain: true }), found)
    assert.equal('uncertain' in db.list()[0], false)
    assert.equal(visit({ message: '3 URL', auditId: 9 }), undefined)
  } finally {
    db.close()
  }
})
test('a planned visit sums up its audit against the previous one', () => {
  const site = 'https://demo.test/'
  const page = (path: string, more: Partial<Page> = {}): Page => ({
    url: site + path,
    status: 200,
    error: '',
    redirect: '',
    contentType: 'text/html',
    title: path,
    description: '',
    h1: [],
    canonical: '',
    noindex: false,
    links: [],
    depth: 0,
    ...more,
  })
  /** Un accueil, ces pages saines et ces pages disparues. */
  const crawl = (alive: string[], dead: string[] = [], more: Partial<Crawl> = {}): Crawl => ({
    seed: site,
    truncated: false,
    pages: [
      page('', { links: [...alive, ...dead].map((path) => site + path) }),
      ...alive.map((path) => page(path)),
      ...dead.map((path) => page(path, { status: 404 })),
    ],
    ...more,
  })
  const before = crawl(['a', 'b', 'c'], ['d'])
  const since = (data: Crawl, reference: Crawl | undefined = before) => outcome(data, () => reference)
  assert.deepEqual(
    outcome(before, () => undefined),
    {
      message: '5 URL · Première mesure avec ces réglages',
    },
  )
  // Les erreurs déjà là ne préviennent personne.
  assert.deepEqual(since(crawl(['a', 'b', 'c'], ['d'])), { message: '5 URL · Aucune nouvelle erreur' })
  const broken = 'Erreur HTTP 4xx (2 pages), Lien interne en erreur (1 page)'
  assert.deepEqual(since(crawl(['a'], ['b', 'c', 'd'])), {
    message: '5 URL · Nouveau · ' + broken,
    alert: broken,
  })
  assert.deepEqual(since(crawl(['a', 'b', 'c'], ['d'], { truncated: true })), {
    message: '5 URL · partiel · Comparaison partielle, sans nouvelle erreur',
    uncertain: true,
  })
  const lost = () => {
    throw new Error('Cet audit est introuvable.')
  }
  assert.deepEqual(outcome(before, lost), {
    message: '5 URL · Cet audit est introuvable.',
    uncertain: true,
  })
  // Un menu vidé ne laisse aucune erreur, seulement un site plus petit.
  assert.equal(since(crawl(['a'])).alert, '2 URL au lieu de 5')
  assert.equal(since(crawl(['a'], [], { truncated: true })).alert, undefined)
  assert.equal(since(crawl(['a', 'b'])).alert, undefined)

  const change = (data: Crawl, more: Partial<Page>) => ({
    ...data,
    pages: data.pages.map((page) => ({ ...page, ...more })),
  })
  assert.equal(
    since(change(crawl(['a', 'b', 'c'], ['d']), { noindex: true })).alert,
    '4 pages passées en noindex',
  )
  // Hier permise, la page est refusée à Googlebot. Celle d’un dossier fermé depuis toujours n’étonne pas.
  const open = change(crawl(['a', 'b', 'c']), { searchBlocked: [] })
  const closed = (count: number, reference: Crawl) => {
    const pages = open.pages.map((page, i) =>
      i < count ? { ...page, searchBlocked: ['Googlebot' as const] } : page,
    )
    return since({ ...open, pages }, reference).alert
  }
  const refused = 'Accès refusé à Googlebot ou Bingbot par robots.txt'
  assert.equal(closed(1, open), refused + ' (1 page)')
  assert.equal(closed(4, { ...open, pages: open.pages.slice(0, 3) }), refused + ' (3 pages)')
  // Au-delà de trois, la suite se compte. Le plus coûteux passe devant.
  const worst = change(crawl(['b'], ['a', 'c', 'd']), { noindex: true, searchBlocked: ['Bingbot'] })
  assert.equal(
    since(worst, open).alert,
    `2 pages passées en noindex, ${refused} (4 pages), Erreur HTTP 4xx (3 pages) et 1 autre`,
  )
})
