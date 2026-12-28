import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import executable from 'electron'
import { _electron as electron } from 'playwright-core'

const seed = 'https://migration.test/'

// 0.1 did not store dates, rule versions or per-page coverage inside snapshots.
function page(path, status, targets = []) {
  return {
    url: seed + path,
    status,
    depth: path ? 1 : 0,
    title: path || 'Accueil',
    description: '',
    h1: [],
    canonical: '',
    noindex: false,
    contentType: 'text/html',
    redirect: '',
    error: '',
    links: targets.map((target) => target.url),
  }
}

function legacy(id, day, truncated, ...targets) {
  const pages = [page('', 200, targets), ...targets]
  return {
    id,
    seed,
    created: `2025-03-${day}T12:00:00.000Z`,
    total: pages.length,
    snapshot: JSON.stringify({ seed, pages, truncated }, null, 2),
  }
}

const originals = [
  legacy(7, 10, true, page('stable', 404), page('retabli', 404)),
  legacy(24, 11, false, page('produit', 200), page('stable', 404), page('retabli', 404)),
  legacy(53, 12, false, page('produit', 404), page('stable', 404), page('retabli', 200)),
]

function seedDatabase(path) {
  const db = new DatabaseSync(path)
  try {
    db.exec(`CREATE TABLE audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, seed TEXT NOT NULL, created TEXT NOT NULL,
      total INTEGER NOT NULL, snapshot TEXT NOT NULL)`)
    const insert = db.prepare('INSERT INTO audits(id,seed,created,total,snapshot) VALUES(?,?,?,?,?)')
    for (const row of originals) insert.run(row.id, row.seed, row.created, row.total, row.snapshot)
  } finally {
    db.close()
  }
}

function verifyDatabase(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const rows = db.prepare('SELECT id,seed,created,total,snapshot FROM audits ORDER BY id').all()
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      originals,
    )
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM audit_metadata WHERE rules_version = '0.1'").get().n,
      3,
    )
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM audit_links WHERE kind = 'navigation'").get().n,
      8,
    )
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
}

const profile = await mkdtemp(join(tmpdir(), 'sillage-migration-'))
const database = join(profile, 'sillage.sqlite')
delete process.env.ELECTRON_RUN_AS_NODE
let app
try {
  seedDatabase(database)
  const built = process.argv[2]
  app = await electron.launch({
    executablePath: built ? resolve(built, 'Contents/MacOS/Sillage') : executable,
    args: [
      ...(built ? [] : ['-r', resolve('tooling/discret.cjs'), resolve('dist/app')]),
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    env: { HOME: profile, PATH: '/usr/bin:/bin', TMPDIR: profile, TZ: 'UTC' },
    timeout: 20000,
  })
  const directory = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.equal(await realpath(directory), await realpath(profile))
  const win = await app.firstWindow({ timeout: 15000 })
  const errors = []
  win.on('pageerror', (error) => errors.push(error.message))
  await win.route(/^https?:/, async (route) => {
    errors.push('Requête réseau inattendue')
    await route.abort()
  })
  win.setDefaultTimeout(5000)
  await win.locator('h1').getByText('migration.test', { exact: true }).waitFor()
  await win.getByRole('button', { name: 'Comparer', exact: true }).click()
  const before = win.getByLabel('Crawl de référence')
  const after = win.getByLabel('Crawl à contrôler')
  const rows = win.locator('.diffRow')
  const verdict = (text) => win.getByRole('status').getByText(text, { exact: true }).waitFor()
  async function checkRow(target, state, codes) {
    const row = rows.filter({ has: win.getByText('/' + target, { exact: true }) })
    assert.equal(await row.locator('.state').innerText(), state)
    assert.deepEqual(await row.locator('.codes span').allTextContents(), codes)
  }

  await verdict('Régression détectée')
  assert.equal(await before.inputValue(), '24')
  assert.equal(await after.inputValue(), '53')
  assert.deepEqual(await before.locator('option').evaluateAll((opts) => opts.map((o) => o.value)), [
    '24',
    '7',
  ])
  assert.equal(await rows.count(), 3)
  await checkRow('produit', 'Nouveau', ['200', '404'])
  await checkRow('stable', 'Persistant', ['404', '404'])
  await checkRow('retabli', 'Résolu', ['404', '200'])

  // The missing link in a truncated 0.1 capture cannot establish a regression.
  await before.selectOption('7')
  await verdict('Résultat incertain')
  assert.equal(await after.inputValue(), '53')
  await win.getByText(/Couverture partielle du premier audit/).waitFor()
  await checkRow('produit', 'Non vérifié', ['—', '404'])
  await checkRow('stable', 'Persistant', ['404', '404'])
  await checkRow('retabli', 'Résolu', ['404', '200'])
  await rows.filter({ hasText: '/produit' }).getByRole('button').click()
  await win.getByText('Source initiale absente ou liste de liens incomplète.').waitFor()
  assert.match(await win.locator('.proof small').innerText(), /10 mars 2025.*12 mars 2025/)

  await before.selectOption('24')
  await verdict('Régression détectée')
  await checkRow('produit', 'Nouveau', ['200', '404'])

  // The oldest audit has no earlier reference. A stale verdict must not remain visible.
  await after.selectOption('7')
  await win.getByRole('heading', { name: 'Aucun audit comparable avant celui-ci' }).waitFor()
  assert.equal(await before.isDisabled(), true)
  assert.equal(await before.inputValue(), '')
  assert.equal(await win.getByRole('status').count(), 0)
  assert.equal(await rows.count(), 0)

  await after.selectOption('53')
  await verdict('Régression détectée')
  assert.equal(await before.inputValue(), '24')
  assert.equal(await after.inputValue(), '53')
  await checkRow('produit', 'Nouveau', ['200', '404'])
  assert.deepEqual(errors, [])
  await app.close()
  app = undefined
  verifyDatabase(database)
  console.log(
    'OK · migration 0.1 → 0.4, comparaison #24 → #53, référence partielle #7, absence de référence et snapshots intacts',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
