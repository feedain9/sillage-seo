import { execFileSync } from 'node:child_process'
import {
  chmod,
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
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { minimumSystem } from './build-render.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('Cet assemblage nécessite macOS et Node.js pour Apple Silicon.')
}

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'dist')
const output = join(dist, 'native')
const desktop = join(root, 'native/desktop')
const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const config = await json(join(desktop, 'tauri.conf.json'))
const name = 'Sillage Native'
const appName = name + '.app'
const executable = 'sillage-native'
const expected = '0.5.0-beta.9'
if (
  config.productName !== name ||
  config.identifier !== 'org.sillage.native' ||
  config.version !== expected
)
  throw new Error('Vérifier la version et le numéro de compilation dans le script macOS.')
const imageName = 'Sillage-Native-' + expected + '-arm64.dmg'
const run = (binary, ...args) => execFileSync(binary, args, { cwd: root, stdio: 'inherit' })
const capture = (binary, ...args) =>
  execFileSync(binary, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })

async function notices(dir) {
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice)([._-].*)?$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()
  return Promise.all(
    files.map(async (file) => file + '\n\n' + (await readFile(join(dir, file), 'utf8'))),
  )
}

async function npmNotices() {
  const dirs = capture('npm', 'ls', '--omit=dev', '--all', '--parseable')
    .trim()
    .split(/\r?\n/)
    .filter((dir) => dir !== root)
    .sort()
  const sections = []
  for (const dir of dirs) {
    const pkg = await json(join(dir, 'package.json'))
    const label = pkg.name + '@' + pkg.version
    const texts = await notices(dir)
    if (!texts.length && label === 'saxes@6.0.0')
      texts.push(await readFile(join(root, 'third-party/saxes-6.0.0.LICENSE'), 'utf8'))
    if (!texts.length) throw new Error('Licence introuvable pour ' + label)
    sections.push(['--- ' + label + ' ---', ...texts].join('\n\n'))
  }
  return sections.join('\n\n')
}

// Some crates refer to licenses kept at the workspace root outside their tarball.
// The pinned upstream revisions are documented in third-party/native/README.md.
async function rustNotices() {
  const { packages } = JSON.parse(
    capture(
      'cargo',
      'metadata',
      '--locked',
      '--format-version',
      '1',
      '--manifest-path',
      join(desktop, 'Cargo.toml'),
      '--filter-platform',
      'aarch64-apple-darwin',
    ),
  )
  const extra = (name) => readFile(join(root, 'third-party/native', name + '.txt'), 'utf8')
  const sections = []
  for (const pkg of packages.sort((a, b) => a.id.localeCompare(b.id))) {
    if (!pkg.source && ['sillage-core', 'sillage-native'].includes(pkg.name)) continue
    const label = pkg.name + '@' + pkg.version
    const texts = await notices(dirname(pkg.manifest_path))
    if (pkg.repository === 'https://github.com/madsmtm/objc2' && !texts.length) {
      texts.push(await extra('objc2'), await extra('MIT'))
    } else if (pkg.name.startsWith('unic-') && pkg.version === '0.9.0' && !texts.length) {
      texts.push(await extra('MIT'))
    } else if (label === 'alloc-stdlib@0.2.4' || label === 'defmt-parser@1.0.0') {
      texts.push(await extra(pkg.name))
    } else if (label === 'selectors@0.36.1' || label === 'selectors@0.41.0') {
      texts.push(await extra('MPL-2.0'))
    } else if (pkg.name === 'siphasher') {
      texts.push(await extra('MIT'))
    }
    if (!texts.length || !pkg.license) throw new Error('Licence Rust introuvable pour ' + label)
    sections.push(
      [
        '--- ' + label + ' · ' + pkg.license + ' ---',
        'https://crates.io/crates/' + pkg.name + '/' + pkg.version,
        ...pkg.authors,
        ...texts,
      ].join('\n\n'),
    )
  }
  return sections.join('\n\n')
}

async function makeIcon(work, resources) {
  const svg = await readFile(join(root, 'desktop/icon.svg'))
  const iconset = join(work, 'Sillage.iconset')
  await mkdir(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
      const icon = new Resvg(svg, { fitTo: { mode: 'width', value: size * scale } }).render()
      await writeFile(join(iconset, file), icon.asPng())
    }
  }
  run('/usr/bin/iconutil', '-c', 'icns', '-o', join(resources, 'Sillage.icns'), iconset)
}

// Copy regular build outputs only. Never include local profiles, hidden files or symlinks.
async function copyResources(from, to) {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue
    if (entry.name.startsWith('.') || /\.(sqlite.*|pem|key|log)$/i.test(entry.name))
      throw new Error('Ressource locale inattendue.')
    const source = join(from, entry.name)
    const target = join(to, entry.name)
    if (entry.isDirectory()) await copyResources(source, target)
    else if (entry.isFile()) await copyFile(source, target)
    else throw new Error('Lien ou fichier spécial dans les ressources.')
  }
}

const personalPaths = [root, homedir() + '/']
// Le même dossier, une fois le début de son chemin remplacé par build-native.mjs.
if (root.startsWith(homedir() + '/')) personalPaths.push(root.replace(homedir(), '/build'))
if (tmpdir().includes('/var/folders/')) personalPaths.push(tmpdir() + '/')
async function checkPaths(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) {
      await checkPaths(file)
      continue
    }
    const data = await readFile(file)
    if (personalPaths.some((path) => data.includes(path)))
      throw new Error(
        'Un chemin personnel est présent dans ' + entry.name + '. Vérifier les chemins de compilation.',
      )
  }
}

const sign = (path) => run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', path)
const verify = (path) => run('/usr/bin/codesign', '--verify', '--deep', '--strict', '--verbose=2', path)

await mkdir(output, { recursive: true })
const work = await mkdtemp(join(output, '.build-'))
try {
  const volume = join(work, 'volume')
  const app = join(volume, appName)
  const contents = join(app, 'Contents')
  const macOS = join(contents, 'MacOS')
  const resources = join(contents, 'Resources')
  const licenses = join(resources, 'Licenses')
  const binary = join(macOS, executable)
  const helpers = ['node', 'sillage-render'].map((file) => join(resources, file))
  const plist = join(contents, 'Info.plist')
  await mkdir(macOS, { recursive: true })
  await copyFile(join(desktop, 'target/release', executable), binary)
  if ((await readFile(binary)).includes('SILLAGE_TEST_OK'))
    throw new Error('Binaire de test détecté. Relancer npm run package:native.')
  await copyResources(join(desktop, 'resources'), resources)
  for (const file of [binary, ...helpers]) {
    await chmod(file, 0o755)
    // Apple lipo consumes every argument after -verify_arch as an architecture.
    run('/usr/bin/lipo', file, '-verify_arch', 'arm64')
  }
  await writeFile(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>fr</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleExecutable</key><string>${executable}</string>
  <key>CFBundleIconFile</key><string>Sillage.icns</string>
  <key>CFBundleIdentifier</key><string>${config.identifier}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.5.0</string>
  <key>CFBundleVersion</key><string>5009</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>LSMinimumSystemVersion</key><string>${minimumSystem}</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>Sillage explore le serveur de ton réseau dont tu as saisi l’adresse.</string>
</dict>
</plist>
`,
  )
  run('/usr/bin/plutil', '-lint', plist)
  await makeIcon(work, resources)
  await mkdir(licenses, { recursive: true })
  await copyFile(join(root, 'LICENSE'), join(licenses, 'Sillage.txt'))
  await writeFile(join(licenses, 'Dependencies.txt'), await npmNotices())
  await writeFile(join(licenses, 'Rust.txt'), await rustNotices())
  for (const file of helpers) {
    sign(file)
    verify(file)
  }
  sign(app)
  verify(app)
  await checkPaths(contents)
  await symlink('/Applications', join(volume, 'Applications'))
  const image = join(work, imageName)
  run(
    '/usr/bin/hdiutil',
    'create',
    '-volname',
    name,
    '-srcfolder',
    volume,
    '-fs',
    'HFS+',
    '-format',
    'UDZO',
    image,
  )
  run('/usr/bin/hdiutil', 'verify', image)
  const destination = join(output, appName)
  await rm(destination, { recursive: true, force: true })
  await rename(app, destination)
  await rename(image, join(dist, imageName))
  console.log(
    'Application vérifiée dans dist/native/' + appName + '\nImage vérifiée dans dist/' + imageName,
  )
} finally {
  await rm(work, { recursive: true, force: true })
}
