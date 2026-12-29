// Fenêtre Tauri, avec WebKit et le vrai moteur Rust. WebKit n’a pas de pilote sur Mac. Les gestes
// sont donc rejoués dans la page, sur un élément visible, actif et que rien ne recouvre.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { lines } from '../../../src/lines.ts'
import { clipboard, overflowing, screenText } from './ecran.mjs'

const root = resolve(import.meta.dirname, '../../..')
const wait = 8000
const files = ['node', 'service.cjs', 'sillage-mcp.cjs', 'sillage-render', 'demo.json', 'previous.json']
const clone = { recursive: true, mode: constants.COPYFILE_FICLONE }
// Tout ce qui entre dans la construction, bibliothèques comprises.
const sources = 'desktop src native tooling package.json package-lock.json tsconfig.json'.split(' ')

function fingerprint() {
  const git = ['ls-files', '-co', '--exclude-standard', '-z', ...sources]
  const list = execFileSync('git', git, { cwd: root, encoding: 'utf8' }).split('\0')
  const hash = createHash('sha256')
  for (const file of list.filter((file) => file && existsSync(join(root, file))))
    hash.update(file + '\0').update(readFileSync(join(root, file)))
  return hash.digest('hex').slice(0, 16)
}

// Reconstruire prend une vingtaine de secondes. Le même code redonne la même fenêtre, sans attendre.
async function build() {
  const cache = join(root, 'native/target/verify')
  const code = fingerprint()
  const done = join(cache, code)
  if (existsSync(done)) return done
  console.log('Construction de la fenêtre native…')
  const env = { ...process.env, PATH: join(homedir(), '.cargo/bin') + ':' + process.env.PATH }
  execFileSync(process.execPath, ['tooling/build-native.mjs', '--test'], {
    cwd: root,
    env,
    stdio: 'pipe',
  })
  // Un fichier enregistré entre-temps est peut-être entré dans cette construction, ou pas.
  if (fingerprint() !== code) return build()
  await rm(cache, { recursive: true, force: true })
  const draft = join(cache, 'en-cours')
  await mkdir(draft, { recursive: true })
  const desktop = join(root, 'native/desktop')
  await cp(join(desktop, 'target/release/sillage-native'), join(draft, 'sillage-native'), clone)
  for (const file of files) await cp(join(desktop, 'resources', file), join(draft, file), clone)
  await rename(draft, done)
  return done
}

// Exécutée dans la page. Rend null une fois le geste fait, sinon ce qui l’empêche.
function gesture(verb, name, value) {
  const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim()
  const shown = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getClientRects().length > 0
  const all = (selector) => [...document.querySelectorAll(selector)].filter(shown)
  const active =
    'button, a, label, summary, input, select, textarea, [role=button], [role=tab], [role=option]'
  const label = (e) => clean(e.ariaLabel || e.labels?.[0]?.innerText || e.placeholder)
  let found
  if (name.startsWith('css=')) found = all(name.slice(4))
  else if (verb !== 'click') found = all('input, select, textarea').filter((e) => label(e) === name)
  else {
    found = all(active).filter((e) => clean(e.ariaLabel || e.innerText || label(e)) === name)
    // Le nom d’une ligne ou d’un bouton peut n’être qu’une partie de son texte.
    const says = (e) => clean(e.innerText) === name
    if (!found.length) found = all('body *').filter((e) => says(e) && ![...e.children].some(says))
    // Une étiquette et sa case sont le même élément pour la personne.
    found = found.filter((e) => !(e.localName === 'label' && found.includes(e.control)))
  }
  if (!found.length) return `Rien à l’écran sous le nom « ${name} ».`
  if (found.length > 1) {
    const list = found.slice(0, 8).map((e) => {
      const name = (x) => [x.localName, ...x.classList].join('.')
      const around = e.parentElement?.closest('[class]')
      return `\n  ${around ? name(around) + ' ' : ''}${name(e)} « ${clean(e.innerText).slice(0, 60)} »`
    })
    return `${found.length} éléments pour « ${name} ». Précise avec css=sélecteur.${list.join('')}`
  }
  const [e] = found
  const owner = e.closest(active)
  if (verb === 'click' && !owner) return `« ${name} » est un simple texte. Aucun clic n’y ferait rien.`
  if ((owner ?? e).matches(':disabled')) return 'element is not enabled'
  e.scrollIntoView({ block: 'nearest' })
  const box = e.getBoundingClientRect()
  const [clientX, clientY] = [box.x + box.width / 2, box.y + box.height / 2]
  const top = document.elementFromPoint(clientX, clientY)
  if (!top || !(e.contains(top) || owner?.contains(top)))
    return `recouvert par ${top ? top.localName + '.' + top.className : 'le bord de la fenêtre'}`
  if (verb === 'click') {
    const at = { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1 }
    top.dispatchEvent(new PointerEvent('pointerdown', at))
    top.dispatchEvent(new MouseEvent('mousedown', at))
    ;(owner.control ?? owner).focus()
    top.dispatchEvent(new PointerEvent('pointerup', at))
    top.dispatchEvent(new MouseEvent('mouseup', at))
    top.dispatchEvent(new MouseEvent('click', at))
    return null
  }
  let text = value
  if (verb === 'choose') {
    const option = [...e.options].find((o) => clean(o.label) === value)
    if (!option || option.disabled) return `Aucune option « ${value} » à choisir.`
    text = option.value
  }
  e.focus()
  // React suit la valeur par son propre accès. Passer par celui du navigateur.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, text)
  e.dispatchEvent(new Event(verb === 'choose' ? 'change' : 'input', { bubbles: true }))
  return null
}

// Lancée avant Sillage à chaque chargement. Les erreurs du démarrage comptent aussi.
function prepare() {
  window.sillageErrors = []
  const note = (text) => window.sillageErrors.push(text)
  // En phase de capture, les images et les scripts introuvables arrivent aussi.
  addEventListener('error', (e) => note(e.message ?? 'Fichier introuvable · ' + e.target.src), true)
  addEventListener('unhandledrejection', (e) => note(String(e.reason)))
  addEventListener('securitypolicyviolation', (e) =>
    note(`Refusé par la CSP · ${e.violatedDirective} ${e.blockedURI}`),
  )
  console.error = (...parts) => note('Console · ' + parts.join(' '))
  // L’analyse locale. Sinon l’assistant chercherait dès l’ouverture une session du Mac.
  localStorage['sillage.assistant'] ??= 'local'
}

// Une touche jouée dans la page n’a pas les effets du navigateur. Les ajouter quand la page la laisse.
function key(name) {
  const e = document.activeElement ?? document.body
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  if (!e.dispatchEvent(event)) return
  if (name === 'Enter' && e.matches('button, summary, a[href]')) e.click()
  if (name === 'Enter' && e.localName === 'input') e.form?.requestSubmit()
  const dialog = document.querySelector('dialog:modal')
  // React a le temps de retirer la boîte avant qu’elle se ferme, comme après une vraie touche.
  if (name === 'Escape' && dialog?.dispatchEvent(new Event('cancel', { cancelable: true })))
    queueMicrotask(() => dialog.close())
}

export async function open(profile, shots) {
  const folder = join(profile, 'natif')
  if (!existsSync(folder)) {
    await cp(await build(), folder, clone)
    await cp(join(root, 'tooling/google-fake.cjs'), join(folder, 'google-fake.cjs'))
  }
  const child = spawn(join(folder, 'sillage-native'), [], {
    cwd: folder,
    env: {
      HOME: profile,
      TMPDIR: profile,
      CFFIXED_USER_HOME: profile,
      PATH: '/usr/bin:/bin',
      LANG: 'fr_FR.UTF-8',
      SILLAGE_TEST_LIVE: `(${prepare})();(${clipboard})()`,
      SILLAGE_TEST_SAVE: shots,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const problems = []
  let closing = false
  let errors = ''
  child.stderr.on('data', (data) => (errors += data))
  child.stdin.on('error', () => {})
  const gone = new Promise((done) =>
    child.once('close', (code, signal) => {
      const how = closing ? 'mal fermé' : 'fermé seul'
      if (!closing || code !== 0)
        problems.push(`Sillage s’est ${how}, code ${code ?? signal}. ${errors.slice(-500)}`)
      done()
    }),
  )
  const waiting = new Map()
  void (async () => {
    for await (const line of lines(child.stdout)) {
      const [id, reply] = JSON.parse(line)
      waiting.get(id)?.(reply)
      waiting.delete(id)
    }
  })().catch(() => {})
  // Une panique dans un fil de travail n’arrête pas l’application.
  const failures = () => [
    ...problems,
    ...errors.split('\n').filter((line) => /panicked at|^Essai · /.test(line)),
  ]
  let count = 0
  async function run(fn, ...args) {
    const id = ++count
    const script = `(async () => { let reply
      try { reply = { ok: await (${fn})(...${JSON.stringify(args)}) } } catch (e) { reply = { error: String(e) } }
      window.__TAURI__.core.invoke('sillage', { op: 'reply', args: [${id}, reply] }) })()`
    const answer = new Promise((done) => waiting.set(id, done))
    child.stdin.write(JSON.stringify(script) + '\n')
    const reply = await Promise.race([answer, gone, sleep(5000, undefined, { ref: false })])
    if (!reply) throw new Error('La fenêtre native ne répond plus.')
    if (reply.error) throw new Error(reply.error)
    return reply.ok
  }
  const collect = async () => {
    const found = await run(() => window.sillageErrors.splice(0))
    problems.push(...found.map((e) => 'Erreur dans la page · ' + e))
  }
  // Un élément absent, inactif ou recouvert a le temps d’arriver, comme devant une personne.
  async function act(verb, name, value) {
    const end = performance.now() + wait
    for (;;) {
      const problem = await run(gesture, verb, name, value)
      if (!problem) return void (await sleep(50))
      if (performance.now() > end || /^\d+ éléments|simple texte/.test(problem))
        throw new Error(problem)
      await sleep(100)
    }
  }
  // fixture.rs répond aux boîtes de dialogue à la place de macOS, et photographie la fenêtre.
  const pilot = (...args) =>
    run((args) => window.__TAURI__.core.invoke('sillage', { op: 'pilot', args }), args)
  const start = performance.now()
  const ready = () => !!document.querySelector('button.row')
  while (!(await run(ready).catch(() => false))) {
    if (problems.length || performance.now() - start > 15_000) {
      await collect().catch(() => {})
      throw new Error(['La fenêtre native ne s’ouvre pas.', ...failures()].join('\n  '))
    }
    await sleep(100)
  }

  return {
    text: () => run(screenText),
    click: (name) => act('click', name),
    fill: (name, value) => act('fill', name, value),
    choose: (name, value) => act('choose', name, value),
    async press(name) {
      if (name !== 'Enter' && name !== 'Escape')
        throw new Error('La fenêtre native ne connaît qu’Entrée et Échap. Essaie dans la classique.')
      await run(key, name)
    },
    async photo(path) {
      const size = await run(() => {
        // Cachée, la fenêtre fige ses transitions au départ. La photo en montre la fin.
        for (const animation of document.getAnimations())
          if (animation.effect.getComputedTiming().endTime < Infinity) animation.finish()
        return [innerWidth, innerHeight]
      })
      await pilot('photo', path, ...size)
      return path
    },
    overflowing: () => run(overflowing),
    async resize(width, height) {
      await pilot('size', width, height)
      await sleep(200)
      // La barre de titre compte dans cette hauteur. La rendre à la page, comme dans l’autre fenêtre.
      const bar = height - (await run(() => innerHeight))
      await pilot('size', width, height + bar)
      await sleep(200)
    },
    /** Dossier personnel d’un agent qui écrit dans l’historique de cette fenêtre. */
    agentHome() {
      const home = join(profile, 'agent')
      const support = join(home, 'Library/Application Support')
      if (!existsSync(support)) {
        mkdirSync(support, { recursive: true })
        symlinkSync(join(folder, 'db'), join(support, 'org.sillage.native'))
      }
      return home
    },
    focus: () => run(() => void dispatchEvent(new Event('focus'))),
    reply: (button) => pilot('answer', button),
    pick: (path) => pilot('file', resolve(path)),
    copies: () => run(() => window.sillageCopies.splice(0)),
    async events() {
      await collect()
      const events = await pilot('events')
      if (failures().length) throw new Error('Une erreur est survenue pendant cette étape.')
      return events.map(({ question, button, notified, text, saved, opened }) =>
        question
          ? `boîte de dialogue « ${question} » → ${button}`
          : notified
            ? `notification « ${notified} » → ${text}`
            : saved
              ? 'fichier enregistré · ' + saved
              : 'sélecteur de fichier → ' + (opened ?? 'annulé'),
      )
    },
    unused: () => pilot('unused'),
    problems: failures,
    async close() {
      // Celles d’après la dernière étape. Une fenêtre déjà partie n’a plus rien à dire.
      if (!closing) await collect().catch(() => {})
      closing = true
      child.stdin.end()
      await Promise.race([gone, sleep(4000, undefined, { ref: false })])
      child.kill('SIGKILL')
      await gone
    },
  }
}
