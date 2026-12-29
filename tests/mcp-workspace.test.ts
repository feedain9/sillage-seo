import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { allowedOrigin, commandName, workspace } from '../src/mcp-workspace.ts'
import { call, cli, directory, reject, stdio } from './mcp-client.ts'

const origin = 'https://example.org'

function fixture(t: TestContext) {
  const home = directory(t)
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: home,
      stdio: 'pipe',
      env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    })
  const site = join(home, 'site')
  const branch = join(home, 'site branche')
  git('init', '-q', site)
  git(
    ...['-C', site, '-c', 'user.name=Test', '-c', 'user.email=test@example.test'],
    ...['commit', '-qm', 'Test', '--allow-empty'],
  )
  git('-C', site, 'worktree', 'add', '-qb', 'branche', branch)
  const run = (cwd: string, ...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, 'mcp', ...args], {
        cwd,
        env: { HOME: home },
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    )
  const connect = (cwd: string, ...args: string[]) =>
    stdio(t, ['--workspace', ...args], cwd, { HOME: home })
  return { home, site, branch, run, connect, choices: join(home, '.config/sillage/projects') }
}

test('Choix du site partagé par les worktrees du dépôt, hors du dépôt et révocable sans reconnexion', async (t) => {
  const { home, site, branch, run, connect, choices } = fixture(t)
  const sub = join(branch, 'sub')
  const other = join(home, 'autre')
  mkdirSync(sub)
  mkdirSync(join(other, '.git'), { recursive: true })
  writeFileSync(join(other, 'sillage.json'), '{"origin":"https://unexpected.test"}')
  const client = await connect(site)
  assert.equal((await call(client, 'audit_summary')).allowedOrigin, null)

  const saved = run(sub, 'site', origin, '--max-pages', '9')
  assert.equal(saved.allowedOrigin, origin)
  assert.equal(saved.project, 'site')
  const config = join(choices, readdirSync(choices)[0])
  assert.equal(readdirSync(choices).length, 1)
  assert.equal(statSync(config).mode & 0o777, 0o600)
  const grant = { origin, maxPages: 9, scripts: true, external: true }
  assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), grant)
  assert.deepEqual(readdirSync(site), ['.git'])
  assert.deepEqual(readdirSync(branch).sort(), ['.git', 'sub'])
  for (const dir of [site, branch, sub]) assert.deepEqual(workspace(dir, home).read(), grant)
  symlinkSync(site, join(home, 'alias'))
  assert.deepEqual(workspace(join(home, 'alias'), home).read(), grant)
  assert.equal(workspace(other, home).read(), undefined)

  // La session ouverte avant le choix le voit aussi.
  const elsewhere = await connect(other, '--project', site)
  for (const c of [client, elsewhere]) {
    const summary = await call(c, 'audit_summary')
    assert.equal(summary.allowedOrigin, origin)
    assert.equal(summary.source, 'demo')
    assert.equal(summary.maxPages, 9)
    assert.equal(summary.savedAudits, 0)
  }
  const unbound = await connect(other)
  assert.equal((await call(unbound, 'audit_summary')).allowedOrigin, null)
  assert.equal((await unbound.listTools()).tools.length, 17)
  await reject(unbound, 'crawl_site', {}, /adresse/)
  await reject(
    unbound,
    'crawl_site',
    { url: origin + '/' },
    /site https:\/\/example\.org --max-pages 100/,
  )
  await reject(client, 'crawl_site', { url: origin + '/', limit: 10 }, /--max-pages 10/)
  await reject(client, 'crawl_site', { url: 'https://other.test/' }, /n’autorise pas encore/)

  assert.equal(run(site, 'reset').allowedOrigin, null)
  assert.equal(workspace(branch, home).read(), undefined)
  assert.equal((await call(client, 'audit_summary')).allowedOrigin, null)
  await reject(client, 'list_audits', {}, /Aucun site autorisé/)
})

test('Un dossier ne peut pas emprunter le site d’un autre dépôt', async (t) => {
  const { home, site, branch } = fixture(t)
  workspace(site, home).site(origin)
  assert.equal(workspace(branch, home).read()?.origin, origin)
  // Fichier .git écrit à la main vers un worktree existant, puis vers un worktree imaginaire.
  const forged = join(home, 'forge')
  mkdirSync(forged)
  writeFileSync(join(forged, '.git'), readFileSync(join(branch, '.git')))
  assert.equal(workspace(forged, home).read(), undefined)
  writeFileSync(join(forged, '.git'), 'gitdir: ' + join(site, '.git/worktrees/absent'))
  assert.equal(workspace(forged, home).read(), undefined)
  writeFileSync(join(forged, '.git'), 'gitdir: ' + join(site, '.git'))
  assert.equal(workspace(forged, home).read(), undefined)
  // Un dossier d’administration fourni avec le projet désigne un autre dépôt.
  const admin = join(forged, 'faux')
  mkdirSync(admin)
  writeFileSync(join(forged, '.git'), 'gitdir: ' + admin)
  writeFileSync(join(admin, 'commondir'), join(site, '.git'))
  writeFileSync(join(admin, 'gitdir'), join(forged, '.git'))
  assert.equal(workspace(forged, home).read(), undefined)
  // Un dépôt recréé au même emplacement repart sans autorisation.
  renameSync(site, join(home, 'ancien'))
  cpSync(join(home, 'ancien'), site, { recursive: true })
  assert.equal(workspace(site, home).read(), undefined)
})

test('Le dossier personnel n’est jamais un projet', (t) => {
  const { home } = fixture(t)
  mkdirSync(join(home, 'Documents'))
  assert.throws(() => workspace(home, home).site(origin), /dossier personnel/)
  mkdirSync(join(home, '.git'))
  assert.throws(() => workspace(join(home, 'Documents'), home).site(origin), /dossier personnel/)
  assert.throws(() => workspace('relatif', home), /absolu/)
})

test('Un agent sans client MCP peut aussi lire la démo via le CLI', (t) => {
  const { site, run } = fixture(t)
  assert.equal(run(site, 'status').allowedOrigin, null)
  assert.equal(run(site, 'tools').length, 17)
  const results = run(site, 'call', 'audit_findings', '{"code":"http_4xx","limit":1}')
  assert.equal(results.total, 2)
  assert.equal(results.source, 'demo')
  assert.throws(() => run(site, 'call', 'audit_overview', '--crawl'), /Aucun site autorisé/)
  assert.throws(() => run(site, 'call', 'audit_findings', '[]'), /objet JSON/)
  assert.throws(() => run(site, '--workspace', '--include-query'), /Choisis/)
  assert.throws(() => run(site, '--workspace', '--allow-origin', origin), /Choisis/)
  assert.throws(() => run(site, 'site', origin, '--max-pages', '1001'), /entre 1 et 1000/)
  assert.throws(() => run(site, 'site', origin, '--max-pages', '1e3'), /Usage/)
  assert.throws(() => run(site, 'status', 'extra'), /aucun argument/)
})

test('Les serveurs de ce Mac s’ouvrent en une fois, les autres un par un, sans toucher au site', (t) => {
  const { site, branch, run, choices } = fixture(t)
  const local = run(site, 'server', 'localhost')
  assert.deepEqual([local.allowedOrigin, local.localServers, local.servers], [null, true, []])
  assert.match(local.message, /tous les serveurs web de ce Mac/)
  run(branch, 'site', origin, '--max-pages', '9')
  // Un autre port de ce Mac est déjà couvert. Une adresse exacte garde son plafond.
  for (const value of ['localhost:3000', 'http://127.0.0.1:8080', 'https://boutique.localhost'])
    assert.deepEqual(run(site, 'server', value).servers, [])
  run(site, 'server', 'http://10.0.0.5:8080')
  const { servers, allowedOrigin, maxPages, message } = run(
    ...[site, 'server', 'http://10.0.0.5:8080', '--max-pages', '50'],
  )
  assert.deepEqual([allowedOrigin, maxPages], [origin, 9])
  assert.deepEqual(servers, [
    { origin: 'http://10.0.0.5:8080', network: 'private', maxPages: 50, scripts: true, external: true },
  ])
  assert.match(message, /http:\/\/10\.0\.0\.5:8080, 50 URL/)
  const path = join(choices, readdirSync(choices)[0])
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    origin,
    maxPages: 9,
    scripts: true,
    external: true,
    servers: [{ network: 'local', scripts: true, external: true }, ...servers],
  })
  for (const [value, reason] of [
    ['http://localhost:3000/fr', /sans chemin/],
    ['http://nom:mdp@localhost:3000', /sans chemin/],
    ['http://169.254.169.254', /ne peut pas être explorée/],
    ['http://a$(id).localhost', /non valide/],
    ['?boutique', /sans chemin/],
  ] as const)
    assert.throws(() => run(site, 'server', value), reason, value)
  assert.throws(() => run(site, 'site', 'http://localhost:3000'), /server http:\/\/localhost:3000/)
  assert.throws(() => run(site, 'server', 'localhost', '--max-pages', '1e3'), /Usage/)
  // Le choix d’un site garde les serveurs. Le retrait efface tout.
  const changed = run(site, 'site', 'example.com')
  assert.deepEqual([changed.allowedOrigin, changed.servers.length], ['https://example.com', 1])
  const empty = run(branch, 'reset')
  assert.deepEqual([empty.allowedOrigin, empty.localServers, empty.servers], [null, false, []])
})

test('status dit ce que chaque accord couvre, scripts des pages compris', (t) => {
  const { site, run, choices } = fixture(t)
  run(site, 'server', 'localhost')
  const { message } = run(site, 'site', origin)
  assert.match(
    message,
    /example\.org, 100 URL .* et 12 fichiers par page si ses scripts sont exécutés, et lire/,
  )
  assert.match(message, /serveurs web de ce Mac, 1000 URL .* et 2000 fichiers par page/)
  // Un accord donné avant le rendu JavaScript reste valable pour le reste.
  const path = join(choices, readdirSync(choices)[0])
  writeFileSync(path, JSON.stringify({ origin, maxPages: 100, servers: [{ network: 'local' }] }))
  const before = run(site, 'status')
  assert.deepEqual([before.allowedOrigin, before.localServers], [origin, true])
  assert.match(before.message, /plus 500 images, CSS et JavaScript si leur contrôle est demandé/)
  assert.doesNotMatch(before.message, /fichiers par page/)
})

test('Origine unique, sans chemin ni secret. Aucun élargissement si le choix est illisible.', (t) => {
  const { site, home, choices } = fixture(t)
  for (const value of [
    'https://name@site.test',
    'https://example.org/.',
    'http://127.0.0.1',
    'http://[::1]',
    'https://site.test?token',
    'https://site.test/#anchor',
    'https://site.test/path',
    'http://intranet',
    'file:///tmp',
    'https://site.test\\other',
    // L’origine finit dans une commande à coller dans un terminal.
    'https://a$(id).test',
    'https://a`id`.test',
    'https://a;id;.test',
    "https://a'b.test",
  ])
    assert.throws(() => allowedOrigin(value), value)
  assert.equal(
    allowedOrigin('https://Été.example_1.test:8443/'),
    'https://xn--t-9fab.example_1.test:8443',
  )
  const project = workspace(site, home)
  for (const pages of [0, 1.5, 1001, NaN]) assert.throws(() => project.site(origin, pages))
  assert.equal(project.read(), undefined)
  project.site(origin)
  const path = join(choices, readdirSync(choices)[0])
  const served = (server: string) => `{"servers":[${server}]}`
  for (const value of [
    '{"origin":"file:///tmp","maxPages":7}',
    '{"origin":"https://a.test"}',
    '{',
    '{}',
    '{"servers":{}}',
    served('{"network":"autre"}'),
    served('{"network":"private","maxPages":7}'),
    served('{"origin":"http://10.0.0.5","network":"private"}'),
    served('{"origin":"http://10.0.0.5/","network":"private","maxPages":7}'),
    served('{"origin":"https://a$(id).test","network":"public","maxPages":7}'),
    served(Array(21).fill('{"network":"local"}').join()),
  ])
    for (const read of [
      () => writeFileSync(path, value),
      () => assert.throws(project.read, /illisible/),
    ])
      read()
  project.reset()
  assert.equal(project.read(), undefined)
})

test('La commande affichée est celle du lanceur installé', () => {
  const { SILLAGE_MCP_COMMAND: previous } = process.env
  try {
    delete process.env.SILLAGE_MCP_COMMAND
    assert.equal(commandName(), 'sillage-mcp')
    for (const [value, expected] of [
      ['/opt/bin/sillage-mcp', '/opt/bin/sillage-mcp'],
      ["/Volumes/l'été/sillage-mcp", "'/Volumes/l'\\''été/sillage-mcp'"],
      ['./sillage-mcp', 'sillage-mcp'],
    ]) {
      process.env.SILLAGE_MCP_COMMAND = value
      assert.equal(commandName(), expected)
    }
  } finally {
    if (previous === undefined) delete process.env.SILLAGE_MCP_COMMAND
    else process.env.SILLAGE_MCP_COMMAND = previous
  }
})
