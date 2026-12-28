// One isolated process per request. stdin/stdout are private pipes to the Rust parent.
import { homedir } from 'node:os'
import { answerQuestion } from '../src/chat.ts'
import { modelCatalog, providers } from '../src/providers.ts'
import { ollamaModels } from '../src/ollama.ts'
import { compare } from '../src/compare.ts'
import { lines } from '../src/lines.ts'
import { checks, parseRule, type Check } from '../src/contracts.ts'
import { exportComparison } from '../src/exports.ts'
import { reportHtml } from '../src/report.ts'
import type { Crawl } from '../src/types.ts'
import type { insights } from '../src/insights.ts'

type Request = {
  op: string
  args: any[]
  data: Crawl
  previous: Crawl
  report: ReturnType<typeof insights>
}

const controller = new AbortController()
const { signal } = controller
let waiting: ((value: unknown) => void) | undefined
let started = false
const send = (event: string, value: unknown) =>
  process.stdout.write(JSON.stringify({ event, value }) + '\n')

function request(event: string, value?: unknown) {
  signal.throwIfAborted()
  return new Promise<unknown>((resolve, reject) => {
    if (waiting) return reject(new Error('Demande native en cours.'))
    const cancel = () => {
      waiting = undefined
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    waiting = (response) => {
      waiting = undefined
      signal.removeEventListener('abort', cancel)
      resolve(response)
    }
    send(event, value)
  })
}

async function run(input: Request) {
  const { op, args, data, report, previous } = input
  switch (op) {
    case 'providers':
      return providers()
    case 'modelCatalog':
      return modelCatalog(args[0], true)
    case 'ollamaModels':
      return ollamaModels().catch(() => [])
    case 'ask':
      return answerQuestion(
        {
          data,
          signal,
          report,
          previous: async () =>
            ((await request('previous')) as { id: number; data: Crawl } | null) ?? undefined,
        },
        args[1],
        args[2],
        args[3] ?? '',
        args[4] ?? '',
      )
    case 'saveReportFile':
      return reportHtml(data, args[1])
    case 'saveRule':
      return JSON.stringify(parseRule(args[0]), null, 2) + '\n'
    case 'loadRule':
      return parseRule(JSON.parse(String(args[0]).replace(/^\uFEFF/, '')))
    case 'saveReport': {
      const rule = parseRule(args[1])
      if ((args[2] !== 'csv' && args[2] !== 'json') || typeof args[3] !== 'boolean')
        throw new Error('Format invalide.')
      return exportComparison(compare(previous, data, rule.check), rule, args[2], args[3])
    }
    case 'differences': {
      const check: Check = args[1]
      if (typeof check !== 'string' || !Object.hasOwn(checks, check))
        throw new Error('Contrôle inconnu.')
      return compare(previous, data, check)
    }
    default:
      throw new Error('Opération inconnue.')
  }
}

function receive(line: string) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    controller.abort()
    return
  }
  if (!started) {
    started = true
    void run(message)
      .then(
        (value) => send('result', value),
        (e) => {
          const error = signal.aborted
            ? 'Demande arrêtée.'
            : e instanceof Error && !('code' in e) && !e.message.includes(homedir())
              ? e.message
              : 'Le service local a interrompu la demande.'
          send('error', error)
        },
      )
      .finally(() => process.stdin.destroy())
  } else if (message.cancel) controller.abort()
  else if (waiting) waiting(message.value)
}

async function listen() {
  for await (const line of lines(process.stdin)) receive(line)
}
// La fenêtre a fermé le tube, ou la réponse est partie.
void listen()
  .catch(() => {})
  .finally(() => controller.abort())
