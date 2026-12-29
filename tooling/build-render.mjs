// Compile le programme qui affiche dans WebKit les pages lues par Sillage Native, et ses rapports. Le
// compilateur Swift vient avec Xcode ou ses outils en ligne de commande.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const minimumSystem = '14.5'
const root = resolve(import.meta.dirname, '..')
const sources = ['native/render/main.swift', 'native/render/print.swift']
const plist = 'native/render/Info.plist'
const folder = join(root, 'native/target/render')

/** Chemin du programme. Il n’est compilé que si une de ses sources a changé. */
export function buildRenderer({ fresh = false } = {}) {
  const program = join(folder, 'sillage-render')
  const date = (path) => statSync(join(root, path)).mtimeMs
  const known = existsSync(program) && statSync(program).mtimeMs
  if (!fresh && [...sources, plist, 'tooling/build-render.mjs'].every((path) => date(path) < known))
    return program
  mkdirSync(folder, { recursive: true })
  // Deux essais lancés ensemble ne se partagent jamais un programme à moitié écrit.
  const draft = `${program}-${process.pid}`
  const section = ['-sectcreate', '__TEXT', '__info_plist', plist].flatMap((arg) => ['-Xlinker', arg])
  const target = 'arm64-apple-macos' + minimumSystem
  const options = ['-O', '-swift-version', '6', '-target', target]
  execFileSync('/usr/bin/xcrun', ['swiftc', ...options, ...section, '-o', draft, ...sources], {
    cwd: root,
    stdio: 'inherit',
  })
  renameSync(draft, program)
  return program
}

if (import.meta.main) buildRenderer()
