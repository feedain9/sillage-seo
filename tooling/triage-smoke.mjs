// Trier les problèmes d’un site dans la fenêtre, puis retrouver ce tri après un redémarrage et une visite.
// Le chemin d’une application construite peut suivre la commande.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import executable from 'electron'
import { crawlWithTransport } from '../src/crawler.ts'
import { History } from '../src/history.ts'

delete process.env.ELECTRON_RUN_AS_NODE
const site = 'https://www.boutique.example'
const profile = await mkdtemp(join(tmpdir(), 'sillage-tri-'))
const file = join(profile, 'tri.json')
// La première visite trouve un lien cassé dans /guide, que /soldes cite sans le lier. À la seconde, il est
// corrigé, mais /soldes et /promo ont disparu.
const pages = {
  avant: {
    '/': '<title>Boutique</title><a href="/guide">Guide</a><a href="/soldes">Soldes</a><a href="/promo">Promo</a>',
    '/guide': '<title>Guide des tailles</title><a href="/ancienne?jeton=fictif">Ancienne page</a>',
    '/soldes': '<title>Soldes</title><p>Vois le guide des tailles.</p>',
    '/promo': '<title>Promo</title>',
  },
  après: {
    '/': '<title>Boutique</title><a href="/guide">Guide</a><a href="/soldes">Soldes</a><a href="/promo">Promo</a>',
    '/guide': '<title>Guide des tailles</title>',
  },
}
async function archive(visit, created) {
  const transport = async (url) => {
    const body = pages[visit][new URL(url).pathname]
    return { status: body ? 200 : 404, body }
  }
  const data = await crawlWithTransport(site + '/', transport)
  const history = new History(join(profile, 'sillage.sqlite'))
  try {
    history.archive({ ...data, started: created, created })
  } finally {
    history.close()
  }
}

const errors = []
const built = process.argv[2]
let app
async function open() {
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
  const win = await app.firstWindow()
  win.on('pageerror', (e) => errors.push(e.message))
  win.setDefaultTimeout(8000)
  // Le presse-papiers de la personne devant ce Mac ne change pas.
  await win.evaluate(() => {
    navigator.clipboard.writeText = async (text) => void (window.copied = text)
  })
  const click = (name) => win.getByRole('button', { name, exact: true }).click()
  const see = (text) => win.getByText(text).first().waitFor()
  const shot = async (label) => {
    if (process.env.SILLAGE_SHOTS)
      await win.screenshot({
        animations: 'disabled',
        scale: 'css',
        path: join(process.env.SILLAGE_SHOTS, label + '.png'),
      })
  }
  const control = async (code) => {
    await win.getByLabel('Rechercher un contrôle').fill(code)
    await win.locator('.auditControl > button').click()
  }
  await win.getByText(/\d+ sur \d+ URL/).waitFor()
  await click('Outils')
  await click('Audit technique')
  return { win, click, see, shot, control }
}
/** Tri enregistré, une fois qu’il contient ce qu’on attend. Il s’écrit juste après l’affichage. */
async function saved(ready) {
  for (const end = Date.now() + 5000; ;) {
    const sites = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))
    if (sites[site] && ready(sites[site])) return sites[site]
    assert.ok(Date.now() < end, 'tri enregistré · ' + JSON.stringify(sites))
    await new Promise((next) => setTimeout(next, 30))
  }
}

try {
  await archive('avant', '2026-12-01T10:00:00.000Z')
  {
    const { win, click, see, shot, control } = await open()
    await see(/^Sur 126 contrôles/)
    await click('Créer un contrôle')
    await win.getByLabel('Valeur', { exact: true }).fill('Boutique')
    await see('Signale 3 pages sur 4 dans cet audit.')
    await win.getByLabel('Nom', { exact: true }).fill('Titre sans la marque')
    await win.getByLabel('Gravité', { exact: true }).selectOption('error')
    await shot('tri-controle')
    await click('Créer')
    await win.getByText('own_1', { exact: true }).waitFor()
    assert.equal(await win.locator('.auditControl').count(), 127)
    const { rules } = await saved((sorted) => sorted.rules.length)
    assert.deepEqual(rules, [
      {
        code: 'own_1',
        title: 'Titre sans la marque',
        severity: 'error',
        field: 'title',
        test: 'lacks',
        value: 'Boutique',
      },
    ])
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    // Un lien corrigé, et une page à laisser de côté pour tous les contrôles.
    await control('broken_link')
    await win.getByLabel(`Fait · /guide → ${site}/ancienne?jeton=fictif`).check()
    await see('1 à vérifier au prochain crawl')
    await win.getByLabel('Rechercher un contrôle').fill('')
    await control('own_1')
    await win.getByLabel('Ignorer · /promo', { exact: true }).click()
    await shot('tri-portees')
    await win.getByLabel('Ignorer cette page pour tous les contrôles').click()
    const { ignored, done } = await saved((sorted) => sorted.ignored.length)
    assert.deepEqual(ignored, [{ url: site + '/promo' }])
    const link = { code: 'broken_link', url: site + '/guide', target: site + '/ancienne?jeton=fictif' }
    assert.deepEqual([done.length, { ...done[0], at: '' }], [1, { ...link, at: '' }])
    // Un enregistrement impossible se dit, et l’écran revient à ce qui est gardé.
    await chmod(profile, 0o500)
    await click('Ignorer ce contrôle')
    await win.getByRole('alert').getByText('Le tri n’a pas pu s’enregistrer.').waitFor()
    await win.getByRole('button', { name: 'Ignorer ce contrôle', exact: true }).waitFor()
    await chmod(profile, 0o700)
    // La fiche d’une page montre ses problèmes, et peut l’ignorer aussi.
    await click('Retour au crawl')
    await win.locator('button.row').getByText('/promo', { exact: true }).click()
    const sheet = win.getByRole('dialog')
    await sheet.getByText('Problèmes · 0', { exact: true }).waitFor()
    await click('Rétablir cette page')
    await sheet.getByRole('button', { name: /Titre sans la marque/ }).waitFor()
    await saved((sorted) => !sorted.ignored.length)
    await shot('tri-fiche')
    await click('Ignorer cette page')
    await saved((sorted) => sorted.ignored.length)
    // Une idée de lien s’ignore comme un constat. Elle garde sa place jusqu’à la prochaine ouverture.
    await click('Fermer la fiche')
    await click('Liens à ajouter')
    await see('« Guide des tailles »')
    await click('Ignorer le lien depuis /soldes')
    await win.getByRole('button', { name: 'Rétablir le lien depuis /soldes', exact: true }).waitFor()
    const [, idea] = (await saved((sorted) => sorted.ignored.length === 2)).ignored
    assert.deepEqual(idea, { code: 'link_idea', url: site + '/soldes', target: site + '/guide' })
    await click('Retour au crawl')
    await click('Liens à ajouter')
    await see('Tu ignores toutes les idées trouvées dans cet audit.')
    await see(/^1 idée ignorée/)
    await shot('tri-liens')
    // Une page ignorée pour tous les contrôles emporte ses idées. Le bouton dit tout ce qu’il rend.
    await click('Retour au crawl')
    await win.locator('button.row').getByText('/soldes', { exact: true }).click()
    await click('Ignorer cette page')
    await saved((sorted) => sorted.ignored.length === 3)
    await click('Fermer la fiche')
    await click('Liens à ajouter')
    await click('Voir ce que tu ignores')
    await shot('tri-portee-lien')
    await click('Rétablir partout · /soldes')
    await win.getByRole('button', { name: 'Rétablir le lien depuis /soldes', exact: true }).waitFor()
    assert.deepEqual((await saved((sorted) => sorted.ignored.length === 2)).ignored[1], idea)
    await app.close()
  }
  console.log('OK · contrôle créé, constat marqué fait, page et idée de lien ignorées, tri enregistré')

  // Une visite ne juge que les corrections annoncées avant elle.
  await archive('après', new Date().toISOString())
  {
    const { win, click, see, shot } = await open()
    await see('Corrections annoncées · 1 vérifiée.')
    await win.getByLabel('Voir les corrections').click()
    await see('Corrigé')
    await win.getByLabel('Voir ce que tu ignores').click()
    await see('2 décisions')
    await see('Lien à ajouter')
    await shot('tri-decisions')
    // Dans Suivi, l’erreur de /promo ne compte plus. Le lien de l’accueil vers elle reste à corriger.
    await click('Suivi')
    const tile = win.locator('.trackTiles [aria-pressed=true]')
    await tile.getByText('Problèmes apparus').waitFor()
    assert.match(await tile.innerText(), /3\s+sur 3\s+pages/)
    await win.getByRole('button', { name: /^Erreur Lien interne en erreur/ }).click()
    await click('Copier en ticket')
    const copied = await win.evaluate(() => window.copied)
    assert.match(copied, /^# Lien interne en erreur\n/)
    for (const lost of ['/soldes', '/promo'])
      assert.ok(copied.includes(`- ${site}/ → ${site}${lost} · `), copied)
    await shot('tri-ticket')
    await click('Voir dans l’audit technique')
    await win.getByText('broken_link', { exact: true }).waitFor()
    await click('Rapports')
    await see(/Constats ignorés · 1/)
    await app.evaluate(({ dialog }, dir) => {
      dialog.showSaveDialog = async (_win, opts) => ({
        canceled: false,
        filePath: dir + '/' + opts.defaultPath,
      })
    }, profile)
    await click('Exporter HTML')
    await see('Rapport HTML exporté.')
    const report = await readFile(join(profile, 'sillage-rapport.html'), 'utf8')
    assert.match(report, /Constats ignorés · 1/)
    assert.match(report, /Titre · ne contient pas « Boutique »/)
    // Le chat compte comme Suivi.
    await click('Retour au crawl')
    await click('Qu’est-ce qui a changé ?')
    await see(/[Jj]e compte 3 problèmes apparus/)
    await app.close()
  }
  console.log('OK · correction vérifiée à la visite suivante, suivi, ticket, rapport et chat triés')

  await writeFile(file, '{"https://www.boutique.example"')
  {
    const { win, see, shot } = await open()
    const alert = win.getByRole('alert')
    await alert
      .getByText('Le fichier tri.json, à côté de l’historique de Sillage, est illisible.')
      .waitFor()
    await see(/^Sur 126 contrôles/)
    assert.equal(await win.getByRole('button', { name: 'Créer un contrôle' }).isEnabled(), false)
    assert.equal(await readFile(file, 'utf8'), '{"https://www.boutique.example"')
    await shot('tri-illisible')
    // Renommé, il laisse repartir de zéro dès le retour dans la fenêtre.
    await rename(file, file + '.ancien')
    await win.evaluate(() => window.dispatchEvent(new Event('focus')))
    await alert.waitFor({ state: 'detached' })
    assert.equal(await win.getByRole('button', { name: 'Créer un contrôle' }).isEnabled(), true)
  }
  assert.deepEqual(errors, [])
  console.log('OK · tri illisible annoncé et jamais remplacé')
} catch (error) {
  const body = app?.windows()[0]?.locator('body')
  console.error((await body?.innerText({ timeout: 2000 }).catch(() => ''))?.slice(0, 2500))
  throw error
} finally {
  await chmod(profile, 0o700)
  await app?.close().catch(() => {})
  await rm(profile, { recursive: true, force: true })
}
