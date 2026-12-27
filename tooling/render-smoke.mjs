import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import executable from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'sillage-dom-'))
try {
  const script = join(profile, 'test.cjs')
  await build({
    entryPoints: ['tooling/test-render.ts'],
    bundle: true,
    external: ['electron'],
    platform: 'node',
    format: 'cjs',
    outfile: script,
  })
  const result = spawnSync(
    executable,
    [
      '-r',
      resolve('tooling/discret.cjs'),
      script,
      '--user-data-dir=' + profile,
      '--disable-background-networking',
    ],
    {
      stdio: 'inherit',
      timeout: 45000,
      env: { HOME: profile, TMPDIR: profile, PATH: '/usr/bin:/bin' },
    },
  )
  if (result.status !== 0) throw result.error ?? new Error('Échec du test Chromium.')
} finally {
  await rm(profile, { recursive: true, force: true })
}
