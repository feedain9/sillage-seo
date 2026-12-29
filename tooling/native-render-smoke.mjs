// Le programme de rendu de Sillage Native devant les mêmes pages que Chromium, dans test-render.ts, puis
// devant un rapport à imprimer. Chaque cas a son programme, quatre à la fois. Rien ne doit apparaître à
// l’écran, rester sur le disque, ni faire chercher l’adresse d’un autre site.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildRenderer } from './build-render.mjs'
import { readPdf } from './read-pdf.mjs'
import { demo } from '../src/demo.ts'
import { defaultReportOptions, reportHtml } from '../src/report.ts'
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
const printers = []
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

/** Un rapport en PDF, avec des adresses de plusieurs lignes et une plus haute qu’une page. */
async function print() {
  const home = mkdtempSync(join(tmpdir(), 'sillage-rendu-'))
  const start = () => {
    const env = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home }
    const child = spawn(program, ['pdf'], { cwd: home, env, stdio: ['pipe', 'ignore', 'inherit'] })
    printers.push(child.pid)
    return { child, exit: once(child, 'exit', { signal: AbortSignal.timeout(20_000) }) }
  }
  try {
    const data = await demo()
    const pages = Array.from({ length: 60 }, (_, i) => {
      const name = i === 30 ? 'z'.repeat(4000) : 'dossier-'.repeat((i * 7) % 61)
      return { ...data.pages[i % data.pages.length], url: `${data.seed}${i}/${name}fin` }
    })
    const options = { ...defaultReportOptions, client: 'Maison Orme', limit: 500 }
    // Sans sa politique de contenu, le document tente ce qu’un rapport ne fait jamais.
    const tries = `<script>document.body.textContent = 'Raté'</script>
      <img src="${site}image"><link rel="dns-prefetch" href="${site}">`
    const html = reportHtml({ ...data, pages }, options).replace(/<meta http-equiv[^>]+>/, tries)
    writeFileSync(join(home, 'rapport.html'), html)
    assert.deepEqual(await start().exit, [0, null])
    const { about, pages: texts } = readPdf(join(home, 'rapport.pdf'))
    assert.deepEqual(
      [about.Title, about.Author],
      ['Rapport d’audit · Maison Orme · Sillage', undefined],
    )
    // Une ligne du tableau tient sur une page. Plus haute, elle se poursuit sans rien perdre.
    const urls = pages.map(({ url }) => url)
    const split = urls.filter((url) => !texts.some((text) => text.includes(url)))
    assert.deepEqual(split, [urls[30]])
    assert.ok(texts.join('').split('z').length > 4000)
    // Sillage quitté pendant l’impression.
    const left = start()
    left.child.stdin.end()
    assert.deepEqual(await left.exit, [0, null])
    assert.ok(!existsSync(home), 'Dossier laissé par le programme.')
    return `rapport de ${texts.length} pages`
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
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
  const pids = [...printers, ...engines.flatMap(({ children }) => children.map(({ pid }) => pid))]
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
  const [report] = await Promise.all([work().then(print), work(), work(), work().then(orphan)])
  const names = await lookups()
  assert.equal(screen.exitCode, null, 'Le relevé des fenêtres s’est arrêté.')
  assert.equal(shown, first + '\n', 'Une fenêtre est apparue.')
  console.log(`OK · rendu WebKit · ${results.join(', ')} · ${report} · ${names}`)
} finally {
  screen.kill()
  journal.kill()
}
