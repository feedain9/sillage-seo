import { Schedules } from '../src/schedule.ts'
import { _electron as electron } from 'playwright-core'
import { build } from 'esbuild'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import executable from 'electron'
import { pending } from '../src/checkpoint.ts'
import { crawlWithTransport } from '../src/crawler.ts'
import { History } from '../src/history.ts'
const profile = await mkdtemp(join(tmpdir(), 'sillage-worker-'))
const dir = join(profile, 'app')
const database = join(profile, 'sillage.sqlite')
const checkpoint = join(profile, 'en-cours.sqlite')
let current
const errors = []
async function open() {
  current = await electron.launch({
    executablePath: executable,
    args: [
      '-r',
      resolve('tooling/discret.cjs'),
      dir,
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    env: { HOME: profile, TMPDIR: profile, PATH: '/usr/bin:/bin' },
    timeout: 20000,
  })
  const win = await current.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.setDefaultTimeout(7500)
  return win
}
const click = (win, name) => win.getByRole('button', { name, exact: true }).click()
try {
  await cp(resolve('dist/app'), dir, { recursive: true })
  await build({
    entryPoints: ['desktop/worker.ts'],
    outfile: join(dir, 'worker.cjs'),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    plugins: [
      {
        name: 'test-transport',
        setup(tool) {
          tool.onResolve({ filter: /crawler\.ts$/ }, (args) =>
            args.importer.endsWith('/desktop/worker.ts')
              ? { path: resolve('tooling/fixture-engine.ts') }
              : undefined,
          )
        },
      },
    ],
  })
  let win = await open()
  await win.getByText('24 sur 24 URL').waitFor()
  await win.getByLabel('Adresse du site').fill('https://hydratation.test/')
  await click(win, 'Options du crawl')
  await win.getByLabel('Sitemap XML').fill('/sitemap.xml')
  await win.getByLabel('Rendu JavaScript').check()
  await win.getByLabel('Images, CSS et JavaScript').check()
  await click(win, 'Appliquer')
  await click(win, 'Lancer le crawl')
  await win.getByText('1 / 20', { exact: true }).waitFor()
  await click(win, 'Suspendre')
  await win.getByRole('button', { name: 'Reprendre' }).waitFor()
  // Sur un Mac chargé, une deuxième page peut finir avant la pause.
  assert.ok([1, 2].includes(pending(checkpoint).total))
  assert.equal(pending(checkpoint).resources, true)
  await current.close()
  // La même visite, commencée par une version précédente, s’explique et se supprime.
  const kept = checkpoint + '.copie'
  await cp(checkpoint, kept)
  const old = new DatabaseSync(checkpoint)
  old.exec("UPDATE session SET version='0.4'")
  old.close()
  win = await open()
  await win.getByText(/hydratation\.test vient d’une autre version de Sillage/).waitFor()
  assert.equal(await win.getByRole('button', { name: 'Reprendre' }).count(), 0)
  await click(win, 'Lancer le crawl')
  await win.getByText('Supprime le crawl en pause avant une nouvelle visite.').waitFor()
  await current.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  await click(win, 'Supprimer la progression')
  await win.getByText(/vient d’une autre version/).waitFor({ state: 'detached' })
  assert.equal(pending(checkpoint), null)
  await current.close()
  console.log('OK · visite d’une autre version expliquée puis supprimée')
  await cp(kept, checkpoint)
  win = await open()
  await click(win, 'Reprendre')
  await win.getByText('3 sur 3 URL').waitFor()
  assert.equal(pending(checkpoint), null)
  await win.getByText('Titre hydraté', { exact: true }).waitFor()
  const history = new History(database)
  try {
    const data = history.read(history.list()[0].id)
    assert.equal(data.javascript, true)
    assert.deepEqual(data.sitemap.urls, ['https://hydratation.test/catalogue'])
    assert.deepEqual(
      data.pages.map((p) => p.title),
      ['Titre hydraté', 'suite', 'catalogue'],
    )
    assert.deepEqual(data.reasons, [])
    assert.deepEqual(
      data.pages.flatMap((p) => p.resources.checked).map(({ url, status }) => [url, status]),
      [['https://hydratation.test/hydrate.js', 200]],
    )
  } finally {
    history.close()
  }
  console.log(
    'OK · visite JS, fichiers contrôlés, pause, fermeture complète, reprise SQLite, sitemap et liens découverts dans le DOM',
  )
  await click(win, 'Options du crawl')
  assert.equal(await win.getByLabel('Images, CSS et JavaScript').isChecked(), true)
  await win.getByLabel('Rendu JavaScript').uncheck()
  await win.getByLabel('Sitemap XML').fill('')
  await click(win, 'Appliquer')
  await click(win, 'Outils')
  await click(win, 'Planification')
  await win.getByLabel('Limite d’URL').fill('3')
  // Les réglages de l’audit ouvert, sans ceux qu’une visite sans personne devant ne peut pas suivre.
  await win.locator('.planner .configure').click()
  for (const label of ['Rendu JavaScript', 'Images, CSS et JavaScript'])
    assert.equal(await win.getByLabel(label).isChecked(), true, label)
  assert.equal(await win.getByLabel('Sitemap XML').inputValue(), 'https://hydratation.test/sitemap.xml')
  for (const label of ['Serveur à explorer', 'Mot de passe'])
    assert.equal(await win.getByLabel(label).count(), 0, label)
  await click(win, 'Appliquer')
  await click(win, 'Planifier')
  await win.getByText('Chaque jour · 3 URL · JS, XML, Fichiers').waitFor()
  await click(win, 'Mettre en pause')
  // Enregistrée, la saisie n’est plus un brouillon. Refusée, elle le reste.
  const reopened = async () => {
    await click(win, 'Retour au crawl')
    await click(win, 'Outils')
    await click(win, 'Planification')
    return win.getByLabel('Limite d’URL').inputValue()
  }
  assert.notEqual(await reopened(), '3')
  await win.getByLabel('Limite d’URL').fill('3')
  await click(win, 'Planifier')
  await win.getByText('Cette visite est déjà prévue.').waitFor()
  assert.equal(await reopened(), '3')
  await current.close()
  win = await open()
  await click(win, 'Outils')
  await click(win, 'Planification')
  await click(win, 'Réactiver')
  await click(win, 'Exécuter maintenant')
  await win.getByText(/· 3 URL · Aucune nouvelle erreur$/).waitFor()
  await click(win, 'Ouvrir l’audit')
  await win.getByText('Titre hydraté', { exact: true }).waitFor()
  assert.equal(pending(checkpoint), null)
  await click(win, 'Outils')
  await click(win, 'Planification')
  await click(win, 'Supprimer')
  await click(win, 'Confirmer la suppression')
  await win.getByText('Visites enregistrées · 0').waitFor()
  await click(win, 'Retour au crawl')
  console.log('OK · planification, pause, redémarrage, visite, archivage et suppression')
  await current.close()
  const jobs = new Schedules(join(profile, 'planification.sqlite'))
  const now = Date.now()
  jobs.update(
    {
      action: 'add',
      plan: {
        seed: 'https://hydratation.test/',
        start: now - 60000,
        cadence: 'weekly',
        javascript: false,
        limit: 1,
      },
    },
    now - 120000,
  )
  const broken = 'https://casse.test/'
  const later = { start: now + 86400000, cadence: 'daily', javascript: false, limit: 20 }
  jobs.update({ action: 'add', plan: { seed: broken, ...later } }, now)
  jobs.close()
  // Un audit d’avant, où la seconde page répondait encore.
  const body = '<title>Page</title><a href="/second">Suite</a>'
  const healthy = await crawlWithTransport(broken, async () => ({ status: 200, body }), { limit: 20 })
  const past = new History(database)
  past.archive({ ...healthy, created: new Date(now - 86400000).toISOString() })
  past.close()
  win = await open()
  await click(win, 'Outils')
  await click(win, 'Planification')
  await win
    .locator('.job')
    .getByText(/· 1 URL · Première mesure avec ces réglages$/)
    .waitFor({ timeout: 15000 })
  const job = win.locator('.job').filter({ hasText: broken })
  await job.getByRole('button', { name: 'Exécuter maintenant' }).click()
  const news = 'Lien interne en erreur (1 page), Erreur HTTP 4xx (1 page)'
  await job.getByText('2 URL · Nouveau · ' + news).waitFor()
  assert.deepEqual(await current.evaluate(() => globalThis.events), [
    `notification « Nouveau sur casse.test » → ${news}`,
  ])
  await click(win, 'Retour au crawl')
  const banner = win.locator('.notice.warn')
  await banner.getByText('Nouveau sur casse.test').waitFor()
  await banner.getByRole('button', { name: 'Voir', exact: true }).click()
  const part = win.locator('.trackTiles [aria-pressed=true]')
  await part.getByText('Problèmes apparus').waitFor()
  assert.match(await part.innerText(), /2\s+sur 2\s+pages/)
  await banner.waitFor({ state: 'detached' })
  await click(win, 'Retour au crawl')
  console.log('OK · alerte d’une visite planifiée, notification et suivi des deux audits')
  await click(win, 'Outils')
  await click(win, 'Planification')
  const weekly = win.locator('.job').filter({ hasText: 'https://hydratation.test/' })
  await weekly.getByRole('button', { name: 'Ouvrir l’audit' }).click()
  await win.getByText('Titre initial', { exact: true }).waitFor()
  await click(win, 'Outils')
  await click(win, 'Serveur MCP')
  const manual = win.locator('.mcpManual .connectorRow>code')
  await win.getByRole('button', { name: 'Codex', exact: true }).click()
  await manual.filter({ hasText: /--workspace$/ }).waitFor()
  await win.getByLabel('Source MCP').selectOption('history')
  assert.match(await manual.innerText(), /--history .* --id \d+$/)
  await click(win, 'Retour au crawl')
  console.log(
    'OK · visite automatique rattrapée au démarrage et avertissement de changement des réglages',
  )
  await win.getByLabel('Adresse du site').fill('https://volume.test/')
  await win.getByLabel('Limite du crawl').selectOption('10000')
  const started = performance.now()
  await click(win, 'Lancer le crawl')
  await win.getByText('10000 sur 10000 URL').waitFor({ timeout: 90000 })
  const elapsed = performance.now() - started
  assert.equal(await win.locator('button.row').count(), 100)
  await click(win, 'Page suivante')
  await win.getByText('/100', { exact: true }).waitFor()
  await win.getByLabel('Rechercher', { exact: true }).fill('Page 9999')
  await win.getByText('1 sur 10000 URL').waitFor()
  await click(win, 'Maillage')
  await win.getByLabel('Rechercher une URL ou un titre').fill('Page 9999')
  await click(win, 'Voir /9999')
  await click(win, 'Inspecter la page')
  await win.getByRole('dialog').getByText('/9999', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'OK · 10 000 URL en ' +
      Math.round(elapsed) +
      ' ms (simulation), archivage, pagination, recherche, graphe et fiche',
  )
} catch (error) {
  if (current)
    console.error(
      (
        await current
          .windows()[0]
          ?.locator('body')
          .innerText({ timeout: 2000 })
          .catch(() => '')
      )?.slice(0, 1000),
    )
  throw error
} finally {
  await current?.close()
  await rm(profile, { recursive: true, force: true })
}
