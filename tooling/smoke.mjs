import { _electron as electron } from 'playwright-core'
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import executable from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'sillage-smoke-'))
delete process.env.ELECTRON_RUN_AS_NODE
let app
try {
  const built = process.argv[2]
  app = await electron.launch({
    executablePath: built ? resolve(built, 'Contents/MacOS/Sillage') : executable,
    args: [
      ...(built ? [] : ['-r', resolve('tooling/discret.cjs'), resolve('dist/app')]),
      '--user-data-dir=' + profile,
    ],
    env: { TMPDIR: profile, HOME: profile, PATH: '/usr/bin:/bin' },
    timeout: 20000,
  })
  const win = await app.firstWindow({ timeout: 15000 })
  // Exclure les CLI du Mac des essais du chat local, même si Finder les détecte.
  await app.evaluate((_electron, dir) => {
    if (process.env.HOME !== dir) throw new Error('Profil inattendu')
    process.env.PATH = dir
  }, profile)
  const errors = []
  win.on('pageerror', (e) => errors.push(e.message))
  win.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text())
  })
  win.setDefaultTimeout(5000)
  await win.getByText('maison-orme.test', { exact: true }).waitFor()
  // Tapée dès que le champ existe, avant le premier audit, l’adresse reste en place.
  await win.addInitScript(() => {
    new MutationObserver((_, observer) => {
      const field = document.querySelector('[aria-label="Adresse du site"]')
      if (!field) return
      observer.disconnect()
      field.focus()
      document.execCommand('insertText', false, 'exemple.test')
    }).observe(document, { childList: true, subtree: true })
  })
  await win.reload()
  await win.getByText('24 sur 24 URL').waitFor()
  assert.equal(await win.getByLabel('Adresse du site').inputValue(), 'exemple.test')
  const shot = async (label) => {
    if (process.env.SILLAGE_SHOTS)
      await win.screenshot({
        animations: 'disabled',
        scale: 'css',
        path: join(process.env.SILLAGE_SHOTS, label + '.png'),
      })
  }
  await shot('accueil')
  const click = (name) => win.getByRole('button', { name, exact: true }).click()
  // Un écran fermé rend le clavier au bouton qui l’a ouvert.
  const returned = async (name) => {
    const button = win.getByRole('button', { name, exact: true })
    assert.ok(await button.evaluate((el) => el === document.activeElement), name)
  }
  await click('Options du crawl')
  await win.getByLabel('Rendu JavaScript').check()
  await win.getByLabel('Sitemap XML').fill('/sitemap.xml')
  await win.getByLabel('Images, CSS et JavaScript').check()
  await shot('options')
  await click('Annuler')
  await returned('Options du crawl')
  await click('Maillage')
  await win.getByRole('button', { name: 'Recentrer sur /collection', exact: true }).first().click()
  await win.locator('.mapCenter h2').getByText('/collection', { exact: true }).waitFor()
  await shot('maillage')
  await click('Liens à ajouter')
  await win.getByText('3 pages la citent').waitFor()
  await click('Liens à ajouter vers /nuancier')
  await win.getByText('« nuancier sur mesure »').waitFor()
  await shot('liens')
  await click('Chaînes et boucles')
  await win.locator('.mapMain h2').getByText('Chaîne de 2 redirections', { exact: true }).waitFor()
  await click('Boucles')
  await win.locator('.mapMain h2').getByText('Boucle de redirection', { exact: true }).waitFor()
  await click('Sitemap')
  await click('Sans lien entrant')
  await win.getByRole('button', { name: 'Inspecter /livraison-impression' }).waitFor()
  await shot('sitemap')
  await click('Retour au crawl')
  await returned('Maillage')
  await click('Y a-t-il des contenus dupliqués ?')
  await click('Voir les contenus dupliqués')
  await win.locator('.mapMain h2').getByText('2 pages au texte identique', { exact: true }).waitFor()
  await click('Inspecter /livraison')
  await win.getByRole('dialog').getByText('/livraison', { exact: true }).waitFor()
  await click('Fermer la fiche')
  await click('Nouvelle discussion')
  console.log(
    'OK · options, maillage, liens à ajouter, chaîne, boucle, sitemap, chat sur les doublons et fiche',
  )

  await win.getByText('Quelles pages pointent vers des 404 ?').click()
  await win.getByText('4 sur 24 URL').waitFor()
  await win.getByText('/collection', { exact: true }).click()
  await win.getByText('Liens cassés · 1', { exact: true }).waitFor()
  await shot('preuve')
  await win.getByRole('button', { name: 'Fermer la fiche' }).click()
  await win.getByRole('button', { name: 'Créer une règle' }).click()
  await win.getByText('Régression détectée').waitFor()
  const rows = win.locator('.diffRow')
  assert.equal(await rows.count(), 6)
  await rows.first().getByRole('button').click()
  await win.getByText('La cible de ce lien est passée en 404.').waitFor()
  await shot('comparaison')
  await win.getByRole('button', { name: /Nouveaux/ }).click()
  assert.equal(await rows.count(), 2)
  await win.getByText('Tout voir').click()
  await win.getByLabel('Nombre maximal').fill('2')
  await win.getByText('Contrôle réussi').waitFor()
  // Only the OS file pickers are substituted, never the application's IPC or file operations.
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_win, opts) => ({
      canceled: false,
      filePath: dir + '/' + opts.defaultPath,
    })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir + '/sillage-regle.json'] })
  }, profile)
  await win.getByText('Enregistrer la règle').click()
  await win.getByText('Règle enregistrée').waitFor()
  const read = (name) => readFile(join(profile, name), 'utf8')
  const saved = JSON.parse(await read('sillage-regle.json'))
  assert.equal(saved.threshold, 2)
  assert.equal(saved.check, 'links404')
  await win.getByLabel('Contrôle SEO').selectOption('title')
  await win.getByText('Régression détectée').waitFor()
  await win.getByRole('button', { name: 'Charger' }).click()
  await win.getByText('Contrôle réussi').waitFor()
  await win.getByRole('button', { name: 'CSV', exact: true }).click()
  await win.getByText('Rapport CSV exporté').waitFor()
  assert.match(await read('sillage-comparaison.csv'), /lampe-iris/)
  // Le fichier remplacé était lisible par tout le Mac. L’export ne l’est plus.
  await writeFile(join(profile, 'sillage-comparaison.json'), 'ancien', { mode: 0o644 })
  await win.getByRole('button', { name: 'JSON', exact: true }).click()
  await win.getByText('Rapport JSON exporté').waitFor()
  assert.equal((await stat(join(profile, 'sillage-comparaison.json'))).mode & 0o777, 0o600)
  const report = JSON.parse(await read('sillage-comparaison.json'))
  assert.deepEqual(report.rule, saved)
  assert.equal(report.rows.length, 6)
  assert.equal(report.redacted, true)
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  await win.getByRole('button', { name: 'Comparer' }).click()
  await win.getByText('Régression détectée').waitFor()
  await win.keyboard.press('Escape')
  await returned('Comparer')
  await win.getByLabel('Question', { exact: true }).fill('Quels liens vers des 404 sont nouveaux ?')
  await win.getByLabel('Question', { exact: true }).press('Enter')
  await win.getByText(/2 liens vers 1 cible/).waitFor()
  await win.getByText('Voir la comparaison').click()
  await win.getByText('Tout voir').waitFor()
  assert.equal(await rows.count(), 2)
  await win.keyboard.press('Escape')
  console.log('OK · filtres, seuils, enregistrement et relecture de règle, exports JSON et CSV')
  await win.getByLabel('Question', { exact: true }).fill('Pages en noindex')
  await win.getByLabel('Question', { exact: true }).press('Enter')
  await win.getByText('2 sur 24 URL').waitFor()
  await win.getByRole('button', { name: 'Analyse locale' }).click()
  await win.locator('.modelTabs').getByRole('button', { name: 'Codex' }).waitFor()
  await win.locator('.modelTabs').getByRole('button', { name: 'Claude Code' }).waitFor()
  await win.keyboard.press('Escape')
  // Un serveur de ce Mac s’explore. L’adresse où un hébergeur range ses clés reste refusée.
  await win.getByLabel('Adresse du site').fill('http://169.254.169.254/')
  await win.getByText('Lancer le crawl').click()
  await win.getByText('ne peut pas être explorée').waitFor()
  if (process.env.SILLAGE_LIVE_TEST === '1') {
    await win.getByLabel('Adresse du site').fill('https://www.iana.org/')
    await win.getByLabel('Limite du crawl').selectOption('1')
    await win.getByText('Lancer le crawl').click()
    await win.locator('h1').getByText('www.iana.org', { exact: true }).waitFor({ timeout: 30000 })
    await win.getByText('Internet Assigned Numbers Authority', { exact: true }).waitFor()
    await win.getByText('Démonstration', { exact: true }).click()
    await win.getByText('24 sur 24 URL').waitFor()
    await win.locator('.saved strong').click()
    await win.getByText('1 sur 1 URL').waitFor()
    console.log('OK · crawl HTTPS IANA et relecture SQLite')
  }
  assert.deepEqual(errors, [])
  console.log('OK · demo, chat, filtres, fiche, fournisseurs et contrôle de l’origine')
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
