// One isolated process per request. stdin/stdout are private pipes to the Rust parent.
import { homedir } from 'node:os'
import { answerQuestion } from '../src/chat.ts'
import { parseGoogleCommand } from '../src/google.ts'
import { googleForChat } from '../src/google-chat.ts'
import {
  googleState,
  runGoogle,
  startGoogle,
  type GoogleHost,
  type GoogleSession,
} from '../src/google-session.ts'
import type { GoogleReport } from '../src/google-types.ts'
import { modelCatalog, providers } from '../src/providers.ts'
import { ollamaModels } from '../src/ollama.ts'
import { compare } from '../src/compare.ts'
import { lines } from '../src/lines.ts'
import { checks, parseRule, type Check } from '../src/contracts.ts'
import { evolution, evolve } from '../src/evolution.ts'
import { exportComparison } from '../src/exports.ts'
import { measure, type Measure } from '../src/measure.ts'
import { outcome } from '../src/outcome.ts'
import { reportHtml } from '../src/report.ts'
import { parseTriage } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import type { insights } from '../src/insights.ts'

type Request = {
  op: string
  args: any[]
  data: Crawl
  previous: Crawl
  report: ReturnType<typeof insights>
  /** Mesures affichées dans Outils → Google pour cet audit. */
  google?: GoogleReport | null
  session?: GoogleSession | null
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

// Rust ouvre les boîtes de dialogue et les fichiers. Il ne transmet aucun chemin.
const host: GoogleHost = {
  read: async (key) => ((await request('read', key)) as string | null) ?? undefined,
  confirm: async (detail) => (await request('confirm', detail)) === true,
  save: async (...file) => (await request('save', file)) === true,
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
          google: googleForChat(data, input.google ?? undefined, args[1]),
          triage: parseTriage(args[5]),
        },
        args[1],
        args[2],
        args[3] ?? '',
        args[4] ?? '',
      )
    case 'google': {
      const command = parseGoogleCommand(args[1])
      const session = input.session ?? startGoogle(data)
      const message =
        command.action === 'status' ? undefined : await runGoogle(session, command, data, host, signal)
      // Rust garde les accès pour la demande suivante. La fenêtre reçoit seulement l’état.
      return { access: session.access, state: googleState(session, message) }
    }
    case 'saveReportFile':
      return reportHtml(data, args[1], parseTriage(args[3]))
    case 'outcome':
      return outcome(
        data,
        () => previous ?? undefined,
        () => parseTriage(args[0]),
      )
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
    case 'evolution':
      return evolution(evolve(previous, data, parseTriage(args[1])))
    case 'measures': {
      const triage = parseTriage(args[1])
      const found: (Measure | null)[] = []
      // Un audit à la fois. Tous ensemble ne tiendraient pas en mémoire.
      for (const id of args[0]) {
        const crawl = (await request('audit', id)) as Crawl | null
        found.push(crawl && measure(crawl, triage))
      }
      return found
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
