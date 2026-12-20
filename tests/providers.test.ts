import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { askAgent, providers, type Provider } from '../src/providers.ts'
import { ProviderError, type ProviderErrorKind } from '../src/provider-errors.ts'

// PATH isolé. Aucun compte réel, réseau ou CLI installé n'est utilisé par la suite.
async function fixture(t: TestContext, binaries: Provider[] = ['codex', 'claude']) {
  const dir = await mkdtemp(join(tmpdir(), 'seo-fake-cli-'))
  const previous = process.env
  process.env = {
    PATH: dir,
    HOME: dir,
    USER: 'compte-fictif',
    SECRET_FOR_TEST: 'non transmissible',
    CODEX_HOME: join(dir, 'profil-codex'),
    CLAUDE_CONFIG_DIR: join(dir, 'profil-claude'),
    OPENAI_API_KEY: 'fictif',
    ANTHROPIC_API_KEY: 'fictif',
    CLAUDE_CODE_OAUTH_TOKEN: 'fictif',
  }
  t.after(async () => {
    process.env = previous
    await rm(dir, { recursive: true, force: true })
  })
  for (const id of binaries) {
    await writeFile(
      join(dir, id),
      `#!${process.execPath}
const fs = require('node:fs')
const assert = require('node:assert/strict')
const cli = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
const send = data => console.log(JSON.stringify(data))
const stdin = fs.readFileSync(0, 'utf8')
for(const key of ['SECRET_FOR_TEST','OPENAI_API_KEY','ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN']) assert.equal(process.env[key],undefined)
assert.equal(process.env.USER,cli==='claude'?'compte-fictif':undefined)
assert.equal(process.env.CODEX_HOME,cli==='codex'?process.env.HOME+'/profil-codex':undefined)
assert.equal(process.env.CLAUDE_CONFIG_DIR,cli==='claude'?process.env.HOME+'/profil-claude':undefined)
assert.deepEqual(fs.readdirSync('.'), [])
if (args[0] === '--version') {
  console.log(cli + ' 1.2.3')
} else if (args.includes('status')) {
  assert.equal(stdin, '')
  const loggedIn = !fs.existsSync(process.env.HOME + '/logout')
  if (cli === 'claude') {
    send({loggedIn, email: 'privé@example.com'})
  } else {
    console.error('donnée de compte à ignorer')
    process.exitCode = loggedIn ? 0 : 1
  }
} else {
  assert.equal(args.includes(stdin), false)
  if (cli === 'claude') {
    for (const flag of ['-p', '--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence']) {
      assert(args.includes(flag))
    }
    assert.equal(args[args.indexOf('--tools') + 1], '')
    assert.equal(args[args.indexOf('--disallowedTools') + 1], 'mcp__*')
    assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json')
    assert.ok(args.includes('--verbose'))
    assert.ok(!args.includes('--input-format'))
  } else {
    for (const flag of ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
      '--no-subagents', '--json', 'web_search="disabled"', 'approval_policy="never"']) {
      assert(args.includes(flag))
    }
    for (const feature of ['shell_tool', 'hooks', 'plugins', 'apps', 'image_generation', 'browser_use', 'view_image']) {
      assert.equal(args[args.indexOf(feature) - 1], '--disable')
    }
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only')
    assert.equal(args.at(-1), '-')
  }
  const selection = stdin === 'personnalisé' ? (cli==='claude'
    ? ['--model', 'sonnet', '--effort', 'max']
    : ['--model', 'gpt-test', '-c', 'model_reasoning_effort="xhigh"'])
    : stdin==='effort seul' ? (cli==='claude' ? ['--effort', 'low'] : ['-c', 'model_reasoning_effort="low"'])
    : stdin==='modèle seul' ? ['--model', cli==='claude'?'opus':'gpt-test']
    : []
  const end=cli==='claude'?args.length:args.length-1
  assert.deepEqual(args.slice(end-selection.length,end),selection)
  const base=args.slice(0,end-selection.length)
  assert(!base.some(v=>v==='--model'||v==='--effort'||v.startsWith('model_reasoning_effort=')))
  if(stdin==='limite') {
    if (cli==='claude') {
      send({type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:Math.round(Date.now()/1000)+3600}})
      send({type:'result',subtype:'success',is_error:true,api_error_status:429,result:'Rate limited · privé'})
    } else {
      send({type:'item.completed',item:{type:'agent_message',text:'brouillon privé'}})
      send({type:'turn.failed',error:{message:"You've hit your usage limit. Try again in 4 minutes. privé"}})
    }
    process.exitCode = 1
  } else if (stdin==='warning') {
    console.error('HTTP 429 warning privé')
    if (cli==='claude') {
      send({type:'rate_limit_event',rate_limit_info:{status:'allowed_warning',resetsAt:Math.round(Date.now()/1000)+3600}})
      send({type:'assistant',message:{content:[{type:'thinking',thinking:'privé'}]}})
      send({type:'result',subtype:'success',is_error:false,result:'réponse complète'})
    } else {
      send({type:'error',message:'retrying...'})
      send({type:'item.completed',item:{type:'agent_message',text:'réponse complète'}})
      send({type:'turn.completed'})
    }
  } else if (stdin==='stderr') {
    console.error('quota exceeded privé'+'x'.repeat(100000))
    console.error('Network error ECONNRESET privé')
    process.exitCode = 1
  } else if (stdin==='code') {
    send({type:'result',subtype:'success',is_error:true,api_error_status:401,result:'privé'})
  } else if (stdin==='faux succès') {
    send({type:'result',subtype:'success',is_error:false,result:'informations privées HTTP 429'})
    process.exitCode=1
  } else if (stdin==='erreurs') {
    send({type:'result',subtype:'error_during_execution',is_error:true,errors:['Credit balance is too low privé']})
    process.exitCode = 1
  } else if (stdin === 'grand') console.log('x'.repeat(300000))
  else if (stdin === 'attente') setTimeout(() => {}, 8000)
  else if (stdin === 'invalide') console.log('bruit confidentiel')
  else if (stdin === 'échec') {
    console.error('détail confidentiel')
    process.exitCode = 1
  } else if (cli === 'claude') {
    send({type: 'result', subtype: 'success', is_error: stdin === 'erreur', result: stdin})
  } else {
    send({type: 'thread.started', thread_id: 'privé'})
    send({type: 'item.completed', item: {type: 'reasoning', text: 'raisonnement privé'}})
    send({type: 'item.completed', item: {type: 'agent_message', text: 'brouillon'}})
    send({type: 'item.completed', item: {type: 'agent_message', text: stdin}})
    if (stdin !== 'coupure') send({type: stdin === 'erreur' ? 'turn.failed' : 'turn.completed'})
  }
}
`,
      { mode: 0o700 },
    )
  }
  return dir
}

test('renvoie des états sans données de compte et distingue absence et déconnexion', async (t) => {
  const dir = await fixture(t)
  assert.deepEqual(await providers(), [
    { id: 'codex', installed: true, connected: true, version: '1.2.3' },
    { id: 'claude', installed: true, connected: true, version: '1.2.3' },
  ])
  await writeFile(join(dir, 'logout'), '')
  await rm(join(dir, 'codex'))
  assert.deepEqual(await providers(), [
    { id: 'codex', installed: false, connected: false, version: '' },
    { id: 'claude', installed: true, connected: false, version: '1.2.3' },
  ])
  await assert.rejects(askAgent('claude', 'test'), /claude auth login/)
  await assert.rejects(askAgent('codex', 'test'), issue('configuration'))
})

test('transmet le texte par stdin et ne renvoie que le résultat final', async (t) => {
  await fixture(t)
  const prompt = 'Résultats ?\n--option "$HOME" ; $(false)'
  assert.equal(await askAgent('codex', prompt), prompt)
  assert.equal(await askAgent('claude', prompt), prompt)
})

function issue(kind: ProviderErrorKind, detail?: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.kind, kind)
    assert.doesNotMatch(error.message + JSON.stringify(error), /privé|confidentiel|brouillon|@/)
    assert.equal(error.cause, undefined)
    if (detail) assert.match(error.message, detail)
    return true
  }
}

test('rejette les échecs, le JSON invalide et les sorties partielles sans inventer un quota', async (t) => {
  await fixture(t)
  for (const id of ['codex', 'claude'] as const) {
    for (const input of ['invalide', 'échec', 'erreur']) {
      await assert.rejects(askAgent(id, input), issue('unknown'))
    }
  }
  await assert.rejects(askAgent('codex', 'coupure'), issue('unknown'))
  await assert.rejects(askAgent('claude', 'faux succès'), issue('unknown'))
})

test('interprète les diagnostics sur les sorties en échec, y compris les codes non nuls', async (t) => {
  await fixture(t)
  await assert.rejects(askAgent('codex', 'limite'), issue('quota', /4 min/))
  await assert.rejects(askAgent('claude', 'limite'), issue('quota', /heure locale/))
  await assert.rejects(askAgent('claude', 'code'), issue('auth', /claude auth login/))
  await assert.rejects(askAgent('claude', 'erreurs'), issue('billing'))
  for (const id of ['codex', 'claude'] as const) {
    await assert.rejects(askAgent(id, 'stderr'), issue('network'))
    assert.equal(await askAgent(id, 'warning'), 'réponse complète')
  }
})

test('refuse les entrées non valides et limite les sorties', async (t) => {
  await fixture(t)
  await assert.rejects(askAgent('/autre' as Provider, 'test'), /inconnu/)
  await assert.rejects(askAgent('codex', 'é'.repeat(33000)), /64 Kio/)
  await assert.rejects(askAgent('claude', 'grand'), issue('too_large'))
})

test('annule une demande avant et pendant son exécution', { timeout: 5000 }, async (t) => {
  await fixture(t)
  await assert.rejects(askAgent('codex', 'test', AbortSignal.abort()), issue('cancelled'))
  await assert.rejects(askAgent('claude', 'attente', AbortSignal.timeout(350)), issue('cancelled'))
})

test('Claude retrouve le compte du Mac sans exposer son nom au chat ou à Codex', async (t) => {
  await fixture(t)
  const status = await providers()
  assert.equal(status.find((s) => s.id === 'claude')?.connected, true)
  assert.equal(JSON.stringify(status).includes('compte-fictif'), false)
  assert.equal(await askAgent('claude', 'Essai'), 'Essai')
  assert.equal(await askAgent('codex', 'Essai'), 'Essai')
})

test('transmet uniquement les réglages demandés avec la syntaxe de chaque CLI', async (t) => {
  await fixture(t)
  for (const id of ['codex', 'claude'] as const) {
    const options =
      id === 'claude' ? { model: 'sonnet', effort: 'max' } : { model: 'gpt-test', effort: 'xhigh' }
    assert.equal(await askAgent(id, 'personnalisé', undefined, options), 'personnalisé')
    assert.equal(
      await askAgent(id, 'effort seul', undefined, { model: '', effort: 'low' }),
      'effort seul',
    )
    assert.equal(
      await askAgent(id, 'modèle seul', undefined, {
        model: id === 'claude' ? 'opus' : 'gpt-test',
        effort: '',
      }),
      'modèle seul',
    )
  }
})

test('filtre les options non valides avant toute commande de connexion', async (t) => {
  await fixture(t, [])
  await assert.rejects(
    askAgent('codex', 'test', undefined, { model: '--help', effort: '' }),
    /Réglages du modèle invalides/,
  )
  await assert.rejects(
    askAgent('claude', 'test', undefined, { model: 'opus', effort: 'low --help' }),
    /Réglages du modèle invalides/,
  )
})
