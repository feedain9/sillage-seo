import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { compare } from '../src/compare.ts'
import { demo, demoBefore } from '../src/demo.ts'

const service = new URL('../desktop/native-service.ts', import.meta.url).pathname
const start = () => spawn(process.execPath, [service], { timeout: 10_000 })

test('un séparateur de ligne Unicode dans une page ne coupe pas la demande', async () => {
  const [data, previous] = [await demo(), await demoBefore()]
  data.pages[0].description = 'Première ligne\u2028deuxième\u2029troisième'
  const line = JSON.stringify({ op: 'differences', args: [2, 'title'], data, previous })
  assert.ok(line.includes('\u2028'))
  const child = start()
  // Un tube livre une longue ligne en plusieurs morceaux.
  child.stdin.write(line.slice(0, 500))
  await sleep(50)
  child.stdin.write(line.slice(500) + '\n')
  const value = JSON.parse(JSON.stringify(compare(previous, data, 'title')))
  assert.equal(await text(child.stdout), JSON.stringify({ event: 'result', value }) + '\n')
})

test('le service s’arrête quand la fenêtre ferme le tube', async () => {
  const child = start()
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
})
