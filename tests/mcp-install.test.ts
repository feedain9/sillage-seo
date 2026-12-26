import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { launcherScript } from '../src/mcp-install.ts'
import { cli, directory } from './mcp-client.ts'

// Faux clients. Ils notent leurs arguments, tiennent la même configuration que les vrais et
// répondent comme eux. AILLEURS simule un client qui écrit dans un autre compte.
const fake = (name: string) => `#!${process.execPath}
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname } = require('node:path')
const { HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, AILLEURS, PANNE } = process.env
const args = process.argv.slice(2)
const dir = { claude: CLAUDE_CONFIG_DIR, codex: CODEX_HOME }['${name}']
appendFileSync(HOME + '/appels', JSON.stringify(['${name}', dir ?? '', ...args]) + '\\n')
if (PANNE?.split(',').some((p) => p === '${name}' || p === '${name} ' + args[1])) { console.error('configuration verrouillée\\ndétail'); process.exit(1) }
const path = AILLEURS || {
  claude: (dir ?? HOME) + '/.claude.json',
  codex: (dir ?? HOME + '/.codex') + '/config.toml',
  pdev: HOME + '/.paradev/agent/mcp.json',
}['${name}']
const data = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
data.mcpServers ??= {}
if (args[1] === 'remove') {
  if (!data.mcpServers.sillage && '${name}' === 'codex') console.log("No MCP server named 'sillage' found.")
  if (!data.mcpServers.sillage && '${name}' === 'pdev') { console.error('No global MCP server named "sillage" in ' + path); process.exit(1) }
  delete data.mcpServers.sillage
} else if (args[1] === 'add-json') data.mcpServers.sillage = JSON.parse(readFileSync(0))
else {
  if (data.mcpServers.sillage && '${name}' === 'claude') process.exit(1)
  const [command, ...rest] = args.slice(args.indexOf('--') + 1)
  data.mcpServers.sillage = { type: 'stdio', command, args: rest }
}
mkdirSync(dirname(path), { recursive: true })
writeFileSync(path, JSON.stringify(data))
`
type Report = {
  launcher: string | null
  clients: { client: string; state: string; detail?: string }[]
  next?: string
}

function machine(t: TestContext, clients = ['codex', 'claude', 'pdev']) {
  const home = directory(t)
  const bin = join(home, 'bin')
  mkdirSync(bin)
  for (const name of clients) writeFileSync(join(bin, name), fake(name), { mode: 0o755 })
  const run = (args: string[], env = {}) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, 'mcp', ...args], {
        cwd: home,
        env: { HOME: home, PATH: bin + ':/usr/bin:/bin', ...env },
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    ) as Report
  const calls = () => {
    const path = join(home, 'appels')
    if (!existsSync(path)) return []
    const lines = readFileSync(path, 'utf8').trim().split('\n')
    writeFileSync(path, '')
    return lines.filter(Boolean).map((line) => JSON.parse(line) as string[])
  }
  const states = ({ clients }: Report) => clients.map(({ client, state }) => [client, state])
  return { home, bin, run, calls, states, launcher: join(home, '.local/bin/sillage-mcp') }
}

test('Installation dans Codex, Paradev et chaque profil Claude Code, puis retrait', (t) => {
  const { home, run, calls, states, launcher } = machine(t)
  const second = join(home, '.claude-2')
  for (const dir of [second, join(home, '.claude-vide')]) mkdirSync(dir)
  writeFileSync(join(home, '.claude.json'), '{"projects":{"/x":{}}}')
  // Une ancienne inscription pointe vers une version précise de l’application.
  writeFileSync(
    join(second, '.claude.json'),
    '{"mcpServers":{"sillage":{"command":"/ancien/node","args":["x"]},"autre":{"command":"y"}}}',
  )

  const planned = run(['install', '--dry-run'])
  assert.deepEqual(calls(), [])
  assert.equal(existsSync(launcher), false)
  assert.ok(planned.clients.every(({ state }) => state === 'prévu'))
  assert.match(JSON.stringify(planned), /codex mcp add sillage -- /)

  const report = run(['install'])
  assert.equal(report.launcher, launcher)
  assert.deepEqual(states(report), [
    ['Codex · ~/.codex/config.toml', 'inscrit'],
    ['Claude Code · ~/.claude.json', 'inscrit'],
    ['Claude Code · ~/.claude-2/.claude.json', 'inscrit'],
    ['Paradev · ~/.paradev/agent/mcp.json', 'inscrit'],
  ])
  const done = calls()
  assert.deepEqual(done[0], ['codex', '', 'mcp', 'add', 'sillage', '--', launcher, '--workspace'])
  assert.deepEqual(
    done.filter(([name]) => name === 'claude').map(([, dir, , action]) => [dir, action]),
    [
      ['', 'add'],
      [second, 'remove'],
      [second, 'add'],
    ],
  )
  assert.deepEqual(done.at(-1)?.slice(0, 7), [
    ...['pdev', '', 'mcp', 'add', 'sillage', '--exposure', 'deferred'],
  ])
  for (const path of [join(home, '.claude.json'), join(second, '.claude.json')])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).mcpServers.sillage, {
      type: 'stdio',
      command: launcher,
      args: ['--workspace'],
    })
  assert.ok(JSON.parse(readFileSync(join(second, '.claude.json'), 'utf8')).mcpServers.autre)
  assert.equal(statSync(launcher).mode & 0o777, 0o755)

  // Le lanceur installé répond vraiment et indique sa propre commande.
  const status = execFileSync(launcher, ['status'], { cwd: home, env: { HOME: home } })
  assert.ok(String(status).includes(`'${launcher}' site https://example.org`))

  const again = run(['install', 'claude'])
  assert.deepEqual(
    states(again).map(([, state]) => state),
    ['déjà inscrit', 'déjà inscrit'],
  )
  assert.deepEqual(calls(), [])

  assert.deepEqual(
    states(run(['uninstall'])).map(([, state]) => state),
    ['retiré', 'retiré', 'retiré', 'retiré'],
  )
  assert.equal(existsSync(launcher), false)
  assert.equal(
    JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers.sillage,
    undefined,
  )
})

test('Le lanceur partagé reste tant qu’un client peut en dépendre', (t) => {
  const { home, bin, run, states, launcher } = machine(t)
  run(['install'])
  assert.equal(run(['uninstall', 'codex']).launcher, launcher)
  assert.equal(run(['uninstall'], { PANNE: 'pdev' }).launcher, launcher)
  // La commande a disparu du PATH, mais l’inscription démarre encore ce lanceur.
  run(['install', 'claude'])
  rmSync(join(bin, 'claude'))
  const kept = run(['uninstall'])
  assert.deepEqual(states(kept), [
    ['Codex · ~/.codex/config.toml', 'absent'],
    ['Claude Code', 'non installé'],
    ['Paradev · ~/.paradev/agent/mcp.json', 'retiré'],
  ])
  assert.equal(kept.next, 'Lanceur conservé. Il est encore cité dans ~/.claude.json.')
  assert.ok(existsSync(launcher))
  // Rien n’est plus inscrit nulle part. Les réponses « inconnu » ne sont pas des échecs.
  writeFileSync(join(home, '.claude.json'), '{}')
  const last = run(['uninstall'])
  assert.deepEqual([last.launcher, last.next], [null, undefined])
  assert.ok(last.clients.every(({ state }) => ['absent', 'non installé'].includes(state)))
  assert.equal(existsSync(launcher), false)
})

test('Chaque compte Codex est inscrit, sans passer par le relais d’un terminal Paradev', (t) => {
  const { home, bin, run, calls, states } = machine(t, ['codex', 'claude'])
  const second = join(home, '.codex-2')
  const offline = join(home, '.codex-3')
  for (const dir of [second, offline, join(home, '.codexbar')]) mkdirSync(dir)
  writeFileSync(join(second, 'auth.json'), '{}')
  writeFileSync(join(offline, 'config.toml'), '{}')
  // Le relais impose le compte par défaut du terminal. Il annoncerait un succès au mauvais endroit.
  const relays = join(home, 'relais')
  mkdirSync(relays)
  for (const name of ['codex', 'claude'])
    writeFileSync(
      join(relays, name),
      `#!/bin/bash\n# Superset agent-wrapper v5\necho relais >> "$HOME/relais/appels"\n`,
      { mode: 0o755 },
    )
  const env = { PATH: [relays, bin, '/usr/bin', '/bin'].join(':') }
  assert.deepEqual(states(run(['install'], env)), [
    ['Codex · ~/.codex/config.toml', 'inscrit'],
    ['Codex · ~/.codex-2/config.toml', 'inscrit'],
    ['Codex · ~/.codex-3/config.toml', 'inscrit'],
    ['Claude Code · ~/.claude.json', 'inscrit'],
    ['Paradev', 'non installé'],
  ])
  assert.deepEqual(
    calls().map(([name, dir]) => [name, dir]),
    [
      ['codex', ''],
      ['codex', second],
      ['codex', offline],
      ['claude', ''],
    ],
  )
  assert.equal(existsSync(join(relays, 'appels')), false)
})

test('Un nouveau lanceur qui ne répond pas laisse l’ancien en place', (t) => {
  const { home, run, launcher } = machine(t, ['codex'])
  run(['install'])
  const old = readFileSync(launcher, 'utf8') + '# version en service\n'
  writeFileSync(launcher, old)
  // L’application trouvée ne connaît pas encore les sites par projet.
  const resources = join(home, 'Applications/Sillage Native.app/Contents/Resources')
  mkdirSync(resources, { recursive: true })
  writeFileSync(join(resources, 'sillage-mcp.cjs'), '')
  writeFileSync(join(resources, 'node'), '#!/bin/sh\nexit 2\n', { mode: 0o755 })
  assert.throws(
    () => run(['install']),
    (error: { stderr: string }) => /Mets l’application à jour/.test(error.stderr),
  )
  assert.equal(readFileSync(launcher, 'utf8'), old)
  assert.deepEqual(readdirSync(dirname(launcher)), ['sillage-mcp'])
})

test('Une inscription acceptée mais écrite ailleurs n’est pas annoncée comme un succès', (t) => {
  const { home, run } = machine(t, ['claude'])
  const { clients } = run(['install', 'claude'], { AILLEURS: join(home, 'autre.json') })
  assert.deepEqual(clients, [
    {
      client: 'Claude Code · ~/.claude.json',
      state: 'à vérifier',
      detail: 'Commande acceptée, mais ce fichier ne cite pas ~/.local/bin/sillage-mcp.',
    },
  ])
})

test('Une mise à jour ratée dans Claude Code rétablit l’ancienne inscription', (t) => {
  const { home, run, calls } = machine(t, ['claude'])
  const config = join(home, '.claude.json')
  const old = { command: '/ancien/node', args: ['x'], env: { JETON: 'secret' } }
  writeFileSync(config, JSON.stringify({ mcpServers: { sillage: old } }))
  const { clients } = run(['install', 'claude'], { PANNE: 'claude add' })
  assert.deepEqual(clients, [
    {
      client: 'Claude Code · ~/.claude.json',
      state: 'échec',
      detail: 'configuration verrouillée · ancienne inscription rétablie',
    },
  ])
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')).mcpServers.sillage, old)
  assert.doesNotMatch(JSON.stringify(calls()), /secret/)
  // Un client peut se fermer sans lire une longue entrée. L’échec est noté, sans plantage.
  old.env.JETON = 'secret'.repeat(50_000)
  writeFileSync(config, JSON.stringify({ mcpServers: { sillage: old } }))
  const lost = run(['install', 'claude'], { PANNE: 'claude add,claude add-json' })
  assert.match(String(lost.clients[0].detail), /ancienne inscription perdue$/)
})

test('Installation partielle · clients absents, échec isolé et fichier d’un autre programme', (t) => {
  const { home, run, states, launcher } = machine(t, ['codex', 'pdev'])
  const report = run(['install'], { PANNE: 'codex' })
  assert.deepEqual(states(report), [
    ['Codex · ~/.codex/config.toml', 'échec'],
    ['Claude Code', 'non installé'],
    ['Paradev · ~/.paradev/agent/mcp.json', 'inscrit'],
  ])
  assert.equal(report.clients[0].detail, 'configuration verrouillée')
  const fail = (args: string[], message: RegExp) =>
    assert.throws(
      () => run(args),
      (error: { stderr: string }) => message.test(error.stderr),
    )
  fail(['install', 'autre'], /Usage/)
  fail(['install', '--dry-run', '--dry-run'], /Usage/)
  writeFileSync(launcher, '#!/bin/sh\nautre programme\n')
  fail(['install'], /autre programme/)
  assert.match(readFileSync(launcher, 'utf8'), /autre programme/)
  run(['uninstall'])
  assert.match(readFileSync(launcher, 'utf8'), /autre programme/)
  assert.equal(existsSync(join(home, '.claude.json')), false)
})

test('Lanceur · application du compte d’abord, arguments transmis et absence expliquée', (t) => {
  const home = directory(t)
  const script = join(home, 'sillage-mcp')
  const run = (...args: string[]) =>
    spawnSync(script, args, { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  // /Applications peut contenir une vraie copie. Le test ne regarde que le dossier isolé.
  const isolated = (text: string) => text.replace(' /Applications;', ';')
  writeFileSync(script, isolated(launcherScript()), { mode: 0o755 })
  const missing = run('status')
  assert.equal(missing.status, 3)
  assert.match(missing.stderr, /Installe Sillage Native/)
  writeFileSync(script, isolated(launcherScript(['/bin/echo', "l'arbre", 'mcp'])))
  assert.equal(run('a b', '$HOME').stdout, "l'arbre mcp a b $HOME\n")
  const resources = join(home, 'Applications/Sillage Native.app/Contents/Resources')
  mkdirSync(resources, { recursive: true })
  writeFileSync(join(resources, 'sillage-mcp.cjs'), '')
  writeFileSync(join(resources, 'node'), '#!/bin/sh\necho "$SILLAGE_MCP_COMMAND|$2|$#"\n', {
    mode: 0o755,
  })
  assert.equal(run('call x').stdout, script + '|call x|2\n')
})
