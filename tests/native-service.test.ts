import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { compare } from '../src/compare.ts'
import { demo, demoBefore } from '../src/demo.ts'
import type { GoogleAudit } from '../src/google-types.ts'
import { lines } from '../src/lines.ts'
import { ignore, untouched } from '../src/triage.ts'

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

test('le tri de la fenêtre accompagne chaque demande qui juge un audit', async () => {
  const [data, previous] = [await demo(), await demoBefore()]
  const triage = ignore(untouched, { code: 'broken_link' })
  const quality = { agency: '', client: '', sections: ['seo'], filter: '', priority: 'all', limit: 50 }
  // Comme Rust, qui répond à ce que le service demande en chemin.
  async function serve(request: object, reply: unknown = null) {
    const child = start()
    child.stdin.write(JSON.stringify(request) + '\n')
    for await (const line of lines(child.stdout)) {
      const { event, value } = JSON.parse(line)
      if (event === 'error') throw new Error(value)
      if (event === 'result') return value
      child.stdin.write(JSON.stringify({ value: reply }) + '\n')
    }
  }
  for (const [chosen, expected] of [
    [undefined, true],
    [triage, false],
  ] as const) {
    const [measure] = await serve({ op: 'measures', args: [[2], chosen] }, data)
    assert.equal('broken_link' in measure.found, expected)
    const { parts } = await serve({ op: 'evolution', args: [{ a: 1, b: 2 }, chosen], data, previous })
    const codes = parts.new.groups.map(({ code }: { code: string }) => code)
    assert.equal(codes.includes('broken_link'), expected)
    const options = { ...quality, redact: false }
    const html = await serve({ op: 'saveReportFile', args: [0, options, 'html', chosen], data })
    assert.equal(html.includes('Lien vers une erreur HTTP'), expected)
    // Une visite planifiée reçoit le tri que Rust a lu.
    const { alert } = await serve({ op: 'outcome', args: [chosen], data, previous })
    assert.equal(alert.includes('Lien interne en erreur'), expected, alert)
    const question = [0, 'Qu’est-ce qui a changé ?', 'local', '', '', chosen]
    const { text } = await serve({ op: 'ask', args: question, data }, { id: 1, data: previous })
    assert.match(text, expected ? /compte 9 problèmes apparus/ : /compte 8 problèmes apparus/)
  }
  // false signale un tri illisible.
  const strange = { op: 'measures', args: [[2], false] }
  await assert.rejects(serve(strange, data), /tri de ce site est illisible/)
})

test('le service s’arrête quand la fenêtre ferme le tube', async () => {
  const child = start()
  child.stdin.end()
  assert.deepEqual(await once(child, 'close'), [0, null])
})

test('Google passe par le tube, sans accès affiché ni envoi avant l’accord', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'sillage-service-'))
  t.after(() => rm(folder, { recursive: true }))
  const sent = () => readFile(join(folder, 'google.log'), 'utf8').catch(() => '')
  const fake = new URL('../tooling/google-fake.cjs', import.meta.url).pathname
  const page = (path: string) => ({
    url: 'https://www.atelier.example/' + path,
    status: 200,
    error: '',
    contentType: 'text/html',
    title: '',
    h1: [],
    noindex: false,
    canonical: '',
    redirect: '',
  })
  const data: GoogleAudit = { seed: page('').url, truncated: false, pages: ['', 'guide'].map(page) }
  // Comme Rust. Un processus par demande, qui répond à ce que le service demande en chemin.
  async function serve(request: object, reply: (event: string, value: any) => unknown) {
    const env = { ...process.env, TMPDIR: folder }
    const child = spawn(process.execPath, ['-r', fake, service], { env, timeout: 10_000 })
    const write = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n')
    write({ data, ...request })
    for await (const line of lines(child.stdout)) {
      const { event, value } = JSON.parse(line)
      if (event === 'error') throw new Error(value)
      if (event === 'result') return value
      write(reply(event, value))
    }
    throw new Error('Service fermé sans réponse')
  }
  const google = (command: object, session: unknown, reply: Parameters<typeof serve>[1]) =>
    serve({ op: 'google', args: [7, command], session }, reply)

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = JSON.stringify({
    type: 'service_account',
    client_email: 'essai@synthetic.iam.gserviceaccount.com',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  })
  const imported = await google({ action: 'auth' }, null, (event, isKey) => {
    assert.deepEqual([event, isKey], ['read', false])
    return { value: account }
  })
  assert.equal(imported.state.credential, 'service')
  assert.doesNotMatch(JSON.stringify(imported.state), /PRIVATE KEY|gserviceaccount/)

  const session = { access: imported.access, report: imported.state.report }
  const period = { start: '2026-11-01', end: '2026-11-28' }
  const search = { gsc: '', stats: false, inspect: [] }
  const run = (speed: number[], reply: Parameters<typeof serve>[1]) => {
    const request = { ...period, ...search, ga4: '123456789', speed, device: 'both' }
    return google({ action: 'run', request }, session, reply)
  }
  const refused = await run([], (event, detail) => {
    assert.equal(event, 'confirm')
    assert.match(detail, /GA4 · Propriété 123456789/)
    return { value: false }
  })
  assert.equal(refused.state.message, 'Envoi annulé.')
  // Pendant la question, Rust transmet l’arrêt au lieu de la réponse.
  const stopped = await run([0], () => ({ cancel: true }))
  assert.match(stopped.state.message, /^Analyse interrompue/)
  assert.deepEqual(stopped.access, imported.access)
  assert.equal(await sent(), '')

  const measured = await run([], () => ({ value: true }))
  assert.equal(measured.state.message, 'Mesures reçues.')
  assert.equal(measured.state.report.rows[1].sessions, 65)
  const asked = ['pages', 'assistants par page', 'assistants'].map(
    (name) => 'GA4 · 123456789 · ' + name,
  )
  assert.equal(await sent(), ['OAuth', ...asked, ''].join('\n'))

  const question = 'Quelles pages ont le plus de sessions GA4 ?'
  const sample = await demo()
  const pages = data.pages.map(({ url }, i) => ({ ...sample.pages[i], url }))
  const ask = { op: 'ask', args: [7, question, 'local'], google: measured.state.report }
  const audit = { data: { ...sample, seed: data.seed, pages } }
  const { evidence } = await serve({ ...ask, ...audit }, () => assert.fail('Demande inattendue'))
  assert.deepEqual(evidence.urls, [page('').url, page('guide').url])
})
