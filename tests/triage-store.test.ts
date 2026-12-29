import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readTriage, storedTriage, triagePath, writeTriage } from '../src/triage-store.ts'
import { ignore, untouched } from '../src/triage.ts'

const site = 'https://exemple.test/'
const code = (code: string) => ignore(untouched, { code })
function temp(task: (dir: string, path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'sillage-tri-'))
  try {
    task(dir, triagePath(join(dir, 'sillage.sqlite')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('each site keeps its own triage in a private file next to the history', () =>
  temp((dir, path) => {
    assert.equal(path, join(dir, 'tri.json'))
    assert.equal(readTriage(path, site), untouched)
    assert.ok(!existsSync(path))
    writeTriage(path, site, code('broken_link'))
    writeTriage(path, 'https://autre.test/fr/?a=1', code('title_missing'))
    assert.deepEqual(readTriage(path, 'https://exemple.test/guide'), code('broken_link'))
    // Un autre protocole ou un autre port est un autre site.
    for (const elsewhere of ['http://exemple.test/', 'https://exemple.test:8443/'])
      assert.equal(storedTriage(path, elsewhere), undefined)
    assert.equal(statSync(path).mode & 0o777, 0o600)
    // Tout rétablir reste une décision. Le tri de l’autre application ne doit pas revenir.
    writeTriage(path, site, untouched)
    assert.deepEqual(storedTriage(path, site), untouched)
    assert.deepEqual(readTriage(path, 'https://autre.test/'), code('title_missing'))
    // Aucun brouillon ne reste à côté.
    assert.deepEqual(readdirSync(dir), ['tri.json'])
    for (const seed of ['', 'exemple.test', 'file:///tmp'])
      assert.throws(() => readTriage(path, seed), /Adresse du site invalide/)
    assert.throws(() => writeTriage(path, site, { ignored: [] }), /illisible/)
  }))

test('a damaged file is told and never replaced', () =>
  temp((dir, path) => {
    const strange = JSON.stringify({ [new URL(site).origin]: { ignored: [], done: [], rules: ['?'] } })
    for (const text of ['', '[]', '{"https://exemple.test"', 'null', strange]) {
      writeFileSync(path, text)
      assert.throws(() => readTriage(path, site), /illisible/, text)
      assert.throws(() => writeTriage(path, site, code('noindex')), /illisible/, text)
      assert.equal(readFileSync(path, 'utf8'), text)
    }
    // Un site illisible ne gêne pas les autres.
    writeTriage(path, 'https://autre.test/', code('noindex'))
    assert.deepEqual(readTriage(path, 'https://autre.test/'), code('noindex'))
    assert.throws(() => readTriage(path, site), /version plus récente/)
    rmSync(path)
    symlinkSync(join(dir, 'ailleurs.json'), path)
    assert.throws(() => writeTriage(path, site, code('noindex')), /illisible/)
    assert.ok(!existsSync(join(dir, 'ailleurs.json')))
  }))
