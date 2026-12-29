// Explorer depuis la fenêtre un vrai serveur HTTP de cet ordinateur, puis le comparer au site en ligne.
// Le chemin d’une application construite peut suivre la commande.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import executable from 'electron'
import { crawlWithTransport } from '../src/crawler.ts'
import { History } from '../src/history.ts'

delete process.env.ELECTRON_RUN_AS_NODE
const site = 'https://www.boutique.example'
const profile = await mkdtemp(join(tmpdir(), 'sillage-serveur-'))
// La version en ligne renvoie encore vers une page supprimée. Le serveur contient la correction.
const html = (path, online) =>
  ({
    '/': `<title>Boutique</title><link rel="canonical" href="${site}/"><a href="/guide">Guide</a><a href="${online ? '/supprimee' : '/lente'}">Suite</a>`,
    '/guide': `<title>Guide</title><link rel="canonical" href="${site}/guide"><script src="/app.js"></script>`,
    '/lente': '<title>Page lente</title>',
  })[path]
const requests = []
let slow = true
const server = createServer(async (req, res) => {
  requests.push(req.url)
  // Un serveur de développement compile souvent la page à la première demande.
  if (slow) await new Promise((next) => setTimeout(next, req.url === '/lente' ? 3000 : 120))
  if (req.url === '/app.js') {
    res.setHeader('content-type', 'text/javascript')
    return res.end('document.title = "Guide hydraté"')
  }
  const body = html(req.url)
  res.statusCode = body ? 200 : 404
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.end(body)
})
await new Promise((next) => server.listen(0, 'localhost', next))
const host = 'localhost:' + server.address().port

const archive = async (seed, created, { server, agent } = {}) => {
  const transport = async (url) => {
    const body = html(new URL(url).pathname, !agent)
    return { status: body ? 200 : 404, body }
  }
  const data = await crawlWithTransport(seed, transport, { server })
  const history = new History(join(profile, 'sillage.sqlite'))
  try {
    return history.archive({ ...data, created, ...(agent && { agent }) })
  } finally {
    history.close()
  }
}
// Un autre site, vérifié sur un serveur avant d’être en ligne.
const other = 'https://vitrine.example/'
const early = { origin: 'http://localhost:4999', network: 'local' }
const draft = await archive(other, '2026-11-01T10:00:00.000Z', { server: early })
await archive(other, '2026-11-02T10:00:00.000Z')
// Un agent a revérifié celui-ci après la visite de la personne.
const revised = 'https://atelier.example/'
const own = await archive(revised, '2026-11-03T10:00:00.000Z')
const checked = await archive(revised, '2026-11-04T10:00:00.000Z', { agent: 'Codex' })
const plain = await archive(site + '/guide', '2026-11-30T10:00:00.000Z')
const first = await archive(site + '/', '2026-12-01T10:00:00.000Z')

const errors = []
const built = process.argv[2]
let app
try {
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
  const click = (name) => win.getByRole('button', { name, exact: true }).click()
  const address = win.getByLabel('Adresse du site')
  const chip = win.locator('.served')
  // Le nom accessible reste le même à toutes les largeurs. Le texte disparaît sous 1 190 px.
  const served = () => chip.getAttribute('aria-label')
  const count = (n) => win.getByText(`${n} sur ${n} URL`).waitFor()
  const shot = async (label) => {
    if (process.env.SILLAGE_SHOTS)
      await win.screenshot({
        animations: 'disabled',
        scale: 'css',
        path: join(process.env.SILLAGE_SHOTS, label + '.png'),
      })
  }
  await count(3)

  // L’audit d’un serveur ne devient pas d’office la référence du site en ligne.
  await win.locator('.saved').filter({ hasText: 'vitrine.example' }).first().click()
  await win.getByText(other, { exact: true }).waitFor()
  await click('Comparer')
  await win.getByRole('heading', { name: 'Choisis l’audit de référence' }).waitFor()
  const reference = win.getByLabel('Crawl de référence')
  assert.equal(await reference.inputValue(), '')
  await shot('serveur-reference')
  await reference.selectOption(String(draft))
  await win.getByText('Contrôle réussi').waitFor()
  assert.equal(await reference.locator('option').count(), 1)
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  console.log('OK · référence d’un autre serveur choisie à la main')

  // L’audit de la personne sert de référence à celui de l’agent, qui l’a suivi.
  const after = win.getByLabel('Crawl à contrôler')
  await win.locator('.saved').filter({ hasText: 'atelier.example' }).last().click()
  await win.getByText(revised, { exact: true }).waitFor()
  await click('Comparer')
  await win.getByText('Contrôle réussi').waitFor()
  assert.equal(await reference.inputValue(), String(own))
  assert.equal(await after.inputValue(), String(checked))
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  await win.getByPlaceholder('Pose une question').fill('Quels liens vers des 404 sont résolus ?')
  await win.keyboard.press('Enter')
  await win.getByText('ou ouvre un audit plus récent s’il y en a un').waitFor()
  await win.getByText('Voir la comparaison').click()
  await win.locator('.resolved[aria-pressed=true] strong').getByText('1', { exact: true }).waitFor()
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  console.log('OK · premier audit comparé d’office à celui d’un agent')

  await address.fill(host)
  await click('Lancer le crawl')
  await win.getByText('2 / 20', { exact: true }).waitFor()
  await win.getByText(`http://${host}/guide`, { exact: true }).waitFor()
  await click('Suspendre')
  await win.getByText(`En pause · 2 / 20 URL · www.boutique.example sur ${host}`).waitFor()
  await shot('serveur-pause')
  requests.length = 0
  slow = false
  await click('Reprendre')
  await win.getByText(`${site}/ · Servi par http://${host}`).waitFor()
  await count(3)
  // La reprise ne redemande ni la page de départ ni celles déjà lues.
  assert.deepEqual(requests, ['/robots.txt', '/lente'])
  await win.locator('.heading').getByText('Serveur local', { exact: true }).waitFor()
  await win.locator('.saved.chosen').getByText(`sur ${host}`).waitFor()
  assert.equal(await address.inputValue(), site + '/')
  assert.equal(await served(), 'Serveur http://' + host)
  await shot('serveur-accueil')
  await win.getByText('/guide', { exact: true }).click()
  await win.getByRole('dialog').getByText(`Servie par http://${host}/guide`).waitFor()
  await click('Fermer la fiche')
  console.log('OK · serveur saisi sans http, adresse publique retrouvée, pause et reprise')

  await click('Comparer')
  await win.getByText('Contrôle réussi').waitFor()
  assert.equal(await win.getByLabel('Crawl de référence').inputValue(), String(first))
  await win.locator('.summary .resolved strong').getByText('1', { exact: true }).waitFor()
  await win.getByText(`Le second audit porte sur le serveur local ${host}.`).waitFor()
  await shot('serveur-comparaison')
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  await click('Quels liens vers des 404 sont nouveaux ?')
  await win.getByText(/Je compte 0 liens? vers 0 cibles? par rapport au crawl précédent/).waitFor()
  await click('Outils')
  await click('Audit technique')
  await win.getByText(/Pages lues sur le serveur local .* sans autre preuve/).waitFor()
  await shot('serveur-technique')
  await click('Retour au crawl')
  console.log('OK · correction comparée au site en ligne, réserves affichées')

  // Une autre adresse laisse ce serveur de côté. Le même site le retrouve.
  await address.fill('https://autre.test/')
  assert.equal(await chip.count(), 0)
  await address.fill('www.boutique.example')
  assert.equal(await served(), 'Serveur http://' + host)
  for (const [width, text] of [
    [1370, 'sur ' + host],
    [1080, ''],
  ]) {
    const resize = ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 680)
    await app.evaluate(resize, width)
    await win.waitForFunction((width) => window.innerWidth === width, width)
    assert.equal(await chip.innerText(), text)
    assert.equal(await chip.locator('svg').first().isVisible(), !text)
  }
  await click('Options du crawl')
  await win.getByLabel('Rendu JavaScript').check()
  await shot('serveur-options')
  await win.getByLabel('Serveur à explorer').fill(host + '/fr')
  await click('Appliquer')
  await click('Lancer le crawl')
  await win.getByText('Indique l’adresse du serveur sans chemin').waitFor()
  await click('Options du crawl')
  await win.getByLabel('Serveur à explorer').fill(host)
  await click('Appliquer')
  await address.fill(site + '/guide')
  await click('Lancer le crawl')
  await win.getByText('Guide hydraté', { exact: true }).waitFor()
  await count(1)
  // La visite en ligne de cette page n’a pas exécuté ses scripts. Aucune ne sert de référence à l’autre.
  await click('Comparer')
  await win.getByText('Les audits précédents n’ont pas lu le site de la même façon.').waitFor()
  await after.selectOption(String(plain))
  await win.getByRole('heading', { name: 'Un deuxième crawl est nécessaire' }).waitFor()
  assert.equal(await win.getByRole('alert').count(), 0)
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  // Une troisième, sans les scripts, retrouve la première. La deuxième reste dans la liste, grisée.
  await click('Options du crawl')
  await win.getByLabel('Rendu JavaScript').uncheck()
  await click('Appliquer')
  await click('Lancer le crawl')
  await win.getByText('Guide', { exact: true }).waitFor()
  await click('Comparer')
  await win.getByText(`Le second audit porte sur le serveur local ${host}.`).waitFor()
  assert.equal(await reference.inputValue(), String(plain))
  const scripted = reference.locator('option:disabled')
  assert.equal(await scripted.getAttribute('value'), String(first + 2))
  assert.match(await scripted.textContent(), /Rendu JavaScript$/)
  await win.getByRole('button', { name: 'Retour au crawl' }).click()
  console.log('OK · serveur choisi dans les options, comparaison dans le même mode de rendu')

  // Cette page n’annonce aucune adresse publique. Google n’a rien à mesurer.
  await address.fill(host + '/lente')
  await click('Lancer le crawl')
  await win.getByText(`http://${host}/lente`, { exact: true }).first().waitFor()
  await win.getByText('Page lente', { exact: true }).waitFor()
  await click('Outils')
  await click('Google')
  await win.getByText(`Cet audit porte sur http://${host}, sans adresse publique`).waitFor()
  assert.equal(await win.getByRole('button', { name: /Mesurer|Importer/ }).count(), 0)
  await shot('serveur-google')
  await click('Retour au crawl')
  console.log('OK · serveur sans adresse publique, mesures Google expliquées')

  await address.fill(site + '/guide')
  await click('Options du crawl')
  await win.getByLabel('Serveur à explorer').fill(host)
  await click('Appliquer')
  await new Promise((next) => server.close(next).closeAllConnections())
  await click('Lancer le crawl')
  await win.getByText(`http://${host} ne répond pas. Démarre le serveur`).waitFor()
  await click('Retirer le serveur')
  assert.equal(await chip.count(), 0)
  assert.deepEqual(errors, [])
  console.log('OK · serveur arrêté expliqué, retour au site en ligne')
} catch (error) {
  const body = app?.windows()[0]?.locator('body')
  console.error((await body?.innerText({ timeout: 2000 }).catch(() => ''))?.slice(0, 1200))
  throw error
} finally {
  await app?.close()
  server.closeAllConnections()
  server.close()
  await rm(profile, { recursive: true, force: true })
}
