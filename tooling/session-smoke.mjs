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
const labels = { claude: 'Claude Code', codex: 'Codex' }
const models = { claude: 'sonnet', codex: 'gpt-test' }
const marker = 'compte-fictif@example.test'
const codexCatalog = {
  id: 2,
  result: {
    data: [
      {
        id: models.codex,
        model: models.codex,
        displayName: 'GPT Test',
        description: marker,
        isDefault: true,
        hidden: false,
        defaultReasoningEffort: 'low',
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
      },
    ],
    nextCursor: null,
  },
}
const claudeCatalog = {
  type: 'control_response',
  response: {
    subtype: 'success',
    request_id: 'sillage-init',
    response: {
      account: { email: marker },
      models: [
        {
          value: 'default',
          resolvedModel: 'claude-opus-5-5',
          displayName: 'Default',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
        },
        {
          value: models.claude,
          resolvedModel: 'claude-sonnet-5-5',
          displayName: 'Sonnet',
          supportsEffort: true,
          supportedEffortLevels: ['low', 'medium', 'high'],
        },
      ],
    },
  },
}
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
  "app-server "*)
    test '${id}' = codex
    test ! -f "$HOME/no-catalog"
    while IFS= read -r line; do
      case "$line" in
        *'"initialize"'*) echo '{"id":1,"result":{}}' ;;
        *'"initialized"'*) ;;
        *'"model/list"'*) echo '${JSON.stringify(codexCatalog)}' ;;
        *) echo unexpected >> "$HOME/calls"; exit 2 ;;
      esac
    done
    exit 0 ;;
  *"--input-format stream-json"*)
    test '${id}' = claude
    IFS= read -r line
    case "$line" in
      *'"control_request"'*'"initialize"'*) echo '${JSON.stringify(claudeCatalog)}' ;;
      *) echo unexpected >> "$HOME/calls"; exit 2 ;;
    esac
    exit 0 ;;
  *" -p "*|"-p "*|"exec "*) ;;
  *) exit 2 ;;
esac
echo '${id}' >> "$HOME/calls"
printf '%s\\n' "$@" > "$HOME/${id}.args"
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
const model = (win, id) => win.getByLabel('Modèle ' + labels[id], { exact: true })
const effort = (win, id) => win.getByLabel('Réflexion ' + labels[id], { exact: true })

async function checkChoice(win, id, custom) {
  await selected(win, labels[id])
  // Le catalogue peut arriver après la sélection du compte.
  await model(win, id)
    .locator('option[value="' + models[id] + '"]')
    .waitFor({ state: 'attached' })
  const catalog = await win.evaluate((provider) => window.sillage.modelCatalog(provider), id)
  assert.equal(catalog.source, 'cli')
  assert.ok(!JSON.stringify(catalog).includes(marker))
  assert.equal(await model(win, id).inputValue(), custom ? models[id] : '')
  assert.equal(await effort(win, id).inputValue(), custom ? 'high' : '')
  if (custom) {
    const levels = await effort(win, id).evaluate((el) => Array.from(el.options, (o) => o.value))
    assert.deepEqual(levels, id === 'claude' ? ['', 'low', 'medium', 'high'] : ['', 'low', 'high'])
  }
}
async function setChoice(win, id, custom) {
  await model(win, id).selectOption(custom ? models[id] : '')
  // Changer le modèle doit réinitialiser l’effort sans autre intervention.
  assert.equal(await effort(win, id).inputValue(), '')
  if (custom) await effort(win, id).selectOption('high')
  await checkChoice(win, id, custom)
}

async function checkArguments(id, preview, custom) {
  const args = (await readFile(join(profile, id + '.args'), 'utf8')).trimEnd().split('\n')
  const values = (flag) => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []))
  assert.deepEqual(values('--model'), custom ? [models[id]] : [])
  assert.deepEqual(values('--effort'), custom && id === 'claude' ? ['high'] : [])
  const reasoning = values('-c').filter((value) => value.startsWith('model_reasoning_effort='))
  if (custom && id === 'codex') {
    assert.equal(reasoning.length, 1)
    assert.match(reasoning[0], /^model_reasoning_effort=(?:"high"|high)$/)
  } else assert.deepEqual(reasoning, [])
  assert.equal(preview.detail.includes(models[id]), custom)
  assert.equal(preview.detail.includes('high'), custom)
}

async function ask(win, id, custom = false) {
  const next = await win.locator('.turn').count()
  if (id) {
    const status = await win.evaluate(() => window.sillage.providers())
    assert.ok(!JSON.stringify(status).includes(marker))
    assert.ok(status.some((s) => s.id === id && s.version === versions[id] && s.connected))
    await app.evaluate((_e, name) => {
      globalThis.allowOnce = name
    }, labels[id])
  }
  const input = win.getByLabel('Question', { exact: true })
  await input.fill(question)
  await input.press('Enter')
  if (id) {
    const turn = win.locator('.turn').nth(next)
    await turn.getByText('Résultat fictif ' + id, { exact: true }).waitFor()
    const caption = await turn.locator('.responseModel').innerText()
    if (custom) {
      const selectedModel = await model(win, id).evaluate((el) => el.selectedOptions[0].textContent)
      assert.ok(caption.includes(selectedModel))
      assert.match(caption, /élevée/i)
    } else assert.match(caption, /par défaut/i)
    const preview = await app.evaluate(() => globalThis.previews.at(-1))
    const prompt = await readFile(join(profile, id + '.prompt'), 'utf8')
    assert.ok(prompt.includes(question) && preview.detail.includes(prompt))
    assert.ok(!prompt.includes('maison-orme.test') && !JSON.stringify(preview).includes(marker))
    await checkArguments(id, preview, custom)
  }
  await win.locator('.composer form button[aria-expanded]:enabled').waitFor()
  assert.ok(!(await win.locator('body').innerText()).includes(marker))
}

try {
  await installFixtures()
  let win = await start()
  await checkChoice(win, 'claude', false)
  await setChoice(win, 'claude', true)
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
  assert.equal(await win.locator('.responseModel').count(), 0)
  assert.equal(await app.evaluate(() => globalThis.previews.length), 2)
  assert.equal(await readFile(log, 'utf8'), '')
  await ask(win, 'claude', true)

  await mode(win).click()
  await option(win, 'Codex').filter({ hasText: 'Se connecter' }).waitFor()
  assert.equal(await option(win, 'Ollama').count(), 0)
  await writeFile(join(profile, 'codex-login'), '')
  await win.getByTitle('Actualiser les connexions').click()
  await option(win, 'Codex')
    .filter({ hasText: /Connecté(?:\s|$)/ })
    .click()
  await checkChoice(win, 'codex', false)
  await setChoice(win, 'codex', true)
  await ask(win, 'codex', true)
  assert.equal(await readFile(log, 'utf8'), 'claude\ncodex\n')

  await app.close()
  win = await start()
  await checkChoice(win, 'codex', true)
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
  await checkChoice(win, 'codex', true)
  // Les deux CLI retrouvent leur modèle après le redémarrage. Le retour au réglage
  // par défaut retire les options de commande pour le seul fournisseur concerné.
  for (const id of ['claude', 'codex']) {
    await mode(win).click()
    await option(win, labels[id]).click()
    await checkChoice(win, id, true)
    if (id === 'claude') {
      await win.getByRole('button', { name: 'Rétablir les réglages du CLI' }).click()
      await checkChoice(win, id, false)
    } else await setChoice(win, id, false)
    await ask(win, id)
  }
  await setChoice(win, 'codex', true)
  await mode(win).click()
  await option(win, 'Analyse locale').click()
  await selected(win, 'Analyse locale')
  await app.close()
  await writeFile(join(profile, 'no-catalog'), '')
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
  assert.equal(await readFile(log, 'utf8'), 'claude\ncodex\nclaude\ncodex\n')
  // Le catalogue a disparu. Le CLI doit fonctionner avec ses propres valeurs.
  await mode(win).click()
  await option(win, 'Codex').click()
  await selected(win, 'Codex')
  await win
    .getByText(/Catalogue indisponible/)
    .first()
    .waitFor()
  assert.equal(
    await win.evaluate(async () => (await window.sillage.modelCatalog('codex')).source),
    'unavailable',
  )
  const input = win.getByLabel('Question', { exact: true })
  await input.fill(question)
  assert.ok(await win.getByRole('button', { name: 'Envoyer', exact: true }).isDisabled())
  await input.press('Enter')
  await win
    .getByRole('alert')
    .getByText(/Modèle indisponible/)
    .waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 0)
  await model(win, 'codex').selectOption('')
  assert.equal(await effort(win, 'codex').inputValue(), '')
  await ask(win, 'codex')
  await rm(join(profile, 'no-catalog'))
  await win.getByRole('button', { name: 'Actualiser les modèles' }).click()
  await checkChoice(win, 'codex', false)
  assert.equal(await readFile(log, 'utf8'), 'claude\ncodex\nclaude\ncodex\ncodex\n')
  assert.deepEqual(errors, [])
  console.log(
    'OK · sessions CLI fictives, choix du modèle et de la réflexion, aperçu, refus, mode local, reconnexion et préférences après relance',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
