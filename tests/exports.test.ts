import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { defaultRule, type Comparison } from '../src/contracts.ts'
import { exportComparison } from '../src/exports.ts'
import { writePrivate } from '../src/private-file.ts'

const source = 'https://site.test/?external=secret'
const target = 'https://site.test/fiches?token=secret#ancre'
const diff: Comparison = {
  seed: source,
  check: 'links404',
  before: '2026-01-01T00:00:00.000Z',
  after: '2026-01-02T00:00:00.000Z',
  partial: false,
  notes: [`Page consultée ${source}`],
  rows: [{ source, target, change: 'new', before: 200, after: 404, reason: `Cible ${target}` }],
}

test('JSON et CSV masquent les URL après calcul sans altérer la comparaison', () => {
  const rule = { ...defaultRule, name: `Vérifier ${source}` }
  const before = structuredClone(diff)
  for (const format of ['csv', 'json'] as const) {
    const masked = exportComparison(diff, rule, format, true)
    assert.doesNotMatch(masked, /secret|token=|#ancre/)
    assert.match(masked, /https:\/\/site\.test\/fiches/)
    const full = exportComparison(diff, rule, format, false)
    assert.ok(full.includes(source))
    assert.ok(full.includes(target))
  }
  const report = JSON.parse(exportComparison(diff, rule, 'json', true))
  assert.equal(report.rows[0].before, 200)
  assert.equal(report.rows[0].after, 404)
  assert.equal(report.redacted, true)
  assert.deepEqual(report.verdict, { status: 'fail', count: 1, threshold: 0 })
  assert.ok(report.verification)
  assert.deepEqual(diff, before)
})

test('les cellules CSV neutralisent les formules et échappent les guillemets', () => {
  for (const prefix of [
    '=',
    '+',
    '-',
    '@',
    '  =',
    '\t',
    '\n',
    '\r',
    '\u200b=',
    '＝',
    '＋',
    '＠',
    '－',
  ]) {
    const reason = prefix + 'SUM("a,b")'
    const csv = exportComparison(
      { ...diff, rows: [{ ...diff.rows[0], reason }] },
      { ...defaultRule, name: '=2+2' },
      'csv',
      true,
    )
    assert.ok(csv.includes(`"'${prefix}SUM(""a,b"")"`))
    assert.ok(csv.includes(`"'=2+2"`))
    assert.ok(csv.endsWith('\r\n'))
  }
})

test('un CSV sans différence conserve le verdict et les réserves de couverture', () => {
  const csv = exportComparison(
    { ...diff, rows: [], partial: true, notes: ['Capture incomplète'] },
    defaultRule,
    'csv',
    true,
  )
  assert.match(csv, /"unknown"/)
  assert.match(csv, /"Capture incomplète"/)
  assert.equal(csv.trimEnd().split('\r\n').length, 2)
})

// Ce fichier du système est à root et accepte toutes les écritures. Le compte root pourrait le changer.
const root = process.getuid?.() === 0
test('un export refuse le fichier d’un autre compte, même ouvert à tous', { skip: root }, () =>
  assert.rejects(writePrivate('/dev/null', 'audit'), /appartient à un autre compte/),
)

test('un export qui remplace un fichier ouvert à tous redevient privé', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sillage-export-'))
  const path = join(folder, 'audit.csv')
  const mode = async () => (await stat(path)).mode & 0o777
  try {
    await writePrivate(path, 'premier export, plus long')
    assert.equal(await mode(), 0o600)
    await chmod(path, 0o644)
    await writePrivate(path, 'second')
    assert.equal(await mode(), 0o600)
    assert.equal(await readFile(path, 'utf8'), 'second')
    // Un fichier à soi mais illisible, puis un lien dont la cible a disparu.
    await chmod(path, 0o200)
    await writePrivate(path, 'troisième')
    assert.equal(await mode(), 0o600)
    assert.equal(await readFile(path, 'utf8'), 'troisième')
    await rm(path)
    await symlink(path, path + '.lien')
    await writePrivate(path + '.lien', 'quatrième')
    assert.equal(await readFile(path, 'utf8'), 'quatrième')
    assert.equal(await mode(), 0o600)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
