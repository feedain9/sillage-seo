import { _electron as electron } from 'playwright-core'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import executable from 'electron'
import { History } from '../src/history.ts'
import { demo } from '../src/demo.ts'

const profile = await mkdtemp(join(tmpdir(), 'sillage-google-'))
delete process.env.ELECTRON_RUN_AS_NODE
let app
try {
  const seed = 'https://boutique.example.org/'
  const fixture = await demo()
  const history = new History(join(profile, 'sillage.sqlite'))
  try {
    history.save({
      seed,
      truncated: false,
      pages: [{ ...fixture.pages[0], url: seed, links: [], canonical: '' }],
    })
  } finally {
    history.close()
  }
  const built = process.argv[2]
  app = await electron.launch({
    executablePath: built ? resolve(built, 'Contents/MacOS/Sillage') : executable,
    args: [
      ...(built ? [] : ['-r', resolve('tooling/discret.cjs'), resolve('dist/app')]),
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    env: { HOME: profile, TMPDIR: profile, PATH: '/usr/bin:/bin' },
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
  await win.route(/^https?:/, async (route) => {
    errors.push('Requête réseau inattendue')
    await route.abort()
  })
  win.setDefaultTimeout(7500)
  await win.locator('h1').getByText('boutique.example.org', { exact: true }).waitFor()
  await win.getByRole('button', { name: 'Démonstration', exact: true }).click()
  await win.getByText('maison-orme.test', { exact: true }).waitFor()
  await app.evaluate(({ dialog }, dir) => {
    globalThis.googleFetches = 0
    globalThis.fetch = async () => {
      globalThis.googleFetches++
      throw new Error('Réseau interdit dans la démonstration.')
    }
    dialog.showSaveDialog = async (_win, opts) => ({
      canceled: false,
      filePath: dir + '/' + opts.defaultPath,
    })
  }, profile)
  const click = (name) => win.getByRole('button', { name, exact: true }).click()
  const panel = win.locator('.googlePanel')
  const go = async () => {
    await click('Outils')
    await click('Google')
    await panel.getByText('Données fictives', { exact: true }).waitFor()
  }
  await go()
  assert.equal(await panel.locator('tbody tr').count(), 24)
  if (process.env.SILLAGE_SHOTS)
    await win.screenshot({
      path: join(process.env.SILLAGE_SHOTS, 'google.png'),
      scale: 'css',
      animations: 'disabled',
    })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 720))
  await win.waitForFunction(() => window.innerWidth === 1080)
  assert.equal(
    await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  )
  assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  assert.equal(await win.evaluate(() => window.innerWidth), 1080)
  const view = (name) => panel.locator('.ggCards').getByRole('button', { name }).click()
  const rows = panel.locator('.ggScroll > table > tbody > tr')
  const cells = async (row = 0) =>
    (await rows.nth(row).locator('td').allTextContents()).map((text) => text.trim())
  // Chaque vue a son tableau, trié et cherchable. Le détail d’une ligne se ferme avec Échap.
  await click('Sessions')
  assert.ok(Number((await cells(0))[6]) >= Number((await cells(1))[6]))
  await view(/^En perte/)
  assert.match((await cells(0)).join(' '), /\/collection.* -\d+ /)
  await view(/^Vitesse et indexation/)
  await click('Détail de /collection')
  await panel.getByText('LCP des visiteurs mobile').waitFor()
  await win.getByRole('button', { name: 'Détail de /collection' }).press('Escape')
  await panel.getByText('LCP des visiteurs mobile').waitFor({ state: 'hidden' })
  await view(/^Presque en première page/)
  const search = win.getByLabel('Rechercher dans les mesures Google')
  await search.fill('collection sur mesure')
  assert.equal(await rows.count(), 1)
  await click('Exporter toutes les mesures en JSON')
  await win.getByText('Mesures Google exportées en JSON.').waitFor()
  const read = (name) => readFile(join(profile, 'sillage-google-demo' + name), 'utf8')
  const report = JSON.parse(await read('.json'))
  assert.equal(report.demo, true)
  assert.equal(report.redacted, true)
  assert.equal(report.rows.length, 24)
  const collection = report.rows.find((row) => row.url.endsWith('/collection'))
  assert.ok(
    collection.mobile.score && collection.desktop.score && collection.clicks && collection.sessions,
  )
  await click('Exporter ce tableau en CSV')
  await win.getByText('Mesures Google exportées en CSV.').waitFor()
  // Tout le tableau, même si une recherche en cache une partie.
  const csv = (await read('-presque-en-premiere-page.csv')).trim().split('\r\n')
  assert.match(csv[0], /"Requête","Page","Position"/)
  assert.ok(csv.length > 10)
  await click('Inspecter /collection')
  await win.getByRole('dialog').getByText('/collection', { exact: true }).waitFor()
  await click('Fermer la fiche')
  await go()
  await click('Retour au crawl')
  const ask = win.getByLabel('Question', { exact: true })
  await ask.fill('Quelles sont les opportunités SEO ?')
  await ask.press('Enter')
  await win
    .getByText(/Données fictives.*position moyenne de 4 à 15/)
    .first()
    .waitFor()
  await win.locator('.turn .evidence').first().waitFor()
  assert.equal(await app.evaluate(() => globalThis.googleFetches), 0)
  // Le parcours d’autorisation utilise un audit local, un jeton factice et des réponses en mémoire.
  const tokenPath = join(profile, 'fictif.txt')
  const fakeToken = 'jeton-fictif-aucun-acces'
  await writeFile(tokenPath, fakeToken, { mode: 0o600 })
  await app.evaluate(
    ({ dialog }, { tokenPath, seed }) => {
      globalThis.confirmations = []
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [tokenPath] })
      dialog.showMessageBox = async (_window, options) => {
        globalThis.confirmations.push(options.detail)
        return { response: globalThis.confirmations.length === 1 ? 0 : 1 }
      }
      globalThis.fetch = async (target, { body }) => {
        globalThis.googleFetches++
        const { hostname } = new URL(target)
        const { dimensions } = body ? JSON.parse(body) : {}
        if (hostname === 'www.googleapis.com')
          return Response.json({
            rows: [
              {
                keys: dimensions.length > 1 ? [seed, 'tables en bois'] : [seed],
                clicks: globalThis.googleFetches === 2 ? 10 : 12,
                impressions: 421,
                position: 5.2,
              },
            ],
          })
        if (hostname === 'analyticsdata.googleapis.com') {
          const values = { fullPageUrl: new URL(seed).host + '/', sessionSource: 'chatgpt.com' }
          return Response.json({
            rows: [
              {
                dimensionValues: dimensions.map(({ name }) => ({ value: values[name] })),
                metricValues: [{ value: '98' }],
              },
            ],
          })
        }
        if (hostname === 'searchconsole.googleapis.com')
          return Response.json({
            inspectionResult: {
              indexStatusResult: { verdict: 'PASS', coverageState: 'URL envoyée et indexée' },
            },
          })
        await globalThis.held
        if (hostname === 'pagespeedonline.googleapis.com')
          return Response.json({ lighthouseResult: { categories: { performance: { score: 0.91 } } } })
        throw new Error('Destination inattendue.')
      }
    },
    { tokenPath, seed },
  )
  await win.locator('.saved strong').first().click()
  await win.locator('h1').getByText('boutique.example.org', { exact: true }).waitFor()
  await click('Outils')
  await click('Google')
  await click('Importer un accès Google')
  await panel.getByText('Jeton OAuth chargé').waitFor()
  await win.getByRole('checkbox', { name: 'Search Console', exact: true }).check()
  await win.getByLabel('Numéro de propriété GA4').fill('123456789')
  await win.getByRole('checkbox', { name: 'Mesurer /', exact: true }).check()
  await win.getByLabel('Profil PageSpeed').selectOption('both')
  await win.getByLabel('Profil PageSpeed').press('Escape')
  await click('Outils')
  await click('Google')
  assert.equal(await win.getByLabel('Numéro de propriété GA4').inputValue(), '123456789')
  await click('Vérifier et envoyer…')
  await panel.getByText('Envoi annulé.').waitFor()
  assert.equal(await app.evaluate(() => globalThis.googleFetches), 0)
  const preview = await panel.locator('.ggPreview p').innerText()
  assert.ok(preview.includes(seed) && preview.includes('123456789'))
  // Une mesure en cours n’est pas annulée par Échap.
  await app.evaluate(() => {
    globalThis.held = new Promise((release) => (globalThis.release = release))
  })
  await click('Vérifier et envoyer…')
  await win.getByRole('button', { name: 'Arrêter la série' }).press('Escape')
  await app.evaluate(() => globalThis.release())
  await panel.getByText('Mesures reçues.').waitFor()
  // Quatre demandes à Search Console, trois à GA4, une indexation et deux analyses PageSpeed.
  assert.equal(await app.evaluate(() => globalThis.googleFetches), 10)
  const confirmations = await app.evaluate(() => globalThis.confirmations)
  assert.equal(confirmations.length, 2)
  assert.ok(confirmations.every((text) => text.startsWith(preview) && !text.includes(fakeToken)))
  assert.ok(!(await panel.innerText()).includes(fakeToken))
  assert.deepEqual(await cells(), ['/', '200', '12', '+2', '421', '5,2', '98'])
  await view(/^Vitesse et indexation/)
  assert.deepEqual(await cells(), ['/', 'Indexée · URL envoyée et indexée', '—', '91', '91', '—'])
  // Chercher les liens à ajouter d’un autre audit n’efface ni cet accès ni ces mesures.
  await click('Retour au crawl')
  await click('Démonstration')
  await click('Liens à ajouter')
  await win.getByText('Mesures Google inventées pour la démonstration.').waitFor()
  await click('Retour au crawl')
  await win.locator('.saved strong').first().click()
  await win.locator('h1').getByText('boutique.example.org', { exact: true }).waitFor()
  await click('Outils')
  await click('Google')
  await view(/^Vitesse et indexation/)
  assert.equal(await panel.locator('.ggScore').count(), 2)
  await click('Nouvelle demande')
  await panel.getByText('Jeton OAuth chargé').waitFor()
  await click('Déconnecter')
  await panel.getByText('Accès et mesures retirés de la mémoire de Sillage.').waitFor()
  assert.equal(await panel.locator('.ggScore').count(), 0)
  assert.deepEqual(errors, [])
  console.log('OK · Google en 1080 px, huit vues hors ligne, exports, fiche, chat et envoi accepté')
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
