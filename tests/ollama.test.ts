import test from 'node:test'
import assert from 'node:assert/strict'
import { askOllama, ollamaModels } from '../src/ollama.ts'
const details = { format: 'gguf', family: 'qwen2' }
const tags = {
  models: [
    { name: 'qwen:0.5b', details },
    { name: 'qwen:0.5b', details },
    { name: 'm:cloud', details },
    { name: 'x', remote_model: 'cloud', details },
    { name: 'y', remote_host: 'host', details },
    { name: 'z' },
    { name: 'http://example.test', details },
    null,
  ],
}
test('only locally installed Ollama models can receive an approved prompt', async () => {
  assert.deepEqual(await ollamaModels(async () => tags), ['qwen:0.5b'])
  const controller = new AbortController()
  let sent = 0
  for (const name of ['m:cloud', 'x', 'y', 'other']) {
    await assert.rejects(
      askOllama(name, 'Bonjour', controller.signal, async (path) => {
        if (path === '/api/chat') sent++
        return tags
      }),
      /modèle local/,
    )
  }
  assert.equal(sent, 0)
  const text = await askOllama(
    'qwen:0.5b',
    'Bonjour',
    controller.signal,
    async (path, signal, body) => {
      if (path === '/api/tags') return tags
      assert.equal(signal.aborted, false)
      assert.deepEqual(body && 'messages' in body && body.messages, [
        { role: 'user', content: 'Bonjour' },
      ])
      assert.ok(body && !('tools' in body))
      return { message: { content: '  Deux pages. ' }, done: true }
    },
  )
  assert.equal(text, 'Deux pages.')
})
test('invalid or partial responses never appear as an explanation', async () => {
  await assert.rejects(
    ollamaModels(async () => ({})),
    /illisible/,
  )
  await assert.rejects(
    askOllama('qwen:0.5b', 'A', new AbortController().signal, async (path) =>
      path === '/api/tags' ? tags : { done: false },
    ),
    /complète/,
  )
})
