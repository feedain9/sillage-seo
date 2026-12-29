// Fenêtre Electron, pilotée par Playwright avec une vraie souris et un vrai clavier.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import executable from 'electron'
import { _electron as electron } from 'playwright-core'
import { clipboard, overflowing, screenText } from './ecran.mjs'

const root = resolve(import.meta.dirname, '../../..')
delete process.env.ELECTRON_RUN_AS_NODE
const roles = ['button', 'link', 'tab', 'checkbox', 'radio', 'switch', 'menuitem', 'option', 'slider']
const wait = 8000

export async function open(profile, shots) {
  // Toujours le code présent. Une ancienne construction donnerait raison à tort.
  const dist = join(profile, 'construction')
  if (!existsSync(dist))
    execFileSync(process.execPath, ['tooling/build.mjs', dist], { cwd: root, stdio: 'pipe' })
  const app = await electron.launch({
    executablePath: executable,
    args: [
      '-r',
      join(import.meta.dirname, 'discret.cjs'),
      '-r',
      join(root, 'tooling/google-fake.cjs'),
      join(dist, 'app'),
      '--user-data-dir=' + profile,
      '--disable-background-networking',
      // Recouverte par une autre, la fenêtre doit continuer à se dessiner.
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
    env: { HOME: profile, TMPDIR: profile, PATH: '/usr/bin:/bin' },
    timeout: 20_000,
  })
  const problems = []
  let closing = false
  let errors = ''
  const child = app.process()
  child.stderr.on('data', (data) => (errors += data))
  child.once('exit', (code, signal) => {
    if (!closing) problems.push(`Sillage s’est fermé seul, code ${code ?? signal}`)
    else if (code !== 0) problems.push(`Sillage s’est mal fermé, code ${code ?? signal}`)
  })
  const closed = new Promise((done) => child.once('close', done))
  const failures = () => {
    const serious = /^Essai · |uncaught|unhandled|TypeError|ReferenceError/i
    return [...new Set([...problems, ...errors.split('\n').filter((line) => serious.test(line))])]
  }
  const win = await app.firstWindow({ timeout: 15_000 })
  win.on('pageerror', (e) => problems.push('Erreur dans la page · ' + e.message))
  win.on('crash', () => problems.push('La page a planté.'))
  win.on('console', (m) => m.type() === 'error' && problems.push('Console · ' + m.text()))
  win.setDefaultTimeout(wait)

  await app.evaluate(
    ({ app, dialog }, { profile, shots }) => {
      if (process.env.HOME !== profile || app.getPath('userData') !== profile)
        throw new Error('Ce profil n’est pas temporaire.')
      if (process.env.PATH !== profile)
        throw new Error('Cette fenêtre trouverait les vrais Codex et Claude Code. Voir discret.cjs.')
      const note = (text) => globalThis.events.push(text)
      globalThis.events = []
      // Le pilote est parti sans prévenir. Sa fenêtre ne lui survit pas.
      setInterval(() => process.ppid === 1 && app.exit(), 500)
      // Par la sortie d’erreur, celles de la fermeture arrivent aussi.
      process.on('uncaughtException', (e) => console.error('Essai · uncaught', e))
      process.on('unhandledRejection', (e) => console.error('Essai · unhandled', e))
      dialog.showMessageBox = async (_window, { message, buttons, cancelId = 0 }) => {
        const wanted = globalThis.answer
        globalThis.answer = undefined
        const response = wanted === undefined ? cancelId : buttons.indexOf(wanted)
        note(`boîte de dialogue « ${message} » → ${buttons[response] ?? 'aucun bouton ' + wanted}`)
        if (response < 0) console.error(`Essai · bouton « ${wanted} » absent parmi ${buttons}`)
        return { response: Math.max(response, cancelId) }
      }
      dialog.showSaveDialog = async (_window, { defaultPath }) => {
        note('fichier enregistré · ' + shots + '/' + defaultPath)
        return { canceled: false, filePath: shots + '/' + defaultPath }
      }
      dialog.showOpenDialog = async () => {
        const path = globalThis.file
        globalThis.file = undefined
        note('sélecteur de fichier → ' + (path ?? 'annulé'))
        return { canceled: !path, filePaths: path ? [path] : [] }
      }
    },
    { profile, shots },
  )
  // L’analyse locale, sauf si le scénario a choisi un autre mode avant de relancer.
  await win.evaluate(() => {
    localStorage['sillage.assistant'] ??= 'local'
  })
  await win.addInitScript(clipboard)
  await win.reload()
  // La fenêtre est prête quand l’audit de départ est affiché.
  const rows = win.locator('button.row')
  await rows
    .first()
    .waitFor()
    .catch(() => {
      throw new Error(['La fenêtre ne s’ouvre pas.', ...failures()].join('\n  '))
    })

  const describe = (list) =>
    list.evaluateAll((items) =>
      items.slice(0, 8).map((e) => {
        const name = (x) => [x.localName, ...x.classList].join('.')
        const around = e.parentElement?.closest('[class]')
        const text = (e.innerText || e.ariaLabel || '').replace(/\s+/g, ' ').slice(0, 60)
        return `\n  ${around ? name(around) + ' ' : ''}${name(e)} « ${text} »`
      }),
    )
  // Un seul élément visible, sinon l’étape échoue. Elle ne choisit jamais à la place de l’agent.
  async function only(name, ...candidates) {
    const lists = candidates.map((list) => list.filter({ visible: true }))
    const end = performance.now() + wait
    do {
      for (const list of lists) {
        const n = await list.count()
        if (n === 1) return list
        if (n) {
          const found = (await describe(list)).join('')
          throw new Error(`${n} éléments pour « ${name} ». Précise avec css=sélecteur.${found}`)
        }
      }
      await sleep(100)
    } while (performance.now() < end)
    throw new Error(`Rien à l’écran sous le nom « ${name} ».`)
  }
  async function target(name) {
    if (name.startsWith('css=')) return only(name, win.locator(name.slice(4)))
    const named = roles
      .map((role) => win.getByRole(role, { name, exact: true }))
      .reduce((all, next) => all.or(next))
    const found = await only(
      name,
      named.filter({ visible: true }),
      win.getByText(name, { exact: true }),
    )
    const active =
      'button, a, label, summary, input, select, textarea, [role=button], [role=tab], [role=option]'
    if (!(await found.evaluate((e, active) => !!e.closest(active), active)))
      throw new Error(`« ${name} » est un simple texte. Aucun clic n’y ferait rien.`)
    return found
  }
  const field = (name) =>
    only(
      name,
      name.startsWith('css=') ? win.locator(name.slice(4)) : win.getByLabel(name, { exact: true }),
    )
  // Playwright attend un élément actif, immobile et que rien ne recouvre. Garder seulement la cause.
  const act = (action) =>
    action.catch((e) => {
      const text = e.message.replace(/\x1b\[\d+m/g, '')
      throw new Error(/- (<.*intercepts pointer events|element is not .*)/.exec(text)?.[1] ?? text)
    })

  // Une seule réponse à la fois. La précédente attend peut-être une boîte de dialogue qui a disparu.
  const prepare = (kind, value) =>
    app.evaluate(
      (_electron, [kind, value]) => {
        if (globalThis[kind] !== undefined) throw new Error(`« ${globalThis[kind]} » n’a pas servi.`)
        globalThis[kind] = value
      },
      [kind, value],
    )

  return {
    text: () => win.evaluate(screenText),
    click: async (name) => act((await target(name)).click()),
    fill: async (name, value) => act((await field(name)).fill(value)),
    choose: async (name, label) => void (await act((await field(name)).selectOption({ label }))),
    press: (key) => win.keyboard.press(key),
    async photo(path) {
      await win.screenshot({ path, animations: 'disabled', scale: 'css' })
      return path
    },
    overflowing: () => win.evaluate(overflowing),
    async resize(width, height) {
      await app.evaluate(
        ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
        [width, height],
      )
      await sleep(200)
    },
    agentHome() {
      throw new Error('Les visites d’agents n’apparaissent que dans Sillage Native. Ajoute --native.')
    },
    reply: (button) => prepare('answer', button),
    pick: (path) => prepare('file', resolve(path)),
    copies: () => win.evaluate(() => window.sillageCopies.splice(0)),
    async events() {
      const events = await app.evaluate(() => globalThis.events.splice(0))
      if (failures().length) throw new Error('Une erreur est survenue pendant cette étape.')
      return events
    },
    /** Une réponse préparée qui n’a pas servi. La boîte de dialogue attendue n’est jamais venue. */
    unused: () => app.evaluate(() => globalThis.answer ?? globalThis.file),
    problems: failures,
    async close() {
      closing = true
      await app.close()
      await closed
    },
  }
}
