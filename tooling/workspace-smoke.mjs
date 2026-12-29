import { _electron as electron } from 'playwright-core'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import executable from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { readPdf } from './read-pdf.mjs'

const profile = await mkdtemp(join(tmpdir(), 'sillage-workspace-'))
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
  win.setDefaultTimeout(7500)
  const shot = async (label) => {
    if (process.env.SILLAGE_SHOTS)
      await win.screenshot({
        path: join(process.env.SILLAGE_SHOTS, label + '.png'),
        animations: 'disabled',
        scale: 'css',
      })
  }
  await win.getByText('maison-orme.test', { exact: true }).waitFor()
  const click = (name) => win.getByRole('button', { name, exact: true }).click()
  const ask = async (q, n) => {
    const box = win.getByLabel('Question', { exact: true })
    await box.fill(q)
    await box.press('Enter')
    await win.getByText(n + ' sur 24 URL', { exact: true }).waitFor()
    assert.equal(await win.locator('button.row').count(), n)
  }
  await ask('Quelles pages 200 sans description à plus de 1 clic ?', 2)
  await ask('Top 3 des pages avec le plus de liens entrants', 3)
  await shot('requete')
  await win.locator('.turn .evidence').first().click()
  await win.getByText('2 sur 24 URL').waitFor()
  await win.locator('.selectionReset').click()
  await win.getByText('24 sur 24 URL').waitFor()
  await ask('Quelles pages ont des erreurs JSON-LD ?', 1)
  await win.locator('button.row').getByText('/le-bois').waitFor()
  await click('Outils')
  await win.getByRole('heading', { name: 'Audit GEO' }).waitFor()
  await win.getByLabel('Filtre GEO').selectOption('invalid')
  await win.locator('.geoList').getByText('/le-bois').waitFor()
  await win.getByLabel('Filtre GEO').selectOption('blocked')
  await shot('geo')
  await click('Rapports')
  await win.getByLabel('Agence').fill('Atelier fictif')
  await win.getByLabel('Client').fill('Maison Orme')
  await shot('rapport')
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (_win, opts) => ({
      canceled: false,
      filePath: dir + '/' + opts.defaultPath,
    })
  }, profile)
  for (const format of ['HTML', 'PDF']) {
    await click('Exporter ' + format)
    await win.getByText('Rapport ' + format + ' exporté.').waitFor({ timeout: 20000 })
    const file = join(profile, 'sillage-rapport.' + format.toLowerCase())
    if (format === 'PDF') {
      const { about, pages } = readPdf(file)
      assert.deepEqual(
        [about.Title, pages.length],
        ['Rapport d’audit · Maison Orme · Atelier fictif', 5],
      )
    } else {
      const contents = await readFile(file, 'utf8')
      assert.match(contents, /Atelier fictif/)
      assert.doesNotMatch(contents, /<script/i)
    }
  }
  console.log('OK · questions combinées, preuves, audit GEO et rapports HTML et PDF')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 680))
  await click('Audit technique')
  await win.getByLabel('Thème du contrôle').selectOption('links')
  await win.getByLabel('Résultat du contrôle').selectOption('error')
  await win.getByLabel('Rechercher un contrôle').fill('broken_link')
  await win.getByRole('button', { name: /Lien interne en erreur/ }).click()
  assert.equal(await win.locator('.proofItem').count(), 4)
  assert.match(await win.locator('.auditProofs details').textContent(), /audit_findings.+broken_link/)
  await shot('preuves-techniques')
  await win.locator('.proofTarget button').filter({ hasText: '/lampe-iris' }).first().click()
  await win
    .getByRole('dialog')
    .getByText('https://maison-orme.test/lampe-iris', { exact: true })
    .waitFor()
  await click('Fermer la fiche')
  // La démonstration a deux visites. Le chat puis Suivi disent ce qui a changé de l’une à l’autre.
  await win.getByLabel('Question', { exact: true }).fill('Quels titres ont changé ?')
  await win.getByLabel('Question', { exact: true }).press('Enter')
  await click('Voir le suivi')
  const tile = win.locator('.trackTiles [aria-pressed=true]')
  await tile.getByText('Pages modifiées').waitFor()
  assert.match(await win.locator('.trackHead strong').innerText(), /^61\s%$/)
  await win.getByRole('button', { name: /^Titres modifiés/ }).click()
  assert.deepEqual(await win.locator('.proofEdit dt').allInnerTexts(), ['Avant', 'Après'])
  await shot('suivi')
  // Les flèches parcourent la courbe, et Échap ferme un niveau à la fois.
  const curve = win.locator('.curve')
  await curve.press('ArrowLeft')
  await curve.getByRole('status').getByText(/61\s%/).waitFor()
  await curve.press('ArrowLeft')
  await curve.getByRole('status').getByText(/65\s%/).waitFor()
  await win.getByLabel('Mesure à suivre').selectOption('http_4xx')
  await tile.press('Escape')
  assert.equal(await win.locator('.auditProofs').count(), 0)
  await tile.press('Escape')
  const names = ['Planification', 'Rapports', 'Audit GEO', 'Audit technique', 'Suivi', 'Serveur MCP']
  await click('Outils')
  for (const name of names) {
    await click(name)
    if (name === 'Audit technique') await shot('audit-technique')
    if (name === 'Serveur MCP') await shot('installation-mcp')
    assert.equal(
      await win.locator('.toolScroll').evaluate((el) => el.scrollWidth <= el.clientWidth),
      true,
      name,
    )
  }
  const { server } = await win.evaluate(() => window.sillage.mcpPaths())
  const install = win.locator('.connectorRow>code').first()
  assert.equal(await install.innerText(), "node '" + server + "' install")
  const snippet = win.locator('.mcpManual .connectorRow>code')
  await click('Codex')
  assert.match(await snippet.innerText(), /^codex mcp add sillage -- .* --workspace$/)
  await click('Claude Code')
  assert.match(
    await snippet.innerText(),
    /^claude mcp add --transport stdio --scope local sillage -- .* --workspace$/,
  )
  await click('Paradev')
  assert.match(
    await snippet.innerText(),
    /^pdev mcp add sillage --local --exposure direct -- .* --workspace$/,
  )
  const origin = win.getByLabel('Origine autorisée')
  for (const invalid of [
    'https://example.test/path',
    'https://other@example.test',
    'https://example.test/?q',
  ]) {
    await origin.fill(invalid)
    await win.getByRole('alert').waitFor()
    assert.equal(await win.locator('.connectorRow>code').count(), 2)
  }
  await origin.fill('https://example.test/')
  await win.getByLabel('Limite par crawl').selectOption('500')
  assert.equal(
    await win.locator('.connectorRow>code').nth(1).innerText(),
    "node '" + server + "' site 'https://example.test' --max-pages 500",
  )
  await shot('serveur-mcp')
  await click('JSON · stdio')
  assert.deepEqual(JSON.parse(await snippet.innerText()).mcpServers.sillage.args, [
    server,
    '--workspace',
  ])
  await win.getByLabel('Source MCP').selectOption('demo')
  await click('VS Code')
  assert.deepEqual(JSON.parse(await snippet.innerText()).servers.sillage, {
    type: 'stdio',
    command: 'node',
    args: [server, '--demo'],
  })
  console.log('OK · audit technique, preuves, Codex, Claude Code, Paradev, JSON et VS Code')
  const client = new Client({ name: 'sillage-smoke', version: '1' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [server, '--demo'],
        cwd: profile,
        env: { HOME: profile, PATH: '/usr/bin:/bin' },
      }),
    )
    const result = await client.callTool({ name: 'audit_summary', arguments: {} })
    assert.ok(!result.isError)
    assert.match(JSON.stringify(result.content), /24/)
    const proof = await client.callTool({ name: 'audit_findings', arguments: { code: 'broken_link' } })
    assert.ok(!proof.isError)
    assert.equal(proof.structuredContent.affectedUrls, 4)
    assert.match(JSON.stringify(proof.content), /lampe-iris/)
  } finally {
    await client.close()
  }
  // Échap vide la recherche, replie le contrôle ouvert, puis ferme l’écran.
  await click('Audit technique')
  const search = win.getByLabel('Rechercher un contrôle')
  await search.fill('broken_link')
  await win.locator('.auditControl > button').click()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.equal(await win.locator('.auditProofs').count(), 1)
  await search.press('Escape')
  assert.equal(await win.locator('.auditProofs').count(), 0)
  await search.press('Escape')
  const tools = win.getByRole('button', { name: 'Outils', exact: true })
  assert.ok(await tools.evaluate((button) => button === document.activeElement), 'clavier rendu')
  // Fermé depuis une case à cocher, l’écran garde ce qui a été saisi dans chaque onglet.
  const typed = {
    Planification: ['Adresse à surveiller', 'exemple.test'],
    Rapports: ['Client', 'Client fictif'],
    'Serveur MCP': ['Origine autorisée', 'https://exemple.test'],
  }
  for (const [tab, [field, value]] of Object.entries(typed)) {
    await click('Outils')
    await click(tab)
    await win.getByLabel(field).fill(value)
    await win.getByRole('button', { name: tab, exact: true }).press('Escape')
    assert.ok(await tools.isVisible(), tab)
  }
  await click('Outils')
  for (const [tab, [field, value]] of Object.entries(typed)) {
    await click(tab)
    assert.equal(await win.getByLabel(field).inputValue(), value)
  }
  await click('Retour au crawl')
  console.log('OK · un niveau fermé par appui sur Échap, clavier rendu, saisie gardée')
  await click('Analyse locale')
  assert.equal(await win.locator('.options button').filter({ hasText: 'Ollama' }).count(), 0)
  await click('Autres modèles')
  await win.locator('.options button').filter({ hasText: 'Ollama' }).click()
  if (process.env.SILLAGE_TEST_OLLAMA === '1') {
    await win.locator('.modelTrigger[data-provider=ollama]').click()
    await win.locator('.ollamaChoice').filter({ hasText: 'qwen2.5:0.5b' }).click()
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => {
        throw new Error('Confirmation inattendue dans le chat.')
      }
    })
    await ask('Montre les 301', 2)
    await win
      .locator('.turn')
      .last()
      .getByText('Ollama · Interprétation IA')
      .waitFor({ timeout: 125000 })
    console.log('OK · réponse réelle du modèle local sur données fictives')
  }
  assert.deepEqual(errors, [])
  console.log('OK · interface 1080px, serveur MCP compilé et sélecteur Ollama')
} catch (error) {
  console.error(
    (
      await app
        ?.windows()[0]
        ?.locator('body')
        .innerText({ timeout: 1500 })
        .catch(() => '')
    )?.slice(-500),
  )
  throw error
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
