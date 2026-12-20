import assert from 'node:assert/strict'
import test from 'node:test'
import { readPreference, resolveSession } from '../src/session.ts'
const codex = { id: 'codex', connected: true } as const
const claude = { id: 'claude', connected: true } as const
test('chooses a connected CLI and never selects a model server automatically', () => {
  assert.equal(resolveSession('auto', []), 'local')
  assert.equal(resolveSession('auto', [claude, { ...codex, connected: false }]), 'claude')
  assert.equal(resolveSession('auto', [claude, codex]), 'codex')
  assert.equal(resolveSession('auto', [codex, claude]), 'codex')
})
test('pins the requested assistant without sending to a different account on disconnect', () => {
  assert.equal(resolveSession('codex', [claude]), 'local')
  assert.equal(resolveSession('claude', [codex]), 'local')
  assert.equal(resolveSession('claude', [codex, claude]), 'claude')
  assert.equal(resolveSession('local', [claude, codex]), 'local')
  assert.equal(resolveSession('ollama', [claude]), 'ollama')
  for (const v of ['claude', 'codex', 'local', 'ollama', 'auto']) assert.equal(readPreference(v), v)
  for (const v of [null, '', 'unknown', {}, '__proto__']) assert.equal(readPreference(v), 'auto')
})
