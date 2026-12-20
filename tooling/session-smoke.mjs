import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import executable from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'sillage-sessions-'))
const bin = join(profile, '.local', 'bin')
const log = join(profile, 'calls')
const built = process.argv[2]
const versions = { claude: '92.4.5', codex: '91.2.3' }
const marker = 'compte-fictif@example.test'
const question = 'Montre les 301'
const errors = []
let app
delete process.env.ELECTRON_RUN_AS_NODE

async function installFixtures() {
  await mkdir(bin, { recursive: true })
  await writeFile(log, '')
  for (const [id, version] of Object.entries(versions)) {
    await writeFile(
      join(bin, id),
      `#!/bin/sh
set -eu
case "$*" in
  --version) echo "${id} ${version}"; exit 0 ;;
  *"auth status"*) echo '{"loggedIn":true,"email":"${marker}"}'; exit 0 ;;
  *"login status"*) echo '${marker}' >&2; test -f "$HOME/codex-login"; exit 0 ;;
  *" -p "*|"-p "*|"exec "*) ;;
  *) exit 2 ;;
esac
echo '${id}' >> "$HOME/calls"
/bin/cat > "$HOME/${id}.prompt"
if [ '${id}' = claude ]; then
  echo '{"type":"result","subtype":"success","is_error":false,"result":"Résultat fictif claude"}'
else
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Résultat fictif codex"}}'
  echo '{"type":"turn.completed"}'
fi
`,
      { mode: 0o700 },
    )
  }
}

async function start() {
  app = await electron.launch({
    executablePath: built ? resolve(built, 'Contents/MacOS/Sillage') : executable,
    args: [
      ...(built ? [] : [resolve('dist/app')]),
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    env: { HOME: profile, TMPDIR: profile, PATH: bin + ':/usr/bin:/bin' },
    timeout: 20000,
  })
  const win = await app.firstWindow({ timeout: 15000 })
  win.on('pageerror', (e) => errors.push(e.message))
  win.setDefaultTimeout(10000)
  await win.getByText('maison-orme.test', { exact: true }).waitFor()
  // Retirer les chemins système ajoutés pour Finder. Aucun envoi sans le double de test attendu.
  await app.evaluate(
    ({ dialog }, { profile, bin }) => {
      if (process.env.HOME !== profile) throw new Error('Profil inattendu')
      process.env.PATH = bin
      globalThis.previews = []
      dialog.showMessageBox = async (_window, options) => {
        globalThis.previews.push(options)
        const allowed = globalThis.allowOnce
        globalThis.allowOnce = undefined
        if (allowed === 'local') return { response: options.buttons.indexOf('Analyse locale') }
        if (!allowed || !options.message.includes(allowed) || process.env.PATH !== bin)
          return { response: 0 }
        return { response: options.buttons.indexOf('Envoyer') }
      }
    },
    { profile, bin },
  )
  return win
}

const mode = (win) => win.locator('.composer form button[aria-expanded]')
const option = (win, name) => win.locator('.options button').filter({ hasText: new RegExp('^' + name) })
async function selected(win, name) {
  await mode(win).filter({ hasText: name }).waitFor()
}
async function ask(win, id) {
  if (id) {
    const status = await win.evaluate(() => window.sillage.providers())
    assert.ok(!JSON.stringify(status).includes(marker))
    assert.ok(status.some((s) => s.id === id && s.version === versions[id] && s.connected))
    await app.evaluate(
      (_e, name) => {
        globalThis.allowOnce = name
      },
      id === 'claude' ? 'Claude Code' : 'Codex',
    )
  }
  const input = win.getByLabel('Question', { exact: true })
  await input.fill(question)
  await input.press('Enter')
  if (id) {
    await win
      .locator('.turn')
      .getByText('Résultat fictif ' + id, { exact: true })
      .waitFor()
    const preview = await app.evaluate(() => globalThis.previews.at(-1))
    const prompt = await readFile(join(profile, id + '.prompt'), 'utf8')
    assert.ok(prompt.includes(question) && preview.detail.includes(prompt))
    assert.ok(!prompt.includes('maison-orme.test') && !JSON.stringify(preview).includes(marker))
  }
  await win.locator('.composer form button[aria-expanded]:enabled').waitFor()
  assert.ok(!(await win.locator('body').innerText()).includes(marker))
}

try {
  await installFixtures()
  let win = await start()
  await selected(win, 'Claude Code')
  await ask(win)
  const previews = await app.evaluate(() => globalThis.previews)
  assert.equal(previews.length, 1)
  assert.ok(previews[0].detail.includes(question) && previews[0].message.includes('Claude Code'))
  assert.equal(previews[0].cancelId, 0)
  assert.equal(previews[0].defaultId, 0)
  assert.deepEqual(previews[0].buttons, ['Annuler', 'Envoyer', 'Analyse locale'])
  assert.equal(await win.locator('.turn').count(), 0)
  assert.equal(await readFile(log, 'utf8'), '')
  await app.evaluate(() => {
    globalThis.allowOnce = 'local'
  })
  await ask(win)
  await win.getByText('2 sur 24 URL', { exact: true }).waitFor()
  await selected(win, 'Claude Code')
  assert.equal(await win.locator('.turn').count(), 1)
  assert.equal(await app.evaluate(() => globalThis.previews.length), 2)
  assert.equal(await readFile(log, 'utf8'), '')
  await ask(win, 'claude')

  await mode(win).click()
  await option(win, 'Codex').filter({ hasText: 'Se connecter' }).waitFor()
  assert.equal(await option(win, 'Ollama').count(), 0)
  await writeFile(join(profile, 'codex-login'), '')
  await win.getByTitle('Actualiser les connexions').click()
  await option(win, 'Codex')
    .filter({ hasText: /Connecté(?:\s|$)/ })
    .click()
  await selected(win, 'Codex')
  await ask(win, 'codex')
  assert.equal(await readFile(log, 'utf8'), 'claude\ncodex\n')

  await app.close()
  win = await start()
  await selected(win, 'Codex')
  // La disparition du compte choisi doit préserver la préférence sans solliciter Claude.
  await rm(join(profile, 'codex-login'))
  await mode(win).click()
  const pinned = option(win, 'Codex').filter({ hasText: 'Se connecter' })
  await pinned.waitFor()
  assert.equal(await pinned.getAttribute('aria-pressed'), 'true')
  await mode(win).click()
  await selected(win, 'Analyse locale')
  await win.locator('.login code').getByText('codex login', { exact: true }).waitFor()
  await ask(win)
  await win.getByText('2 sur 24 URL', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 0)
  await writeFile(join(profile, 'codex-login'), '')
  await win.locator('.login').getByRole('button', { name: 'Vérifier', exact: true }).click()
  await selected(win, 'Codex')
  await mode(win).click()
  await option(win, 'Analyse locale').click()
  await selected(win, 'Analyse locale')
  await app.close()
  win = await start()
  await selected(win, 'Analyse locale')
  await mode(win).click()
  await option(win, 'Codex').filter({ hasText: 'Connecté' }).waitFor()
  assert.equal(await option(win, 'Analyse locale').getAttribute('aria-pressed'), 'true')
  await mode(win).click()
  assert.ok(!(await win.evaluate(() => JSON.stringify(localStorage))).includes(marker))
  await ask(win)
  await win.getByText('2 sur 24 URL', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 0)
  assert.equal(await readFile(log, 'utf8'), 'claude\ncodex\n')
  assert.deepEqual(errors, [])
  console.log(
    'OK · sessions CLI fictives, aperçu, refus, mode local, reconnexion et préférence après relance',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
