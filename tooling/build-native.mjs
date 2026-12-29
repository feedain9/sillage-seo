import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, writeFile, readFile, rm, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { build } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { demo, demoBefore } from '../src/demo.ts'
import { History } from '../src/history.ts'
import { Schedules } from '../src/schedule.ts'
import { writeTriage } from '../src/triage-store.ts'
import { buildRenderer } from './build-render.mjs'
import { readPdf } from './read-pdf.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64')
  throw new Error('Mac Apple Silicon requis.')
// --test construit la fenêtre d’essai. --smoke y joue ensuite le parcours complet.
const smoke = process.argv.includes('--smoke')
const test = smoke || process.argv.includes('--test')
const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const base = resolve('native/desktop')
const web = join(base, 'web')
const resources = join(base, 'resources')
const runtime = resolve('native/node_modules/node-bin-darwin-arm64')
// Le programme garde le chemin de ses fichiers source. Le nom du dossier de travail n’a pas à devenir
// public. Quand deux préfixes conviennent, rustc applique le dernier.
const remap = [homedir() + '=/build', root + '=/sillage']
const env = {
  ...process.env,
  CARGO_ENCODED_RUSTFLAGS: remap.map((paths) => '--remap-path-prefix=' + paths).join('\x1f'),
}
const run = (bin, args) => execFileSync(bin, args, { env, stdio: 'inherit' })
run('npm', ['ci', '--prefix', 'native', '--ignore-scripts', '--no-fund', '--no-audit'])
for (const dir of [web, resources]) {
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
}
await mkdir(join(base, 'icons'), { recursive: true })
await mkdir(join(resources, 'Licenses'), { recursive: true })
const icon = new Resvg(await readFile('desktop/icon.svg'))
await writeFile(join(base, 'icons/icon.png'), icon.render().asPng())
await copyFile('desktop/icon.svg', join(web, 'icon.svg'))
const html = await readFile('desktop/index.html', 'utf8')
await writeFile(
  join(web, 'index.html'),
  html.replace("default-src 'none';", "default-src 'none'; connect-src ipc: http://ipc.localhost;"),
)
await build({
  stdin: { contents: "import './native-bridge.ts'; import './ui.tsx'", resolveDir: resolve('desktop') },
  bundle: true,
  jsx: 'automatic',
  target: 'safari17.5',
  minify: true,
  platform: 'browser',
  outfile: join(web, 'ui.js'),
})
const service = {
  bundle: true,
  target: 'node24',
  platform: 'node',
  format: 'cjs',
  legalComments: 'eof',
}
await build({
  ...service,
  entryPoints: ['desktop/native-service.ts'],
  outfile: join(resources, 'service.cjs'),
})
await build({
  ...service,
  entryPoints: ['tooling/mcp-entry.ts'],
  outfile: join(resources, 'sillage-mcp.cjs'),
})
await copyFile(join(runtime, 'bin/node'), join(resources, 'node'))
await copyFile(join(runtime, 'LICENSE'), join(resources, 'Licenses/Node.txt'))
// Le paquet part d’une compilation neuve. Une fenêtre d’essai reprend le programme déjà compilé.
await copyFile(buildRenderer({ fresh: !test }), join(resources, 'sillage-render'))
await writeFile(join(resources, 'demo.json'), JSON.stringify(await demo()))
await writeFile(join(resources, 'previous.json'), JSON.stringify(await demoBefore()))
run('cargo', [
  'build',
  '--manifest-path',
  'native/desktop/Cargo.toml',
  '--release',
  '--locked',
  '--jobs',
  '4',
  ...(test ? ['--features', 'test-webview'] : []),
])
if (smoke) {
  const temp = await mkdtemp(join(tmpdir(), 'sillage-native-test-'))
  try {
    // The Rust test executable injects its own offline transport. Use the actual Node service.
    await copyFile(join(runtime, 'bin/node'), join(temp, 'node'))
    for (const file of ['demo.json', 'previous.json', 'service.cjs', 'sillage-render'])
      await copyFile(join(resources, file), join(temp, file))
    await copyFile('tooling/google-fake.cjs', join(temp, 'google-fake.cjs'))
    await writeFile(join(temp, 'jeton.txt'), 'jeton-fictif-aucun-acces\n')
    await mkdir(join(temp, 'classique'))
    const history = new History(join(temp, 'classique/sillage.sqlite'))
    history.archive(await demoBefore())
    history.close()
    const schedules = new Schedules(join(temp, 'classique/planification.sqlite'))
    const start = Date.now() + 3_600_000
    const plan = {
      seed: 'https://classique.test/',
      limit: 5,
      javascript: false,
      cadence: 'weekly',
      start,
    }
    schedules.update({ action: 'add', plan })
    schedules.close()
    const sorted = { ignored: [{ code: 'noindex' }], done: [], rules: [] }
    writeTriage(join(temp, 'classique/tri.json'), plan.seed, sorted)
    const output = execFileSync(join(base, 'target/release/sillage-native'), [], {
      timeout: 90000,
      killSignal: 'SIGKILL',
      cwd: temp,
      env: {
        HOME: temp,
        TMPDIR: temp,
        CFFIXED_USER_HOME: temp,
        PATH: '/usr/bin:/bin',
        LANG: 'fr_FR.UTF-8',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf-8',
    })
    if (!output.includes('SILLAGE_TEST_OK'))
      throw new Error('La fenêtre Tauri ne confirme pas le parcours de test.')
    const { demo, rows } = JSON.parse(await readFile(join(temp, 'sillage-google-demo.json'), 'utf8'))
    assert.deepEqual([demo, rows.length], [true, 24])
    const { about, pages } = readPdf(join(temp, 'sillage-rapport.pdf'))
    assert.equal(about.Title, 'Rapport d’audit · Client fictif · Sillage')
    for (const { url } of rows) assert.ok(pages.some((text) => text.includes(url)))
    // Rien pour la démonstration ni pour l’envoi refusé. La seconde série, arrêtée, reste incomplète.
    const sent = (await readFile(join(temp, 'google.log'), 'utf8')).trim().split('\n')
    const site = 'https://www.atelier.example/'
    const search = ['pages', 'période d’avant', 'réponses des IA', 'requêtes']
    const analytics = ['pages', 'assistants par page', 'assistants']
    const series = [
      ...search.map((name) => `Search Console · ${site} · ${name}`),
      ...analytics.map((name) => 'GA4 · 123456789 · ' + name),
      'Indexation · ' + site,
      ...['mobile', 'desktop'].map((device) => `PageSpeed · ${device} · ${site}`),
    ]
    assert.deepEqual(sent.slice(0, series.length), series)
    assert.ok(sent.length < 2 * series.length, 'La série arrêtée est allée au bout.')
    console.log(
      'OK · WKWebView, démo, chat, crawl simulé, rendu JavaScript, historique, comparaison, visites planifiées, import, analyse, rapport PDF et Google simulé',
    )
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
