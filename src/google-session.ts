// Une commande du panneau Google, commune aux deux applications. Chacune garde la session en mémoire
// et ouvre ses propres boîtes de dialogue.
import { collectGoogle, importCredential, importKey, type GoogleAccess } from './google-api.ts'
import {
  demoGoogleReport,
  describeGoogle,
  emptyGoogleReport,
  exportGoogle,
  GoogleError,
  googleLocalAnswer,
  googlePreview,
  isDemo,
  validateGoogleRequest,
} from './google.ts'
import type { GoogleAudit, GoogleCommand, GoogleReport, GoogleState } from './google-types.ts'

export type GoogleSession = { access: GoogleAccess; report: GoogleReport }
export type GoogleHost = {
  /** Texte du fichier choisi. Rien si la personne renonce. */
  read: (key: boolean) => Promise<string | undefined>
  confirm: (detail: string) => Promise<boolean>
  /** Faux si la personne renonce. */
  save: (text: string, name: string, format: 'json' | 'csv') => Promise<boolean>
}

const freshReport = (data: GoogleAudit) =>
  isDemo(data) ? demoGoogleReport(data) : emptyGoogleReport(data)

export const startGoogle = (data: GoogleAudit): GoogleSession => ({
  access: {},
  report: freshReport(data),
})

/** Ce que la fenêtre reçoit. Les accès n’en font jamais partie. */
export const googleState = ({ access, report }: GoogleSession, message?: string): GoogleState => ({
  credential: access.credential?.kind ?? 'none',
  apiKey: !!access.key,
  report,
  message,
})

/** Seuls les messages rédigés par Sillage sortent. Les autres citent parfois un chemin. */
export const googleFailure = (error: unknown) =>
  error instanceof GoogleError
    ? error
    : new GoogleError('Opération Google impossible. Vérifie l’audit et les fichiers sélectionnés.')

/** Rend le message à afficher. Une erreur, un refus ou un arrêt laissent la session intacte. */
export async function runGoogle(
  session: GoogleSession,
  command: GoogleCommand,
  data: GoogleAudit,
  host: GoogleHost,
  signal: AbortSignal,
) {
  try {
    return await run(session, command, data, host, signal)
  } catch (error) {
    if (signal.aborted)
      return 'Analyse interrompue. Les demandes déjà envoyées peuvent compter dans le quota.'
    throw googleFailure(error)
  }
}

async function run(
  session: GoogleSession,
  command: GoogleCommand,
  data: GoogleAudit,
  host: GoogleHost,
  signal: AbortSignal,
) {
  if (command.action === 'clear') {
    Object.assign(session, startGoogle(data))
    return 'Accès et mesures retirés de la mémoire de Sillage.'
  }
  if (command.action === 'auth' || command.action === 'key') {
    if (isDemo(data)) throw new GoogleError('Aucun accès nécessaire pour la démonstration.')
    const key = command.action === 'key'
    const text = await host.read(key)
    signal.throwIfAborted()
    if (text === undefined) return 'Import annulé.'
    if (key) session.access.key = importKey(text)
    else session.access.credential = importCredential(text)
    return 'Accès chargé en mémoire. Aucun envoi effectué.'
  }
  if (command.action === 'export') {
    const { format } = command
    const name = 'sillage-google' + (isDemo(data) ? '-demo' : '')
    const saved = await host.save(exportGoogle(session.report, format), name, format)
    return saved ? 'Mesures Google exportées en ' + format.toUpperCase() + '.' : 'Export annulé.'
  }
  if (command.action !== 'run') throw new GoogleError('Commande Google invalide.')
  const { request } = command
  validateGoogleRequest(data, request)
  if (isDemo(data)) {
    session.report = demoGoogleReport(data, request)
    return 'Exemple recalculé localement.'
  }
  const { credential, key } = session.access
  if ((request.gsc || request.ga4) && !credential)
    throw new GoogleError('Importe un accès Google avant de demander ces mesures.')
  const detail =
    shortened(googlePreview(data, request, credential?.kind === 'service', !!key)) +
    '\n\nCes appels peuvent consommer le quota du projet. Les mesures restent en mémoire après export. Utilise Déconnecter pour les supprimer.'
  const agreed = await host.confirm(detail)
  signal.throwIfAborted()
  if (!agreed) return 'Envoi annulé.'
  session.report = await collectGoogle(data, session.report, request, session.access, signal)
  return session.report.errors.length ? 'Certaines mesures sont indisponibles.' : 'Mesures reçues.'
}

// Une boîte de dialogue de macOS grandit avec son texte, jusqu’à pousser ses boutons hors de l’écran.
// Le panneau, juste derrière, montre ces adresses en entier.
const shortened = (text: string) =>
  text.replace(/\S{201,}/g, (url) => url.slice(0, 150) + '…' + url.slice(-50))

/** Ce que le chat sait des mesures de l’audit. Le résumé seul part chez un assistant externe. */
export const googleForChat = (report: GoogleReport | undefined, question: string) => ({
  answer: () => googleLocalAnswer(report, question),
  summary: () =>
    report && (report.gsc || report.ga4 || report.rows.some((row) => row.mobile || row.desktop))
      ? describeGoogle(report)
      : undefined,
})
