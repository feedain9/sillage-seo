import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Schedules, nextRun, type Plan } from '../src/schedule.ts'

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
    db.finish(j.id, 'OK', 42, start - 1)
    const late = new Date(2027, 2, 29, 9).getTime()
    assert.equal(db.due(late)?.auditId, 42)
    assert.equal(db.claim(j.id, late).next, new Date(2027, 2, 30, 8, 15).getTime())
    assert.equal(db.due(late), undefined)
    assert.throws(() => db.claim(j.id, late))
    assert.throws(() => db.update({ action: 'remove', id: j.id }))
    assert.equal(db.finish(j.id, 'Erreur', undefined, late).state, 'failed')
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
    ]) {
      assert.throws(() => db.update({ action: 'add', plan: { ...plan, ...bad } as Plan }, start - 1))
    }
    db.update({ action: 'add', plan }, start - 1)
    assert.throws(() => db.update({ action: 'add', plan }, start - 1))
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
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
