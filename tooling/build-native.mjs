import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, writeFile, readFile, rm, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { build } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { demo, demoBefore } from '../src/demo.ts'

if (process.platform !== 'darwin' || process.arch !== 'arm64')
  throw new Error('Mac Apple Silicon requis.')
const test = process.argv.includes('--smoke')
const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const base = resolve('native/desktop')
const web = join(base, 'web')
const resources = join(base, 'resources')
const runtime = resolve('native/node_modules/node-bin-darwin-arm64')
const env = { ...process.env, RUSTFLAGS: '--remap-path-prefix=' + homedir() + '=/build' }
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
if (test) {
  const temp = await mkdtemp(join(tmpdir(), 'sillage-native-test-'))
  try {
    // Test transport is compiled only in this isolated directory, never in the app resources.
    await copyFile(join(runtime, 'bin/node'), join(temp, 'node'))
    for (const file of ['demo.json', 'previous.json'])
      await copyFile(join(resources, file), join(temp, file))
    await build({
      ...service,
      entryPoints: ['desktop/native-service.ts'],
      outfile: join(temp, 'service.cjs'),
      plugins: [
        {
          name: 'simulation-native',
          setup(b) {
            b.onResolve({ filter: /crawler\.ts$/ }, (a) =>
              a.importer.endsWith('native-service.ts')
                ? { path: resolve('tooling/native-fixture.ts') }
                : undefined,
            )
          },
        },
      ],
    })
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
    console.log(
      'OK · WKWebView, démo, chat, crawl simulé, file Rust, historique, comparaison et analyse',
    )
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
