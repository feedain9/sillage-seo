import { execFileSync, spawn } from 'node:child_process'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import electron from 'electron'

if (process.platform !== 'darwin') throw new Error('Cet essai cible macOS')
const here = import.meta.dirname
const tauri = join(here, 'target/release/sillage-shell-bench')
const harness = join(here, 'electron.cjs')
const require = createRequire(import.meta.url)

function bytes(path) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) return 0
  if (stat.isFile()) return stat.size
  return readdirSync(path).reduce((sum, item) => sum + bytes(join(path, item)), 0)
}

async function trial(name) {
  const home = mkdtempSync(join(tmpdir(), 'sillage-shell-bench-'))
  const env = {
    PATH: '/usr/bin:/bin',
    LANG: 'fr_FR.UTF-8',
    HOME: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: home,
  }
  const [file, args] =
    name === 'tauri'
      ? [tauri, []]
      : [electron, ['--user-data-dir=' + home, '--disable-background-networking', harness]]
  try {
    return await new Promise((resolve, reject) => {
      const start = performance.now()
      const child = spawn(file, args, { cwd: home, env, stdio: ['ignore', 'pipe', 'inherit'] })
      const timer = setTimeout(() => child.kill('SIGKILL'), 45_000)
      let stdout = ''
      let elapsed
      child.stdout.on('data', (data) => {
        stdout += data
        if (!elapsed && stdout.includes('SILLAGE_BENCH_READY\n')) {
          elapsed = Math.round(performance.now() - start)
        }
      })
      child.on('error', reject)
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        if (code === 0 && elapsed) resolve(elapsed)
        else reject(new Error(name + ' · signal de fin absent ou erreur ' + (signal || code)))
      })
    })
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

const times = { tauri: [], electron: [] }
for (let index = 0; index <= 5; index++) {
  for (const name of index % 2 ? ['electron', 'tauri'] : ['tauri', 'electron']) {
    const ms = await trial(name)
    console.error(name, index === 0 ? 'préchauffage' : index, ms + ' ms')
    if (index > 0) times[name].push(ms)
    await sleep(500)
  }
}

const median = (series) => series.toSorted((a, b) => a - b)[2]
console.log(
  JSON.stringify(
    {
      macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
      arch: process.arch,
      versions: { tauri: '2.11.5', electron: require('electron/package.json').version },
      ms: times,
      medianMs: { tauri: median(times.tauri), electron: median(times.electron) },
      bytes: {
        tauriWithUi: bytes(tauri),
        electronWithUi:
          bytes(resolve(dirname(electron), '../..')) + bytes(harness) + bytes(join(here, 'web')),
        uiUncompressed: bytes(join(here, 'web')),
      },
    },
    null,
    2,
  ),
)
