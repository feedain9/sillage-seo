import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { agentVisits } from '../src/agents.ts'
import { demo } from '../src/demo.ts'
import { History } from '../src/history.ts'
import type { Crawl, Page } from '../src/types.ts'

function temporaryDatabase(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'sillage-history-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'history.sqlite')
}

const seed = 'https://exemple.test/'
const date = '2025-03-08T10:20:30.000Z'
const page: Page = {
  url: seed,
  status: 200,
  depth: 0,
  contentType: 'text/html',
  title: 'Accueil',
  h1: ['Titre'],
  canonical: seed,
  description: 'Exemple',
  noindex: false,
  links: [seed + 'ancien'],
  error: '',
  redirect: '',
}
const legacy: Crawl = {
  seed,
  pages: [
    page,
    { ...page, url: seed + 'ancien', depth: 1, status: 301, links: [], redirect: seed + 'nouveau' },
  ],
  truncated: true,
}

test('migrates a 0.1 database without changing snapshots, dates or identifiers', (t) => {
  const path = temporaryDatabase(t)
  const old = new DatabaseSync(path)
  const snapshot = JSON.stringify(legacy, null, 2)
  try {
    old.exec(`CREATE TABLE audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, seed TEXT NOT NULL, created TEXT NOT NULL,
      total INTEGER NOT NULL, snapshot TEXT NOT NULL)`)
    old.prepare('INSERT INTO audits VALUES(?,?,?,?,?)').run(38, seed, date, 2, snapshot)
    old.prepare('INSERT INTO audits VALUES(?,?,?,?,?)').run(41, seed, date, 2, snapshot)
  } finally {
    old.close()
  }
  for (let pass = 0; pass < 2; pass++) {
    const history = new History(path)
    try {
      assert.deepEqual(
        history.list().map((row) => [row.id, row.created]),
        [
          [41, date],
          [38, date],
        ],
      )
      assert.deepEqual(history.get(38), legacy)
      assert.deepEqual(history.read(41), { ...legacy, created: date, rulesVersion: '0.1' })
    } finally {
      history.close()
    }
  }
  const db = new DatabaseSync(path)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2)
    assert.equal(db.prepare('SELECT snapshot FROM audits WHERE id=38').get()?.snapshot, snapshot)
    assert.deepEqual(
      db
        .prepare('SELECT * FROM audit_metadata ORDER BY audit_id')
        .all()
        .map((row) => ({ ...row })),
      [38, 41].map((audit_id) => ({
        audit_id,
        rules_version: '0.1',
        truncated: 1,
        url_limit: null,
        reasons: null,
      })),
    )
    assert.equal(db.prepare('SELECT count(*) AS total FROM audit_links').get()?.total, 4)
    assert.deepEqual(
      db
        .prepare('SELECT source,target,kind FROM audit_links WHERE audit_id=38 ORDER BY source')
        .all()
        .map((row) => [row.source, row.target, row.kind]),
      [
        [seed, seed + 'ancien', 'navigation'],
        [seed + 'ancien', seed + 'nouveau', 'redirect'],
      ],
    )
  } finally {
    db.close()
  }
})

test('indexes the original crawl metadata and distinct typed links, with cascading deletion', async (t) => {
  const path = temporaryDatabase(t)
  const history = new History(path)
  const db = new DatabaseSync(path)
  try {
    const sample = await demo()
    assert.equal(sample.rulesVersion, '0.5')
    assert.ok(sample.created)
    assert.deepEqual(sample.reasons, [])
    const id = history.save(sample)
    const partial: Crawl = {
      ...sample,
      created: date,
      limit: 1,
      truncated: true,
      reasons: ['links', 'limit'],
      pages: [{ ...page, links: [seed + 'ancien', seed + 'ancien'], linksTruncated: true }],
      seed,
    }
    const next = history.save(partial)
    assert.equal(history.list()[0].created, date)
    assert.deepEqual(history.read(next), partial)
    const meta = db.prepare('SELECT * FROM audit_metadata WHERE audit_id=?')
    const edges = db.prepare('SELECT kind FROM audit_links WHERE audit_id=?')
    assert.deepEqual(
      { ...meta.get(next) },
      {
        audit_id: next,
        rules_version: '0.5',
        url_limit: 1,
        truncated: 1,
        reasons: '["links","limit"]',
      },
    )
    assert.deepEqual(
      edges.all(next).map((row) => row.kind),
      ['navigation'],
    )
    assert.ok(edges.all(id).some((row) => row.kind === 'redirect'))
    history.remove(next)
    assert.equal(meta.get(next), undefined)
    assert.equal(edges.all(next).length, 0)
    assert.throws(() => history.read(next), /introuvable/i)
    assert.deepEqual(history.read(id), sample)
    assert.ok(edges.all(id).length > 0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
    history.close()
  }
})

test('rolls back the snapshot and metadata when indexing links fails', (t) => {
  const path = temporaryDatabase(t)
  const history = new History(path)
  const db = new DatabaseSync(path)
  try {
    db.exec(`CREATE TRIGGER fail_link BEFORE INSERT ON audit_links
      BEGIN SELECT RAISE(ABORT, 'Index unavailable'); END`)
    assert.throws(() => history.save(legacy), /Index unavailable/)
    assert.deepEqual(history.list(), [])
    assert.equal(db.prepare('SELECT count(*) AS total FROM audit_metadata').get()?.total, 0)
    db.exec('DROP TRIGGER fail_link')
    assert.deepEqual(history.get(history.save(legacy)), legacy)
  } finally {
    db.close()
    history.close()
  }
})

test('la reprise après archivage réutilise la même visite et conserve les captures différentes', async (t) => {
  const path = temporaryDatabase(t)
  const data = await demo()
  const first = new History(path)
  const id = first.archive(data)
  first.close()
  const next = new History(path)
  try {
    assert.equal(next.archive(structuredClone(data)), id)
    assert.equal(next.list().length, 1)
    assert.notEqual(next.archive({ ...data, truncated: true }), id)
    assert.notEqual(next.archive({ ...data, created: '2026-12-19T11:00:00Z' }), id)
    assert.equal(next.list().length, 3)
  } finally {
    next.close()
  }
})

test('automatic comparisons use the closest earlier visit of the same URL with the same renderer', async () => {
  const db = new History(':memory:')
  try {
    const data = await demo()
    delete data.javascript
    const html = db.archive(data)
    const js = db.archive({ ...data, javascript: true })
    const second = db.archive({ ...data, javascript: false })
    assert.equal(db.baseline(data.seed, {}, second), html)
    assert.equal(db.baseline(data.seed, { javascript: true }, second), js)
    assert.equal(db.baseline(data.seed, {}), second)
    assert.equal(db.baseline(data.seed + '?foo', {}), undefined)
    assert.equal(db.baseline(data.seed, { javascript: true }, js), undefined)
    assert.deepEqual(db.modes(data.seed), [{ id: js, javascript: true }])
    assert.deepEqual(db.modes(data.seed + '?foo'), [])
    // La version mobile a sa propre suite d’audits, avec ou sans scripts.
    const phone = db.save({ ...data, mobile: true })
    const both = db.save({ ...data, javascript: true, mobile: true })
    assert.equal(db.baseline(data.seed, {}), second)
    assert.equal(db.baseline(data.seed, { mobile: true }), phone)
    assert.equal(db.baseline(data.seed, { mobile: true }, phone), undefined)
    assert.equal(db.baseline(data.seed, { javascript: true, mobile: true }), both)
    assert.deepEqual(db.modes(data.seed), [
      { id: js, javascript: true },
      { id: phone, mobile: true },
      { id: both, javascript: true, mobile: true },
    ])
    // Une liste n’a suivi aucun lien. Elle ne sert de référence que faute d’un autre audit.
    const list = db.save({ ...data, scope: { list: 2 } })
    assert.equal(db.baseline(data.seed, {}), second)
    assert.deepEqual(
      db.list().flatMap((entry) => (entry.list ? [entry.id, entry.partial] : [])),
      [list, true],
    )
    for (const id of [html, second]) db.remove(id)
    assert.equal(db.baseline(data.seed, {}), list)
  } finally {
    db.close()
  }
})

test('un serveur se compare au site en ligne, et le site jamais à un serveur', async (t) => {
  const path = temporaryDatabase(t)
  const version = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      return db.prepare('PRAGMA user_version').get()?.user_version
    } finally {
      db.close()
    }
  }
  const data = await demo()
  const on = (origin: string): Crawl => ({ ...data, server: { origin, network: 'local' } })
  const db = new History(path)
  try {
    const online = db.save(data)
    // Une version antérieure lit encore cet historique. Elle ignorerait qu’un audit vient d’ailleurs.
    assert.equal(version(), 2)
    const first = db.save(on('http://localhost:3000'))
    assert.equal(version(), 3)
    const other = db.save(on('http://localhost:4000'))
    const second = db.save(on('http://localhost:3000'))
    assert.deepEqual(
      db.list().map(({ id, server }) => [id, server]),
      [
        [second, 'http://localhost:3000'],
        [other, 'http://localhost:4000'],
        [first, 'http://localhost:3000'],
        [online, undefined],
      ],
    )
    assert.deepEqual(db.read(second).server, { origin: 'http://localhost:3000', network: 'local' })
    assert.equal(db.baseline(data.seed, {}), online)
    assert.equal(db.baseline(data.seed, {}, second, 'http://localhost:3000'), online)
    db.remove(online)
    assert.equal(db.baseline(data.seed, {}), undefined)
    assert.equal(db.baseline(data.seed, {}, second, 'http://localhost:3000'), first)
    assert.equal(db.baseline(data.seed, {}, other, 'http://localhost:4000'), undefined)
  } finally {
    db.close()
  }
  const again = new History(path)
  assert.equal(again.list().length, 3)
  again.close()
  const next = new DatabaseSync(path)
  next.exec('PRAGMA user_version = 5')
  next.close()
  assert.throws(() => new History(path), /version plus récente/)
})

test('les visites d’agents portent leur nom et les plus anciennes s’effacent, jamais celles de la personne', async (t) => {
  const site = await demo()
  const near = { origin: 'http://localhost:3000', network: 'local' } as const
  // Le premier audit d’un agent peut suivre ceux du site seul, ou celui d’un serveur.
  for (const server of [undefined, near]) {
    const path = temporaryDatabase(t)
    const db = new History(path)
    const raw = new DatabaseSync(path, { readOnly: true })
    try {
      const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString()
      const own = [0, 1].map((n) => db.save({ ...site, server, created: at(n) }))
      assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, server ? 3 : 2)
      const visit = (n: number, more: Partial<Crawl> = {}) =>
        db.save({ ...site, agent: 'Codex', created: at(n), ...more })
      const first = visit(2, { truncated: true })
      assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, 4)
      const { seed, pages } = site
      assert.deepEqual(
        { ...db.list()[0] },
        {
          id: first,
          seed,
          created: at(2),
          total: pages.length,
          agent: 'Codex',
          partial: true,
        },
      )
      assert.equal(db.list()[1].agent, undefined)
      const links = raw.prepare('SELECT count(*) AS total FROM audit_links WHERE audit_id = ?')
      assert.equal(links.get(first)?.total, 0)
      assert.ok(Number(links.get(own[0])?.total) > 0)

      // Vingt autres visites du même site, un autre site et des serveurs, chacun de leur côté.
      const other = visit(3, { seed: 'https://maison-orme.test.autre.test/' })
      const ports = [3000, 4000].map((port) => ({ ...near, origin: 'http://localhost:' + port }))
      const served = Array.from({ length: agentVisits + 1 }, (_, n) =>
        visit(4, { server: ports[n % 2], seed: n % 3 ? seed : ports[n % 2].origin + '/' }),
      )
      const last = Array.from({ length: agentVisits }, (_, n) => visit(5 + n))
      const kept = [...own, other, ...served.slice(1), ...last]
      assert.deepEqual(
        db.list().map((entry) => entry.id),
        kept.toReversed(),
      )
      assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      raw.close()
      db.close()
    }
  }
})

test('de petites vérifications n’effacent pas l’audit complet qui les précède', async () => {
  const site = await demo()
  const near = { origin: 'http://localhost:3000', network: 'local' } as const
  for (const server of [undefined, near]) {
    const db = new History(':memory:')
    try {
      const visit = (n: number, more: Partial<Crawl> = {}) => {
        const created = new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString()
        return db.save({ ...site, server, agent: 'Codex', created, ...more })
      }
      const short = { pages: site.pages.slice(0, 3), truncated: true }
      const kept = () => db.list().map((entry) => entry.id)
      const full = visit(0)
      const checks = Array.from({ length: agentVisits + 5 }, (_, n) => visit(1 + n, short))
      assert.deepEqual(kept(), [full, ...checks.slice(-agentVisits)].toReversed())
      // Le suivant prend sa place.
      const next = visit(agentVisits + 6)
      assert.deepEqual(kept(), [...checks.slice(1 - agentVisits), next].toReversed())
      // Les serveurs se partagent vingt places. Celui d’un autre projet n’y change rien d’abord.
      const last = Array.from({ length: agentVisits }, (_, n) => visit(30 + n, short))
      const other = {
        seed: 'https://autre.test/',
        server: { ...near, origin: 'http://localhost:4000' },
      }
      const away = Array.from({ length: agentVisits }, (_, n) => {
        const id = visit(60 + n, other)
        if (n === 0) assert.ok(kept().includes(next))
        return id
      })
      assert.deepEqual(kept(), [...(server ? [] : [next, ...last]), ...away].toReversed())
    } finally {
      db.close()
    }
  }
})

test('l’audit complet d’un agent reste, même quand Sillage ouvre le site sur un autre', async () => {
  const site = await demo()
  const server = { origin: 'http://localhost:3000', network: 'local' } as const
  const short = { pages: site.pages.slice(0, 3), truncated: true }
  // Un audit en ligne passe avant celui d’un serveur, et une visite de la personne avant celle d’un agent.
  for (const [own, served] of [
    [site, server],
    [{ ...site, ...short }, undefined],
  ] as const) {
    const db = new History(':memory:')
    try {
      const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString()
      const visit = (n: number, more: Partial<Crawl> = {}) =>
        db.save({ ...site, server: served, agent: 'Codex', created: at(n), ...more })
      const early = served ? [db.save({ ...own, created: at(0) })] : []
      const full = visit(1)
      const late = served ? [] : [db.save({ ...own, created: at(2) })]
      const checks = Array.from({ length: agentVisits + 1 }, (_, n) => visit(3 + n, short))
      assert.deepEqual(
        db.list().map((entry) => entry.id),
        [...early, full, ...late, ...checks.slice(1)].toReversed(),
      )
    } finally {
      db.close()
    }
  }
})

test('un audit de moins de la moitié des pages passe après un audit plus large', async () => {
  const db = new History(':memory:')
  try {
    const { seed, pages, ...rest } = await demo()
    const total = pages.length
    const find = (total: number) => db.baseline(seed, {}, undefined, null, total)
    const wide = db.save({ ...rest, seed, pages })
    // Coupée ou allée au bout, comme pendant une panne, une petite visite laisse trop d’inconnues.
    const cut = db.save({ ...rest, seed, pages: pages.slice(0, 5), truncated: true })
    const whole = db.save({ ...rest, seed, pages: pages.slice(0, 4) })
    assert.deepEqual([find(total), find(10), find(8)], [wide, cut, whole])
    db.remove(wide)
    assert.equal(find(total), whole)
  } finally {
    db.close()
  }
})
