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
if [ '${id}' = codex ] && test -f "$HOME/expire"; then
  /bin/rm "$HOME/codex-login"
  echo '{"type":"turn.failed","error":{"message":"401 unauthorized for ${marker}"}}'
  exit 1
fi
if test -f "$HOME/refused"; then
  echo '${marker}' >&2
  if [ '${id}' = claude ]; then
    echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}'
    echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"Usage limit reached for ${marker}"}'
  else
    echo '{"type":"turn.failed","error":{"message":"Too many requests for ${marker}. Retry after 12 seconds.","retry_after":12}}'
  fi
  exit 1
fi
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
    ({ dialog, BrowserWindow }, { profile, bin }) => {
      if (process.env.HOME !== profile) throw new Error('Profil inattendu')
      process.env.PATH = bin
      BrowserWindow.getAllWindows()[0].setSize(1080, 680)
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
const option = (win, name) =>
  win.locator('.sessionModes button').filter({ hasText: new RegExp('^' + name) })
const menuButton = (win, name) => win.locator('.options').getByRole('button', { name, exact: true })
const model = (win, id) =>
  win.locator('.modelChoice[data-provider="' + id + '"][data-model="' + models[id] + '"]')
const selected = (win, id) => win.locator('.composer form button[data-provider="' + id + '"]').waitFor()
const slider = (win) => win.getByRole('slider', { name: 'Réflexion', exact: true })

async function openMenu(win) {
  await mode(win).click()
  await win.locator('.options').waitFor()
  assert.equal(await win.locator('.composer select').count(), 0)
}
async function closeMenu(win) {
  await win.keyboard.press('Escape')
  await win.locator('.options').waitFor({ state: 'hidden' })
  assert.equal(await mode(win).getAttribute('aria-expanded'), 'false')
}
async function openModes(win) {
  await openMenu(win)
  if (!(await win.locator('.sessionModes').isVisible()))
    await menuButton(win, 'Mode de réponse').click()
  await win.locator('.sessionModes').waitFor()
}

async function checkChoice(win, id, custom) {
  await selected(win, id)
  const catalog = await win.evaluate((provider) => window.sillage.modelCatalog(provider), id)
  assert.equal(catalog.source, 'cli')
  assert.ok(!JSON.stringify(catalog).includes(marker))
  assert.equal(await mode(win).getAttribute('data-model'), custom ? models[id] : '')
  assert.equal(await mode(win).getAttribute('data-effort'), custom ? 'high' : '')
  const levels = catalog.models.find((row) => row.id === models[id]).efforts
  assert.deepEqual(levels, id === 'claude' ? ['low', 'medium', 'high'] : ['low', 'high'])
}
async function setChoice(win, id) {
  await openMenu(win)
  await menuButton(win, labels[id]).click()
  const row = model(win, id)
  await row.waitFor()
  const menu = await win.locator('.options').boundingBox()
  const viewport = await win.evaluate(() => [innerWidth, innerHeight])
  assert.ok(menu.x >= 0 && menu.y >= 0)
  assert.ok(menu.x + menu.width <= viewport[0] && menu.y + menu.height <= viewport[1])
  if (id === 'claude') {
    const search = win.getByPlaceholder('Rechercher des modèles')
    await search.fill('introuvable')
    await row.waitFor({ state: 'hidden' })
    await search.fill('SONnet')
    await row.waitFor()
    const star = win.locator('.modelStar').first()
    assert.equal(await star.getAttribute('aria-pressed'), 'false')
    await star.click()
    assert.equal(await star.getAttribute('aria-pressed'), 'true')
    await search.fill('')
    await menuButton(win, 'Favoris').click()
    await row.waitFor()
    assert.equal(await win.locator('.modelChoice').count(), 1)
    await row.click()
  } else {
    await win.keyboard.press('Meta+1')
  }
  await win.locator('.composer form button[data-model="' + models[id] + '"]').waitFor()
  assert.equal(await mode(win).getAttribute('data-effort'), '')
  await slider(win).press('End')
  assert.equal(await slider(win).getAttribute('aria-valuetext'), 'Élevée')
  await menuButton(win, 'Réflexion par défaut').click()
  assert.equal(await mode(win).getAttribute('data-effort'), '')
  await slider(win).press('End')
  await checkChoice(win, id, true)
  await closeMenu(win)
}
async function resetChoice(win) {
  await openMenu(win)
  await menuButton(win, 'Rétablir les réglages du CLI').click()
  await closeMenu(win)
  assert.equal(await mode(win).getAttribute('data-model'), '')
  assert.equal(await mode(win).getAttribute('data-effort'), '')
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

async function submit(win, id) {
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
  return next
}
async function ask(win, id, custom = false) {
  const next = await submit(win, id)
  if (id) {
    const turn = win.locator('.turn').nth(next)
    await turn.getByText('Résultat fictif ' + id, { exact: true }).waitFor()
    const caption = await turn.locator('.responseModel').innerText()
    if (custom) {
      const selectedModel = id === 'claude' ? 'Sonnet 5.5' : 'GPT Test'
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

// Une demande refusée doit conserver le brouillon. Le choix de l’analyse
// locale pour ce tour préserve l’assistant actif et le nombre d’envois.
async function refusal(win, id) {
  const calls = await readFile(log, 'utf8')
  const count = await app.evaluate(() => globalThis.previews.length)
  await writeFile(join(profile, 'refused'), '')
  const next = await submit(win, id)
  const kind = id === 'claude' ? 'quota' : 'rate_limit'
  const notice = win.locator('.chatFailure[role=alert][data-kind="' + kind + '"]')
  await notice.waitFor()
  await rm(join(profile, 'refused'))
  const message = await notice.innerText()
  assert.ok(message.includes(labels[id]))
  if (id === 'claude') assert.match(message, /quota/i)
  else {
    assert.match(message, /limite de requêtes/i)
    assert.match(message, /12\s*s/)
  }
  assert.equal(await win.getByLabel('Question', { exact: true }).inputValue(), question)
  assert.equal(await win.locator('.turn').count(), next)
  assert.equal(await readFile(log, 'utf8'), calls + id + '\n')
  assert.ok(!(await win.locator('body').innerText()).includes(marker))
  assert.ok(!(await win.evaluate(() => JSON.stringify(localStorage))).includes(marker))
  await notice.getByRole('button', { name: 'Analyse locale', exact: true }).click()
  await win.locator('.turn').nth(next).locator('.evidence').waitFor()
  await notice.waitFor({ state: 'hidden' })
  assert.equal(await win.locator('.turn').nth(next).locator('.responseModel').count(), 0)
  assert.equal(await app.evaluate(() => globalThis.previews.length), count + 1)
  assert.equal(await readFile(log, 'utf8'), calls + id + '\n')
  await checkChoice(win, id, true)
}

try {
  await installFixtures()
  let win = await start()
  await checkChoice(win, 'claude', false)
  await setChoice(win, 'claude')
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
  await selected(win, 'claude')
  assert.equal(await win.locator('.turn').count(), 1)
  assert.equal(await win.locator('.responseModel').count(), 0)
  assert.equal(await app.evaluate(() => globalThis.previews.length), 2)
  assert.equal(await readFile(log, 'utf8'), '')
  await ask(win, 'claude', true)
  await refusal(win, 'claude')

  await openModes(win)
  await option(win, 'Codex').filter({ hasText: 'Se connecter' }).waitFor()
  assert.equal(await option(win, 'Ollama').count(), 0)
  await writeFile(join(profile, 'codex-login'), '')
  await menuButton(win, 'Actualiser les modèles').click()
  await option(win, 'Codex')
    .filter({ hasText: /Connecté(?:\s|$)/ })
    .click()
  await checkChoice(win, 'codex', false)
  await setChoice(win, 'codex')
  await ask(win, 'codex', true)
  await refusal(win, 'codex')
  // Un changement de fournisseur conserve la question et attend une nouvelle confirmation.
  await writeFile(join(profile, 'refused'), '')
  await submit(win, 'codex')
  await win.locator('.chatFailure').getByRole('button', { name: 'Passer à Claude Code' }).click()
  await rm(join(profile, 'refused'))
  await selected(win, 'claude')
  assert.equal(await win.getByLabel('Question', { exact: true }).inputValue(), question)
  await openModes(win)
  await option(win, 'Codex').click()
  await checkChoice(win, 'codex', true)
  const firstCalls = 'claude\nclaude\ncodex\ncodex\ncodex\n'
  assert.equal(await readFile(log, 'utf8'), firstCalls)

  assert.equal(await win.locator('html').getAttribute('data-theme'), 'dark')
  await win.getByRole('button', { name: 'Activer le thème clair' }).click()
  await app.close()
  win = await start()
  assert.equal(await win.locator('html').getAttribute('data-theme'), 'light')
  await checkChoice(win, 'codex', true)
  await openMenu(win)
  await menuButton(win, 'Claude Code').click()
  await model(win, 'claude').waitFor()
  // Parcourir les onglets ne change pas l’assistant actif.
  await checkChoice(win, 'codex', true)
  await menuButton(win, 'Favoris').click()
  await model(win, 'claude').waitFor()
  await win.locator('.modelStar[aria-pressed="true"]').click()
  await model(win, 'claude').waitFor({ state: 'hidden' })
  await closeMenu(win)
  await checkChoice(win, 'codex', true)
  // Le compte expire après l’aperçu. Le passage au mode local doit garder
  // l’alerte et le brouillon, sans basculer la question chez Claude.
  await writeFile(join(profile, 'expire'), '')
  await submit(win, 'codex')
  await selected(win, 'local')
  await rm(join(profile, 'expire'))
  const expired = win.locator('.chatFailure[role=alert][data-kind="auth"]')
  await expired.waitFor()
  assert.match(await expired.innerText(), /codex login/)
  assert.ok(!(await win.locator('body').innerText()).includes(marker))
  assert.equal(await win.getByLabel('Question', { exact: true }).inputValue(), question)
  const secondCalls = firstCalls + 'codex\n'
  assert.equal(await readFile(log, 'utf8'), secondCalls)
  await expired.getByRole('button', { name: 'Fermer le message' }).click()
  await openModes(win)
  const pinned = option(win, 'Codex').filter({ hasText: 'Se connecter' })
  await pinned.waitFor()
  assert.equal(await pinned.getAttribute('aria-pressed'), 'true')
  await closeMenu(win)
  await selected(win, 'local')
  await win.locator('.login code').getByText('codex login', { exact: true }).waitFor()
  await ask(win)
  await win.getByText('2 sur 24 URL', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 1)
  assert.equal(await readFile(log, 'utf8'), secondCalls)
  await writeFile(join(profile, 'codex-login'), '')
  await win.locator('.login').getByRole('button', { name: 'Vérifier', exact: true }).click()
  await checkChoice(win, 'codex', true)
  // Les deux CLI retrouvent leur modèle après le redémarrage. Le retour au réglage
  // par défaut retire les options de commande pour le seul fournisseur concerné.
  for (const id of ['claude', 'codex']) {
    await openModes(win)
    await option(win, labels[id]).click()
    await checkChoice(win, id, true)
    await resetChoice(win)
    await checkChoice(win, id, false)
    await ask(win, id)
  }
  await setChoice(win, 'codex')
  await openModes(win)
  await option(win, 'Analyse locale').click()
  await selected(win, 'local')
  await app.close()
  await writeFile(join(profile, 'no-catalog'), '')
  win = await start()
  await selected(win, 'local')
  await openModes(win)
  await option(win, 'Codex').filter({ hasText: 'Connecté' }).waitFor()
  assert.equal(await option(win, 'Analyse locale').getAttribute('aria-pressed'), 'true')
  await closeMenu(win)
  assert.ok(!(await win.evaluate(() => JSON.stringify(localStorage))).includes(marker))
  await ask(win)
  await win.getByText('2 sur 24 URL', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 0)
  assert.equal(await readFile(log, 'utf8'), secondCalls + 'claude\ncodex\n')
  // Le catalogue a disparu. Le CLI doit fonctionner avec ses propres valeurs.
  await openModes(win)
  await option(win, 'Codex').click()
  await selected(win, 'codex')
  await win
    .getByRole('alert')
    .filter({ hasText: /Modèle indisponible/ })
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
    .filter({ hasText: /Modèle indisponible/ })
    .first()
    .waitFor()
  assert.equal(await app.evaluate(() => globalThis.previews.length), 0)
  await resetChoice(win)
  await ask(win, 'codex')
  await rm(join(profile, 'no-catalog'))
  await openMenu(win)
  await menuButton(win, 'Actualiser les modèles').click()
  await model(win, 'codex').waitFor()
  await closeMenu(win)
  await checkChoice(win, 'codex', false)
  assert.equal(await readFile(log, 'utf8'), secondCalls + 'claude\ncodex\ncodex\n')
  assert.deepEqual(errors, [])
  console.log(
    'OK · menu, recherche, favoris, raccourcis, réflexion, quota, limite temporaire, brouillon, confirmation, mode local et reconnexion',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
