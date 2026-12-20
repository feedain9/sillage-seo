import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { codexModels } from '../src/codex-models.ts'

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'sillage-fake-codex-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    HOME: dir,
    PATH: dir,
    CODEX_HOME: join(dir, 'profil'),
    OPENAI_API_KEY: 'interdit',
    ANTHROPIC_API_KEY: 'interdit',
    USER: 'interdit',
  }
  await writeFile(
    join(dir, 'codex'),
    `#!${process.execPath}
const assert = require('node:assert/strict')
const fs = require('node:fs')
const root = process.env.HOME
const args = process.argv.slice(2)
assert.equal(process.env.CODEX_HOME, root+'/profil')
for (const key of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','USER']) assert.equal(process.env[key],undefined)
assert.deepEqual(args.slice(0,3),['app-server','--listen','stdio://'])
for (const flag of ['--disable hooks','--disable plugins','-c mcp_servers={}','-c model_provider="openai"']) assert.ok(args.join(' ').includes(flag))
assert.deepEqual(fs.readdirSync('.'),[])
fs.writeFileSync(root+'/cwd',process.cwd())
const {pages,code} = JSON.parse(fs.readFileSync(root+'/fixture','utf8'))
console.error('information confidentielle')
const emit = message => console.log(JSON.stringify(message))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const req = JSON.parse(line)
  fs.appendFileSync(root+'/requests',line+'\\n')
  if(req.method === 'initialize'){
    emit({id:req.id,result:{userAgent:'détail confidentiel'}})
    return
  }
  if(req.method === 'initialized') return
  assert.equal(req.method,'model/list')
  emit({method:'account/updated',params:{email:'interdit@example.test'}})
  const page = pages.shift()
  if(page === 'oversize') process.stdout.write('a'.repeat(600000))
  else if(typeof page === 'string') console.log(page)
  else emit({id:req.id, ...page})
  process.exitCode = code
})
`,
    { mode: 0o700 },
  )
  return async (pages: unknown[], code = 0) => {
    await writeFile(join(dir, 'fixture'), JSON.stringify({ pages, code }))
    await writeFile(join(dir, 'requests'), '')
    const models = await codexModels(env)
    const cwd = await readFile(join(dir, 'cwd'), 'utf8')
    await assert.rejects(stat(cwd), { code: 'ENOENT' })
    const calls = (await readFile(join(dir, 'requests'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    return { models, calls }
  }
}

const row = {
  id: 'internal',
  model: 'gpt-test',
  displayName: 'GPT Test',
  hidden: false,
  defaultReasoningEffort: 'low',
  isDefault: true,
  supportedReasoningEfforts: [
    'high',
    'low',
    'high',
    'max',
    'persistent',
    'ultra',
    'xhigh',
    'private',
  ].map((reasoningEffort) => ({ reasoningEffort, description: 'privé' })),
}

test('Codex ne demande que les métadonnées publiques des modèles visibles, avec pagination', async (t) => {
  const run = await fixture(t)
  const { models, calls } = await run([
    {
      result: {
        data: [
          row,
          { ...row, model: 'gpt-hidden', hidden: true },
          { ...row, model: '--config' },
          { ...row, model: 'email@example.test' },
          null,
        ],
        nextCursor: 'page2',
      },
    },
    {
      result: {
        data: [
          row,
          {
            id: 'o3-mini',
            displayName: 'Compte privé',
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
          },
        ],
        nextCursor: null,
      },
    },
  ])
  assert.deepEqual(
    calls.map((c) => c.method),
    ['initialize', 'initialized', 'model/list', 'model/list'],
  )
  assert.deepEqual(calls.slice(2), [
    { id: 2, method: 'model/list', params: { limit: 100, includeHidden: false } },
    { id: 3, method: 'model/list', params: { limit: 100, includeHidden: false, cursor: 'page2' } },
  ])
  assert.deepEqual(models, [
    {
      id: 'gpt-test',
      label: 'GPT Test',
      efforts: ['low', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      defaultEffort: 'low',
      isDefault: true,
    },
    { id: 'o3-mini', label: 'o3-mini', efforts: ['medium'] },
  ])
})

test('Codex ignore les catalogues partiels, incohérents, trop longs ou en erreur', async (t) => {
  const run = await fixture(t)
  const first = { result: { data: [row], nextCursor: 'duplicate' } }
  for (const entry of [
    first,
    'oversize',
    'invalid json',
    { method: 'account/read' },
    { id: 4, result: { data: [] } },
    { error: { message: 'confidentiel' } },
    { result: { data: null } },
  ]) {
    const { models, calls } = await run([first, entry])
    assert.deepEqual(models, [])
    assert.equal(calls.length, 4)
  }
  assert.deepEqual((await run([{ result: { data: [row] } }], 1)).models, [])
})

test('Codex exige un profil local valide et un exécutable disponible', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sillage-no-codex-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.deepEqual(await codexModels({}), [])
  assert.deepEqual(await codexModels({ PATH: dir, HOME: dir }), [])
  assert.deepEqual(await codexModels({ PATH: dir, HOME: dir, CODEX_HOME: 'relative' }), [])
})
