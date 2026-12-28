// Le dialogue avec le programme de rendu, ici remplacé par un script. tooling/native-render-smoke.mjs essaie
// le vrai.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { RenderError, webkit } from '../src/webkit.ts'

const url = 'https://site.test/'
const budget = { requests: 12, bytes: 1024, ms: 1000 }
const signal = new AbortController().signal
const silent = async () => assert.fail('Aucun fichier n’était attendu.')

/** Programme fictif. Il note les pages reçues dans un journal. */
function fake(t: TestContext, start: string, page = '') {
  const folder = mkdtempSync(join(tmpdir(), 'sillage-webkit-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const program = join(folder, 'programme')
  const journal = join(folder, 'journal')
  const script = `#!/bin/sh\n${start}\nwhile read -r page; do printf '%s\\n' "$page" >> '${journal}'\n${page}\ndone\n`
  writeFileSync(program, script, { mode: 0o700 })
  const engine = webkit(program)
  t.after(engine.close)
  return {
    ...engine,
    program,
    received: () =>
      readFileSync(journal, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  }
}
const ready = `echo '{"ready":true}'`

test('Une page demande ses fichiers au moteur, avec ses en-têtes, puis rend son HTML', async (t) => {
  const ask = `{"ask":{"url":"${url}liste","headers":{"HX-Request":"true"}}}`
  const { render, received } = fake(
    t,
    ready,
    `echo '${ask}'; read -r answer; printf '%s\\n' "$answer" | grep -q Fragment && echo '{"html":"<p>Fini</p>"}'`,
  )
  const asked: unknown[] = []
  const html = await render(
    url,
    '<p>Avant</p>',
    signal,
    async (address, headers) => {
      asked.push([address, headers])
      return { status: 200, headers: { 'content-type': 'text/html' }, body: 'Fragment' }
    },
    budget,
  )
  assert.equal(html, '<p>Fini</p>')
  assert.deepEqual(asked, [[url + 'liste', { 'HX-Request': 'true' }]])
  assert.deepEqual(received(), [{ page: { url, html: '<p>Avant</p>', ...budget } }])
})

test('Un programme absent, refusé ou sans WebKit ne laisse pas commencer la visite', async (t) => {
  const refused = fake(t, `echo '{"ready":false}'`)
  const mute = fake(t, 'exit 1')
  const locked = fake(t, ready)
  writeFileSync(locked.program, 'Pas un programme')
  const missing = fake(t, ready)
  rmSync(missing.program)
  for (const { ready, close, home } of [refused, mute, locked, missing]) {
    await assert.rejects(ready(signal), (error: Error) => {
      assert.ok(error instanceof RenderError)
      assert.match(error.message, /ne démarre pas sur ce Mac/)
      return true
    })
    await close()
    assert.ok(!existsSync(home))
  }
})

test('Un programme qui s’arrête est remplacé à la page suivante, une page incomplète le garde', async (t) => {
  const {
    render,
    ready: check,
    children,
    received,
  } = fake(
    t,
    ready,
    `case "$page" in *Plante*) exit 1;; *Echoue*) echo '{"failed":"ressource"}';; *) echo '{"html":"Lu"}';; esac`,
  )
  await check(signal)
  const read = (html: string) => render(url, html, signal, silent, budget)
  assert.equal(await read('A'), 'Lu')
  await assert.rejects(read('Echoue'), /Rendu incomplet · ressource/)
  assert.equal(await read('B'), 'Lu')
  assert.equal(children.length, 1)
  await assert.rejects(read('Plante'), /arrêté/)
  assert.equal(await read('C'), 'Lu')
  assert.equal(children.length, 2)
  assert.equal(received().length, 5)
})

test('Une page bloquée ne fait pas échouer la suivante, demandée aussitôt', async (t) => {
  const { render, ready: check } = fake(
    t,
    ready,
    `case "$page" in *Bloque*) exec sleep 60;; *) echo '{"html":"Lu"}';; esac`,
  )
  await check(signal)
  for (let i = 0; i < 3; i++) {
    const late = new AbortController()
    const blocked = render(url, 'Bloque', late.signal, silent, budget)
    setTimeout(() => late.abort(), 50)
    await once(late.signal, 'abort')
    const [first, next] = await Promise.allSettled([
      blocked,
      render(url, 'Suivante', signal, silent, budget),
    ])
    assert.equal(first.status, 'rejected')
    assert.deepEqual(next, { status: 'fulfilled', value: 'Lu' })
  }
})

test('Suspendre arrête le programme sans attendre la page', async (t) => {
  const { render, ready: check, children, close, home } = fake(t, ready, 'exec sleep 60')
  await check(signal)
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 50)
  await assert.rejects(render(url, 'Lente', stop.signal, silent, budget))
  // Un arrêt demandé avant le départ n’est pas une panne de WebKit.
  await assert.rejects(check(stop.signal), { name: 'AbortError' })
  await close()
  assert.deepEqual(
    children.map(({ signalCode }) => signalCode),
    ['SIGKILL'],
  )
  assert.ok(!existsSync(home))
})
