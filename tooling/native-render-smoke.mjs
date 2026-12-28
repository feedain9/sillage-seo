// Le programme de rendu de Sillage Native devant les mêmes pages que Chromium, dans test-render.ts.
// Chaque cas a son programme, quatre à la fois. Rien ne doit apparaître à l’écran, rester sur le disque, ni
// faire chercher l’adresse d’un autre site.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildRenderer } from './build-render.mjs'
import { webkit } from '../src/webkit.ts'
import { renderCases } from './render-cases.ts'

const program = process.argv[2] ?? buildRenderer()
const signal = new AbortController().signal
const site = 'https://sillage.test/'

// Relève dix fois par seconde les fenêtres visibles de ce programme, tant que les pages défilent.
const watch = `
ObjC.import('Foundation')
ObjC.bindFunction('CGWindowListCopyWindowInfo', ['id', ['unsigned int', 'unsigned int']])
const visible = () => ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(1, 0))
console.log(visible().length)
for (;;) {
  for (const w of visible())
    if (w.kCGWindowOwnerName === 'sillage-render') console.log(JSON.stringify(w.kCGWindowBounds))
  $.NSThread.sleepForTimeInterval(0.1)
}`
const screen = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', watch], {
  stdio: ['ignore', 'ignore', 'pipe'],
})
let shown = ''
screen.stderr.setEncoding('utf8').on('data', (text) => (shown += text))

// Relève les recherches d’adresses. Le journal de macOS cache les noms, mais cite le programme qui les a
// voulus, même quand WebKit les cherche pour lui.
const journal = spawn('/usr/bin/log', ['stream', '--predicate', 'process == "mDNSResponder"'])
let searches = ''
journal.stdout.setEncoding('utf8').on('data', (text) => (searches += text))
const searched = (pid) => searches.includes(`pid: ${pid} (`)
const engines = []
const start = () => {
  const engine = webkit(program)
  engines.push(engine)
  return engine
}

/** Fichiers où une page a laissé son adresse. */
const traces = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => file.includes('sillage.test') || readFileSync(file).includes('sillage.test'))

async function play([name, check]) {
  const engine = start()
  const begin = performance.now()
  try {
    await check(engine.render, signal)
    assert.deepEqual(traces(engine.home), [])
  } catch (error) {
    throw new Error('Cas « ' + name + ' » en échec.', { cause: error })
  } finally {
    await engine.close()
  }
  assert.ok(!existsSync(engine.home))
  return name + ' ' + ((performance.now() - begin) / 1000).toFixed(1) + ' s'
}

/** Sillage quitté ou planté pendant un rendu. Le programme s’arrête et range son dossier. */
async function orphan() {
  const engine = start()
  const html = '<script src="/lent.js"></script>'
  const limits = { requests: 1, bytes: 1024, ms: 24_000 }
  try {
    const asked = Promise.withResolvers()
    const read = () => new Promise(() => asked.resolve())
    await Promise.race([asked.promise, engine.render(site, html, signal, read, limits)])
    const [child] = engine.children
    child.stdin.end()
    const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(10_000) })
    assert.equal(code, 0)
    assert.ok(!existsSync(engine.home), 'Dossier laissé par le programme.')
  } finally {
    await engine.close()
  }
}

/** Un simple lien peut faire chercher une adresse sans qu’aucune connexion s’ouvre. */
async function lookups() {
  // Cette recherche ne sort pas du Mac. Elle prouve que le journal se lit.
  const own = spawn('/usr/bin/dns-sd', ['-lo', '-Q', 'sillage.test'], { stdio: 'ignore' })
  await sleep(1000)
  own.kill()
  // Seul un compte administrateur lit ce journal. La CI en a un.
  assert.ok(searched(own.pid) || !process.env.CI, 'Journal de macOS illisible.')
  if (!searched(own.pid)) return 'recherches d’adresses non vérifiées'
  const pids = engines.flatMap(({ children }) => children.map(({ pid }) => pid))
  assert.ok(!pids.some(searched), 'WebKit a cherché l’adresse d’un autre site.')
  return 'aucune recherche d’adresse'
}

try {
  const listening = Promise.race([once(journal.stdout, 'data'), once(journal, 'exit')])
  while (!shown.includes('\n') && screen.exitCode === null) await once(screen.stderr, 'data')
  await listening
  const [first] = shown.split('\n')
  assert.ok(Number(first) > 0, 'Fenêtres illisibles : ' + shown)
  const cases = Object.entries(renderCases)
  const results = []
  const work = async () => {
    for (let next; (next = cases.shift());) results.push(await play(next))
  }
  await Promise.all([work(), work(), work(), work().then(orphan)])
  const names = await lookups()
  assert.equal(screen.exitCode, null, 'Le relevé des fenêtres s’est arrêté.')
  assert.equal(shown, first + '\n', 'Une fenêtre est apparue.')
  console.log(`OK · rendu WebKit · ${results.join(', ')} · ${names}`)
} finally {
  screen.kill()
  journal.kill()
}
