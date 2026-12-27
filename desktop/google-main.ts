import { dialog, type BrowserWindow } from 'electron'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { collectGoogle, importCredential, importKey, type GoogleAccess } from '../src/google-api.ts'
import {
  demoGoogleReport,
  describeGoogle,
  emptyGoogleReport,
  exportGoogle,
  GoogleError,
  googleLocalAnswer,
  googlePreview,
  isDemo,
  parseGoogleCommand,
  validateGoogleRequest,
} from '../src/google.ts'
import type { GoogleBridge, GoogleReport, GoogleState } from '../src/google-types.ts'
import { writePrivate } from '../src/private-file.ts'
import type { Crawl } from '../src/types.ts'

type Session = { id: number; access: GoogleAccess; report: GoogleReport; pending?: AbortController }
const sessions = new WeakMap<BrowserWindow, Session>()

export function forgetGoogle(window: BrowserWindow, id?: number) {
  const session = sessions.get(window)
  if (!session || (id !== undefined && session.id !== id)) return
  session.pending?.abort()
  session.access = {}
  sessions.delete(window)
}

export function googleReport(window: BrowserWindow, id: number) {
  const session = sessions.get(window)
  return session?.id === id ? session.report : undefined
}

export function googleSummary(window: BrowserWindow, id: number) {
  const report = googleReport(window, id)
  return report && (report.gsc || report.ga4 || report.rows.some((r) => r.mobile || r.desktop))
    ? describeGoogle(report)
    : undefined
}

export function googleAnswer(window: BrowserWindow, id: number, question: string) {
  return googleLocalAnswer(googleReport(window, id), question)
}

const tracked = new WeakSet<BrowserWindow>()
function sessionFor(window: BrowserWindow, id: number, data: Crawl) {
  const current = sessions.get(window)
  if (current?.id === id) return current
  forgetGoogle(window)
  const session: Session = {
    id,
    access: {},
    report: isDemo(data) ? demoGoogleReport(data) : emptyGoogleReport(data),
  }
  sessions.set(window, session)
  if (!tracked.has(window)) {
    tracked.add(window)
    window.once('closed', () => forgetGoogle(window))
  }
  return session
}

// Aucun chemin ou contenu d’identification ne transite par le processus de rendu.
async function readAccess(window: BrowserWindow, key: boolean) {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    title: key
      ? 'Clé API PageSpeed · fichier texte'
      : 'Compte de service JSON ou jeton OAuth temporaire',
    properties: ['openFile'],
    filters: [{ name: 'Accès Google', extensions: key ? ['txt', 'key'] : ['json', 'txt'] }],
  })
  if (canceled || !filePaths[0]) return
  const invalid = new GoogleError('Choisis un fichier local lisible de 64 Kio maximum.')
  const file = await open(
    filePaths[0],
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw invalid
  })
  const bytes = Buffer.alloc(65537)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size >= bytes.length) throw invalid
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size >= bytes.length) throw invalid
    return bytes.toString('utf8', 0, size).trim()
  } finally {
    bytes.fill(0)
    await file.close()
  }
}

async function handle(
  window: BrowserWindow,
  load: (id: number) => Promise<Crawl>,
  ...args: Parameters<GoogleBridge['google']>
): Promise<GoogleState> {
  const [id, input] = args
  if (args.length !== 2 || !Number.isSafeInteger(id) || id < 0)
    throw new GoogleError('Audit Google invalide.')
  const command = parseGoogleCommand(input)
  if (command.action === 'cancel' && sessions.get(window)?.id !== id)
    throw new GoogleError('Aucune opération Google pour cet audit.')
  const data = await load(id)
  if (window.isDestroyed()) throw new GoogleError('Fenêtre fermée.')
  const session = sessionFor(window, id, data)
  const state = (message?: string): GoogleState => ({
    credential: session.access.credential?.kind ?? 'none',
    apiKey: !!session.access.key,
    report: session.report,
    message,
  })
  if (command.action === 'status') return state()
  if (command.action === 'cancel') {
    session.pending?.abort()
    return state('Arrêt demandé.')
  }
  if (session.pending) throw new GoogleError('Une opération Google est déjà en cours.')
  const controller = new AbortController()
  session.pending = controller
  const { signal } = controller
  try {
    if (command.action === 'clear') {
      session.access = {}
      session.report = isDemo(data) ? demoGoogleReport(data) : emptyGoogleReport(data)
      return state('Accès et mesures retirés de la mémoire de Sillage.')
    }
    if (command.action === 'auth' || command.action === 'key') {
      if (isDemo(data)) throw new GoogleError('Aucun accès nécessaire pour la démonstration.')
      const key = command.action === 'key'
      const raw = await readAccess(window, key)
      signal.throwIfAborted()
      if (raw === undefined) return state('Import annulé.')
      if (key) session.access.key = importKey(raw)
      else session.access.credential = importCredential(raw)
      return state('Accès chargé en mémoire. Aucun envoi effectué.')
    }
    if (command.action === 'export') {
      const { format } = command
      const { filePath, canceled } = await dialog.showSaveDialog(window, {
        defaultPath: 'sillage-google' + (isDemo(data) ? '-demo' : '') + '.' + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      })
      signal.throwIfAborted()
      if (canceled || !filePath) return state('Export annulé.')
      await writePrivate(filePath, exportGoogle(session.report, format))
      return state('Mesures Google exportées en ' + format.toUpperCase() + '.')
    }
    if (command.action !== 'run') throw new GoogleError('Commande Google invalide.')
    const request = command.request
    validateGoogleRequest(data, request)
    if (isDemo(data)) {
      session.report = demoGoogleReport(data, request)
      return state('Exemple recalculé localement.')
    }
    if ((request.gsc || request.ga4) && !session.access.credential)
      throw new GoogleError('Importe un accès Google avant de demander ces mesures.')
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: 'Envoyer ces demandes à Google ?',
      detail:
        googlePreview(
          data,
          request,
          session.access.credential?.kind === 'service',
          !!session.access.key,
        ) +
        '\n\nCes appels peuvent consommer le quota du projet. Les mesures restent en mémoire après export. Utilise Déconnecter pour les supprimer.',
      buttons: ['Annuler', 'Envoyer à Google'],
      defaultId: 0,
      cancelId: 0,
    })
    signal.throwIfAborted()
    if (response !== 1) return state('Envoi annulé.')
    session.report = await collectGoogle(data, session.report, request, session.access, signal)
    return state(
      session.report.errors.length ? 'Certaines mesures sont indisponibles.' : 'Mesures reçues.',
    )
  } catch (error) {
    if (signal.aborted)
      return state('Analyse interrompue. Les demandes déjà envoyées peuvent compter dans le quota.')
    throw error
  } finally {
    session.pending = undefined
  }
}

export async function google(
  window: BrowserWindow,
  load: (id: number) => Promise<Crawl>,
  ...args: Parameters<GoogleBridge['google']>
): Promise<GoogleState> {
  try {
    return await handle(window, load, ...args)
  } catch (error) {
    throw new Error(
      error instanceof GoogleError
        ? error.message
        : 'Opération Google impossible. Vérifie l’audit et les fichiers sélectionnés.',
    )
  }
}
