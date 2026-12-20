import type { Provider } from './providers.ts'

export type ProviderErrorKind =
  | 'quota'
  | 'rate_limit'
  | 'billing'
  | 'auth'
  | 'access'
  | 'model'
  | 'effort'
  | 'network'
  | 'unavailable'
  | 'configuration'
  | 'context'
  | 'timeout'
  | 'cancelled'
  | 'too_large'
  | 'unknown'

// Only fixed copy and validated time values may cross the IPC boundary.
// In particular, never attach the original error (even as Error.cause).
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind

  constructor(provider: Provider, kind: ProviderErrorKind, retry = '') {
    const login = provider === 'claude' ? 'claude auth login' : 'codex login'
    const messages: Record<ProviderErrorKind, string> = {
      quota:
        'Quota d’utilisation atteint. ' +
        (retry || 'Attends son renouvellement ou choisis un autre assistant.'),
      rate_limit: 'Limite de requêtes atteinte. ' + (retry || 'Patiente avant de réessayer.'),
      billing: 'Crédits insuffisants ou plafond de dépenses atteint. Vérifie la facturation du compte.',
      auth:
        'Session absente ou expirée. Lance « ' +
        login +
        ' » dans le Terminal, puis actualise la connexion.',
      access: 'Accès refusé. Vérifie les autorisations du compte et les règles de ton organisation.',
      model: 'Modèle indisponible pour cette session. Actualise la liste ou choisis un autre modèle.',
      effort: 'Niveau de réflexion incompatible. Rétablis le niveau par défaut du modèle.',
      network: 'Connexion au service impossible. Vérifie le réseau ou le proxy, puis réessaie.',
      unavailable: 'Service temporairement indisponible. ' + (retry || 'Réessaie plus tard.'),
      configuration:
        'Impossible d’utiliser le logiciel installé. Vérifie sa version et sa configuration dans le Terminal.',
      context: 'La demande dépasse la capacité du modèle. Raccourcis ta question ou change de modèle.',
      timeout: 'Délai de réponse dépassé. Réessaie avec un niveau de réflexion plus faible.',
      cancelled: 'Demande annulée.',
      too_large: 'Réponse trop volumineuse. Demande une réponse plus courte.',
      unknown:
        'Le logiciel n’a pas fourni de réponse exploitable. Vérifie son état dans le Terminal ou utilise l’analyse locale.',
    }
    super(messages[kind])
    this.name = 'ProviderError'
    this.kind = kind
  }
}

function numeric(value: unknown) {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^\d{1,13}(?:\.\d+)?$/.test(value)) return Number(value)
  return NaN
}

function delay(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 31 * 86400) return ''
  const [amount, unit] =
    seconds < 60
      ? [Math.ceil(seconds), 's']
      : seconds < 3600
        ? [Math.ceil(seconds / 60), 'min']
        : [Math.ceil(seconds / 3600), 'h']
  return 'Réessaie dans ' + amount + ' ' + unit + '.'
}

function resetTime(value: unknown) {
  const num = numeric(value)
  let time = num < 1e12 ? num * 1000 : num
  if (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value)
  ) {
    time = Date.parse(value)
  }
  const remaining = time - Date.now()
  if (!(remaining > 0 && remaining <= 31 * 86400000)) return ''
  const when = new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(Math.ceil(time / 60_000) * 60_000))
  return 'Réessaie le ' + when + ' (heure locale).'
}

function textRetry(text: string) {
  const wait =
    /\b(?:try again in|retry[- ]after[:=]?|retry in)\s+(\d{1,7}(?:\.\d+)?)\s*(milliseconds?|ms|s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:ou)?rs?|h)\b/i.exec(
      text,
    )
  if (wait) {
    const unit = wait[2].toLowerCase()
    const multiplier = /^(ms|millisecond)/.test(unit)
      ? 0.001
      : unit.startsWith('h')
        ? 3600
        : unit.startsWith('m')
          ? 60
          : 1
    return delay(Number(wait[1]) * multiplier)
  }
  const header = /\bretry-after:\s*(\d{1,7})\s*$/im.exec(text)
  if (header) return delay(Number(header[1]))
  // CLI clock strings often omit the date and timezone. Do not infer either.
  const clock = /\b(?:resets?(?: at)?|try again at)\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b/i.exec(text)
  if (!clock || !(clock[2] || clock[3])) return ''
  let hour = Number(clock[1])
  if (clock[3]) {
    if (hour < 1 || hour > 12) return ''
    hour = (hour % 12) + (clock[3].toLowerCase() === 'pm' ? 12 : 0)
  } else if (hour > 23) return ''
  return 'Heure de reprise indiquée par le service · ' + hour + ' h ' + (clock[2] ?? '00') + '.'
}

// A 429 alone does not establish that the account's quota is exhausted.
// Prefer explicit limits and error codes over a generic HTTP status.
const statusCodes: Partial<Record<number, ProviderErrorKind>> = {
  401: 'auth',
  402: 'billing',
  403: 'access',
  408: 'timeout',
  413: 'context',
  429: 'rate_limit',
  500: 'unavailable',
  502: 'unavailable',
  503: 'unavailable',
  504: 'unavailable',
  529: 'unavailable',
}

const rules: [ProviderErrorKind, ...RegExp[]][] = [
  [
    'billing',
    /credits? (?:balance )?(?:is |are )?(?:required|too low|insufficient|exhausted|depleted)/,
    /out of credits|insufficient (?:funds|credits)|billing (?:error|hard limit)|payment required/,
    /spend(?:ing)? (?:cap|limit)|max budget usd/,
  ],
  [
    'quota',
    /usage ?limit|quota (?:has been )?(?:exceeded|exhausted|reached)|insufficient quota/,
    /exceeded your (?:current )?quota|(?:hit|reached|exceeded) (?:your |the )?(?:claude )?limit\b/,
    /(?:weekly|session|daily|monthly|plan|subscription|5 hour|7 day) limit|claude (?:ai )?limit reached/,
  ],
  [
    'effort',
    /\beffort\b.{0,96}(?:not (?:available|supported|allowed)|invalid|unsupported|incompatible|must be)/,
    /(?:invalid|unsupported|unknown|unexpected|unrecognized|not supported).{0,96}\beffort\b/,
  ],
  [
    'model',
    /model (?:not found|unavailable|not supported)|(?:invalid|unsupported|unknown|no access to) model/,
    /\bmodel\b.{0,128}(?:does not exist|not (?:available|supported|enabled|allowed)|denied|do not have access)/,
    /(?:access to|access) (?:the |this |that )?model\b/,
  ],
  [
    'context',
    /contextwindowexceeded|context (?:window|length)|prompt (?:is )?too long|request too large|too many input tokens/,
  ],
  [
    'auth',
    /unauthori[sz]ed|authentication (?:failed|error|required)|not (?:logged|signed) in|invalid (?:api key|auth|token)/,
    /(?:oauth|access|refresh|session|token).{0,32}(?:expired|revoked|invalid)|please (?:run \/login|log in|sign in)/,
  ],
  [
    'access',
    /forbidden|permission (?:denied|error)|access denied|account on hold/,
    /(?:provider|oauth org) not allowed|org (?:pin|config refused|verify failed)|gateway signin required/,
  ],
  ['too_large', /max output tokens/],
  ['rate_limit', /rate ?limit|too many requests|slow down|throttled/],
  ['unavailable', /overload|server (?:error|busy)|service (?:temporarily )?unavailable|at capacity/],
  ['timeout', /timed? ?out|etimedout/],
  [
    'network',
    /enotfound|econn(?:refused|reset|aborted)|eai again|enetunreach|ehostunreach|dns error|network (?:error|is unreachable)/,
    /connection (?:error|failed|refused|reset)|failed to (?:connect|fetch)|error sending request|stream disconnected/,
    /unable to connect|socket hang up|certificate verify failed/,
  ],
  [
    'configuration',
    /(?:unrecogni[sz]ed|unknown|invalid|unexpected|unsupported) (?:option|flag|argument|feature|command)/,
    /configuration error|failed to load config|startup failure|sandboxerror|cloud credential error/,
  ],
]

function category(value: string) {
  const text = value.toLowerCase().replace(/[_-]/g, ' ')
  for (const [kind, ...patterns] of rules) {
    if (patterns.some((pattern) => pattern.test(text))) return kind
  }
  const status = /(?:\b(?:https?(?:\/\d\.\d)?|api error|status(?: code)?)[: ]+|^)([45]\d\d)\b/im.exec(
    text,
  )
  return status && statusCodes[Number(status[1])]
}

export function diagnose(
  provider: Provider,
  failures: readonly unknown[],
  stderr: string,
  fallback: ProviderErrorKind = 'unknown',
): ProviderError {
  const descriptions: string[] = []
  let statusKind: ProviderErrorKind | undefined
  let retry = ''
  let usageLimit = false
  let startupFailure = false
  function visit(value: unknown, depth = 0) {
    if (depth > 4 || descriptions.length > 128) return
    if (typeof value === 'string') {
      descriptions.push(value.slice(0, 4096))
      return
    }
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 32)) visit(item, depth + 1)
      return
    }
    const row = value as Record<string, unknown>
    for (const status of [
      row.api_error_status,
      row.status,
      row.status_code,
      row.httpStatusCode,
      row.code,
    ]) {
      statusKind ||= statusCodes[numeric(status)]
    }
    if (typeof row.startup_failure_reason === 'string') startupFailure = true
    if (row.status === 'rejected') {
      statusKind ||= 'rate_limit'
      usageLimit ||=
        numeric(row.resetsAt) > 0 ||
        ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].some(
          (key) => key === row.rateLimitType,
        )
    }
    retry ||= resetTime(row.resetsAt ?? row.resets_at ?? row.reset_at)
    retry ||= delay(numeric(row.retry_after ?? row.retryAfter ?? row.retry_after_seconds))
    for (const key of [
      'errorCode',
      'error_code',
      'code',
      'codexErrorInfo',
      'httpConnectionFailed',
      'error',
      'type',
      'subtype',
      'startup_failure_reason',
      'message',
      'result',
      'errors',
      'detail',
    ]) {
      if (Object.hasOwn(row, key)) visit(row[key], depth + 1)
    }
  }
  for (const item of failures) visit(item)
  const text = descriptions.join('\n')
  let kind =
    category(text) || statusKind || category(stderr) || (startupFailure ? 'configuration' : fallback)
  if (usageLimit && kind === 'rate_limit') kind = 'quota'
  return new ProviderError(provider, kind, retry || textRetry(text) || textRetry(stderr))
}
