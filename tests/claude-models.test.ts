import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { claudeModels } from '../src/claude-models.ts'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'sillage-fake-models-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    PATH: dir,
    HOME: dir,
    USER: 'test',
    CLAUDE_CONFIG_DIR: join(dir, 'profil'),
    ANTHROPIC_API_KEY: 'interdit',
    CLAUDE_CODE_OAUTH_TOKEN: 'interdit',
    CODEX_HOME: 'interdit',
  }
  await writeFile(
    join(dir, 'claude'),
    `#!${process.execPath}
const assert=require('node:assert/strict')
const fs=require('node:fs')
const args=process.argv.slice(2)
const root=process.env.HOME
assert.equal(process.env.CLAUDE_CONFIG_DIR,root+'/profil')
assert.equal(process.env.USER,'test')
assert.equal(process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1')
for (const k of ['ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN','CODEX_HOME']) assert.equal(process.env[k],undefined)
assert.deepEqual(fs.readdirSync('.'),[])
assert.deepEqual(args,['-p','--safe-mode','--restricted','--tools','','--strict-mcp-config','--disallowedTools','mcp__*','--no-session-persistence','--verbose','--input-format','stream-json','--output-format','stream-json'])
const req=JSON.parse(fs.readFileSync(0,'utf8'))
assert.deepEqual(req,{type:'control_request',request_id:'sillage-init',request:{subtype:'initialize',hooks:null,skills:[]}})
fs.writeFileSync(root+'/cwd',process.cwd())
const data=JSON.parse(fs.readFileSync(root+'/data.json','utf8'))
console.error('information confidentielle')
if(data.oversize){
 process.stdout.write('a'.repeat(600000))
 setTimeout(()=>{},25000)
}else{
 console.log(data.stdout)
 process.exitCode=data.code
}
`,
    { mode: 0o700 },
  )
  return async (stdout: string, code = 0, oversize = false) => {
    await writeFile(join(dir, 'data.json'), JSON.stringify({ stdout, code, oversize }))
    const models = await claudeModels(env)
    const cwd = await readFile(join(dir, 'cwd'), 'utf8')
    await assert.rejects(stat(cwd), { code: 'ENOENT' })
    return models
  }
}

function response(models: unknown, request_id = 'sillage-init', subtype = 'success') {
  return JSON.stringify({
    type: 'control_response',
    response: {
      request_id,
      subtype,
      response: {
        models,
        account: { email: 'interdit@example.test' },
        commands: [{ name: 'détails confidentiels' }],
      },
    },
  })
}

test('la seule requête initialize extrait les modèles et les efforts sans exposer de données du compte', async (t) => {
  const ask = await fixture(t)
  const supportedEffortLevels = ['low', 'medium', 'high', 'xhigh', 'max']
  const entries = [
    {
      value: 'default',
      displayName: 'Default (recommended)',
      resolvedModel: 'claude-opus-5-5',
      supportedEffortLevels,
    },
    {
      value: 'sonnet',
      displayName: 'interdit@example.test',
      resolvedModel: 'claude-sonnet-5-5',
      supportsEffort: true,
      supportedEffortLevels,
      description: 'privé',
    },
    {
      value: 'claude-opus-4-6',
      supportedEffortLevels: ['max', 'low', 'high', 'medium', 'high', null, 'unknown'],
    },
    {
      value: 'haiku',
      resolvedModel: 'claude-haiku-4-5-20251001',
      supportsEffort: false,
      supportedEffortLevels,
    },
    { value: 'fable', resolvedModel: 'claude-fable-5-2', supportedEffortLevels: [] },
    { value: 'sonnet[1m]', supportedEffortLevels: ['high'] },
    { value: 'sonnet' },
    null,
    { value: '--dangerous-flag' },
    { value: 'claude-SECRET' },
    { value: 'sonnet ' },
    { value: 'sonnet\n' },
    { value: 'claude-sonnet-5-5/secret' },
    { value: 12 },
  ]
  const models = await ask(
    [
      response([{ value: 'fable' }], 'wrong'),
      response(entries),
      JSON.stringify({ type: 'system', account: 'secret' }),
    ].join('\n'),
  )
  assert.deepEqual(models, [
    { id: '', label: 'Par défaut · Opus 5.5', isDefault: true, efforts: supportedEffortLevels },
    { id: 'sonnet', label: 'Sonnet 5.5', efforts: supportedEffortLevels },
    { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'haiku', label: 'Haiku 4.5', efforts: [] },
    { id: 'fable', label: 'Fable 5.2', efforts: [] },
    { id: 'sonnet[1m]', label: 'Sonnet · 1M', efforts: ['high'] },
  ])
})
test('un catalogue invalide, non sollicité ou incomplet reste indisponible', async (t) => {
  const ask = await fixture(t)
  const entries = [{ value: 'opus', supportedEffortLevels: ['high'] }]
  for (const invalid of [
    'texte privé',
    response(entries, 'autre'),
    response(entries, 'sillage-init', 'error'),
    response({}),
    response(Array(129).fill(entries[0])),
  ]) {
    assert.deepEqual(await ask(invalid), [])
  }
  assert.deepEqual(await ask(response(entries), 1), [])
  assert.deepEqual(await claudeModels({}), [])
  assert.deepEqual(await claudeModels({ PATH: '/a/chemin/inexistant', HOME: tmpdir() }), [])
})
test(
  'un CLI qui dépasse le plafond de sortie est arrêté et son dossier temporaire supprimé',
  { timeout: 8000 },
  async (t) => {
    const ask = await fixture(t)
    assert.deepEqual(await ask('', 0, true), [])
  },
)
