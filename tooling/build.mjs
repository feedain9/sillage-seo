import { build } from 'esbuild'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import manifest from '../package.json' with { type: 'json' }
// Un essai construit ailleurs que dans dist, pour ne pas gêner les autres.
const outdir = join(process.argv[2] ?? 'dist', 'app')
await mkdir(outdir, { recursive: true })
const shared = { bundle: true, legalComments: 'eof', outdir, logLevel: 'info' }
await Promise.all([
  build({
    bundle: true,
    legalComments: 'eof',
    logLevel: 'info',
    entryPoints: ['tooling/mcp-entry.ts'],
    outfile: join(outdir, '../sillage-mcp.cjs'),
    format: 'cjs',
    target: 'node24',
    platform: 'node',
  }),
  build({
    ...shared,
    entryPoints: ['main', 'preload', 'render-preload', 'worker'].map((name) => `desktop/${name}.ts`),
    format: 'cjs',
    target: 'node24',
    platform: 'node',
    external: ['electron'],
    outExtension: { '.js': '.cjs' },
  }),
  build({
    ...shared,
    entryPoints: ['desktop/ui.tsx'],
    target: 'chrome140',
    minify: true,
    platform: 'browser',
    jsx: 'automatic',
  }),
  ...['index.html', 'icon.svg'].map((name) => copyFile('desktop/' + name, outdir + '/' + name)),
  writeFile(
    outdir + '/package.json',
    JSON.stringify({
      name: 'sillage',
      productName: 'Sillage',
      version: manifest.version,
      main: 'main.cjs',
      license: manifest.license,
    }),
  ),
])
