import { dialog, type BrowserWindow } from 'electron'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { GoogleError, parseGoogleCommand } from '../src/google.ts'
import {
  googleFailure,
  googleState,
  runGoogle,
  startGoogle,
  type GoogleHost,
  type GoogleSession,
} from '../src/google-session.ts'
import type { GoogleBridge, GoogleState } from '../src/google-types.ts'
import { writePrivate } from '../src/private-file.ts'
import type { Crawl } from '../src/types.ts'

type Session = GoogleSession & { id: number; pending?: AbortController }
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

const tracked = new WeakSet<BrowserWindow>()
function sessionFor(window: BrowserWindow, id: number, data: Crawl) {
  const current = sessions.get(window)
  if (current?.id === id) return current
  forgetGoogle(window)
  const session: Session = { id, ...startGoogle(data) }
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

const hostFor = (window: BrowserWindow): GoogleHost => ({
  read: (key) => readAccess(window, key),
  async confirm(detail) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: 'Envoyer ces demandes à Google ?',
      detail,
      buttons: ['Annuler', 'Envoyer à Google'],
      defaultId: 0,
      cancelId: 0,
    })
    return response === 1
  },
  async save(text, name, format) {
    const { filePath, canceled } = await dialog.showSaveDialog(window, {
      defaultPath: name + '.' + format,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    })
    if (canceled || !filePath) return false
    await writePrivate(filePath, text)
    return true
  },
})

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
  if (command.action === 'status') return googleState(session)
  if (command.action === 'cancel') {
    session.pending?.abort()
    return googleState(session, 'Arrêt demandé.')
  }
  if (session.pending) throw new GoogleError('Une opération Google est déjà en cours.')
  const { signal } = (session.pending = new AbortController())
  try {
    return googleState(session, await runGoogle(session, command, data, hostFor(window), signal))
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
    throw googleFailure(error)
  }
}
