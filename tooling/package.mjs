import { execFileSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { packager } from '@electron/packager'
import { Resvg } from '@resvg/resvg-js'

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('Ce paquet nécessite macOS et Node.js pour Apple Silicon.')
}

delete process.env.ELECTRON_RUN_AS_NODE
const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'dist')
const source = join(dist, 'app')
const licenses = join(source, 'Licenses')
const electron = join(root, 'node_modules/electron')
const electronVersion = (await readFile(join(electron, 'dist/version'), 'utf8')).trim()
const run = (binary, ...args) => execFileSync(binary, args, { cwd: root, stdio: 'inherit' })

async function writeLicenses() {
  const dirs = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], {
    cwd: root,
    encoding: 'utf8',
  })
    .trim()
    .split(/\r?\n/)
    .filter((dir) => dir !== root)

  const notices = []
  for (const dir of dirs.sort()) {
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const files = (await readdir(dir))
      .filter((file) => /^(license|licence|notice|copying)(\..*)?$/i.test(file))
      .sort()
    if (!files.length && pkg.name === 'saxes' && pkg.version === '6.0.0') {
      const file = join(root, 'third-party/saxes-6.0.0.LICENSE')
      notices.push('--- saxes@6.0.0 / LICENSE ---\n\n' + (await readFile(file, 'utf8')))
      continue
    }
    if (!files.length) throw new Error(`Licence introuvable pour ${pkg.name}@${pkg.version}`)
    for (const file of files) {
      notices.push(
        `--- ${pkg.name}@${pkg.version} / ${file} ---\n\n${await readFile(join(dir, file), 'utf8')}`,
      )
    }
  }
  await mkdir(licenses, { recursive: true })
  await copyFile(join(root, 'LICENSE'), join(licenses, 'Sillage.txt'))
  await writeFile(join(licenses, 'Dependencies.txt'), notices.join('\n\n'))
  await copyFile(join(electron, 'dist/LICENSE'), join(licenses, 'Electron.txt'))
  await copyFile(
    join(electron, 'dist/LICENSES.chromium.html'),
    join(licenses, 'LICENSES.chromium.html'),
  )
}

async function makeIcon(work) {
  const svg = await readFile(join(root, 'desktop/icon.svg'))
  const iconset = join(work, 'Sillage.iconset')
  const icon = join(work, 'Sillage.icns')
  await mkdir(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const filename = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`
      const image = new Resvg(svg, { fitTo: { mode: 'width', value: size * scale } }).render()
      await writeFile(join(iconset, filename), image.asPng())
    }
  }
  run('/usr/bin/iconutil', '-c', 'icns', '-o', icon, iconset)
  return icon
}

await writeLicenses()
const work = await mkdtemp(join(dist, '.sillage-'))
try {
  const [output] = await packager({
    name: 'Sillage',
    appBundleId: 'org.sillage.seo',
    appCategoryType: 'public.app-category.developer-tools',
    // macOS affiche cette phrase avant la première connexion à un serveur du réseau privé.
    extendInfo: {
      NSLocalNetworkUsageDescription:
        'Sillage explore le serveur de ton réseau dont tu as saisi l’adresse.',
    },
    dir: source,
    out: dist,
    platform: 'darwin',
    arch: 'arm64',
    electronVersion,
    download: { checksums: JSON.parse(await readFile(join(electron, 'checksums.json'), 'utf8')) },
    prune: false,
    overwrite: true,
    asar: true,
    icon: await makeIcon(work),
    // Garder les mentions accessibles dans Contents/Resources sans devoir extraire app.asar.
    ignore: /^\/Licenses(?:\/|$)/,
    extraResource: [licenses, join(dist, 'sillage-mcp.cjs')],
  })

  const app = join(output, 'Sillage.app')
  const verify = (path) =>
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', '--verbose=2', path)
  // Signature ad hoc uniquement pour un usage local sur Apple Silicon.
  run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', app)
  verify(app)

  const folder = join(work, 'volume')
  const image = join(work, 'Sillage-arm64.dmg')
  await mkdir(folder)
  run('/usr/bin/ditto', '--norsrc', '--noextattr', app, join(folder, 'Sillage.app'))
  verify(join(folder, 'Sillage.app'))
  await symlink('/Applications', join(folder, 'Applications'))
  run(
    '/usr/bin/hdiutil',
    'create',
    '-volname',
    'Sillage',
    '-srcfolder',
    folder,
    '-fs',
    'HFS+',
    '-format',
    'UDZO',
    image,
  )
  run('/usr/bin/hdiutil', 'verify', image)
  await rename(image, join(dist, 'Sillage-arm64.dmg'))
  console.log(
    `Application locale prête dans ${app}\nImage disque vérifiée dans ${join(dist, 'Sillage-arm64.dmg')}`,
  )
} finally {
  await rm(work, { recursive: true, force: true })
}
