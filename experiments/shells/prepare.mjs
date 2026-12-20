import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { demo } from '../../src/demo.ts'

const cwd = import.meta.dirname
const desktop = join(cwd, '../../desktop')
const web = join(cwd, 'web')
await mkdir(web, { recursive: true })
await mkdir(join(cwd, 'icons'), { recursive: true })
const icon = new Resvg(await readFile(join(desktop, 'icon.svg')))
await writeFile(join(cwd, 'icons/icon.png'), icon.render().asPng())
await copyFile(join(desktop, 'index.html'), join(web, 'index.html'))
await build({
  stdin: {
    contents: "import './fixture.js'; import '../../desktop/ui.tsx'",
    resolveDir: cwd,
  },
  define: {
    __DEMO__: JSON.stringify(await demo()),
    'process.env.NODE_ENV': '"production"',
  },
  outfile: join(web, 'ui.js'),
  bundle: true,
  minify: true,
  jsx: 'automatic',
  target: ['safari16', 'chrome130'],
})
