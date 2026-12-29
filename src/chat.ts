import { askOllama } from './ollama.ts'
import { queryAnswer } from './query.ts'
import { geoAnswer, geoStats } from './geo.ts'
import { compare } from './compare.ts'
import { answer, promptFor } from './audit.ts'
import {
  comparisonAnswer,
  comparisonIntent,
  comparisonPrompt,
  type ChatReply,
} from './comparison-chat.ts'
import {
  countChanges,
  evolutionAnswer,
  evolutionIntent,
  evolutionPrompt,
  firstHealth,
} from './evolution-chat.ts'
import type { GoogleReport } from './google-types.ts'
import { insightAnswer, insightPrompt } from './insight-chat.ts'
import { validateOptions } from './model-options.ts'
import { ProviderError } from './provider-errors.ts'
import { askAgent, modelCatalog } from './providers.ts'
import type { Mode } from './session.ts'
import type { Triage } from './triage.ts'
import type { Crawl } from './types.ts'
import type { insights } from './insights.ts'

type Context = {
  data: Crawl
  previous: () => Promise<{ id: number; data: Crawl } | undefined>
  report?: ReturnType<typeof insights>
  /** Tri de la personne pour ce site. */
  triage?: Triage
  google?: {
    /** Mesures chargées pour cet audit. */
    report?: GoogleReport
    answer: () => (ChatReply['evidence'] & { text: string }) | undefined
    summary: () => unknown
  }
  signal: AbortSignal
}

export async function answerQuestion(
  { data, previous, google, signal, report, triage }: Context,
  question: string,
  mode: Mode,
  model = '',
  effort = '',
) {
  if (typeof question !== 'string' || !question.trim() || question.length > 1500)
    throw new Error('Question invalide.')
  let result: ChatReply =
    insightAnswer(data, question, report, { google: google?.report, triage }) ?? answer(data, question)
  const part = result.map ? undefined : evolutionIntent(question, result.filter)
  const focus = part ? undefined : comparisonIntent(question, result.filter)
  let changes: string | undefined
  if (part || focus) {
    const prior = await previous()
    if (!prior)
      return {
        ...result,
        ...(part ? { filter: 'all' as const, track: {} } : { focus }),
        text:
          (part === 'all' && firstHealth(data, triage)) ||
          'Il manque un crawl antérieur pour cette adresse et ce mode de rendu. Relance le crawl depuis la même URL, ou ouvre un audit plus récent s’il y en a un.',
      }
    if (part) {
      const counted = countChanges(prior.data, data, triage)
      result = evolutionAnswer(counted, part, prior.id)
      changes = evolutionPrompt(counted, question)
    } else if (focus) {
      const comparison = compare(prior.data, data, focus.check)
      result = comparisonAnswer(comparison, { ...focus, baseline: prior.id }, result)
      changes = comparisonPrompt(comparison, question)
    }
  }
  const googleResult = google?.answer()
  const geo = geoAnswer(data, question)
  if (!changes) {
    const selection =
      googleResult ?? (geo ? { ...geo, label: 'Audit GEO' } : queryAnswer(data, question))
    if (selection)
      result = {
        text: selection.text,
        filter: 'all',
        count: selection.urls.length,
        evidence: { label: selection.label, urls: selection.urls },
      }
  }
  if (mode === 'local') return result
  if (mode !== 'claude' && mode !== 'codex' && mode !== 'ollama') throw new Error('Assistant inconnu.')
  if (mode === 'ollama' && (!model || typeof model !== 'string'))
    throw new Error('Choisis un modèle Ollama installé.')
  const catalog = mode === 'ollama' ? undefined : await modelCatalog(mode)
  const options = catalog ? validateOptions(catalog, { model, effort }) : undefined
  signal.throwIfAborted()
  const prompt = result.map
    ? insightPrompt(result.text, question)
    : (changes ??
      promptFor(data, question) +
        (result.evidence
          ? '\n' +
            JSON.stringify({
              resultats: result.count,
              geo: geo ? geoStats(data) : undefined,
              google: googleResult ? google?.summary() : undefined,
            })
          : ''))
  try {
    const explanation =
      mode === 'ollama'
        ? await askOllama(model!, prompt, signal)
        : await askAgent(mode, prompt, signal, options)
    return { ...result, explanation }
  } catch (error) {
    if (signal.aborted) return { failure: { kind: 'cancelled', message: 'Demande arrêtée.' } }
    if (error instanceof ProviderError) return { failure: { kind: error.kind, message: error.message } }
    if (mode === 'ollama')
      return {
        failure: {
          kind: 'unavailable',
          message: 'Ollama ne répond pas. Vérifie le serveur local et le modèle installé.',
        },
      }
    const failure = new ProviderError(mode, 'unknown')
    return { failure: { kind: failure.kind, message: failure.message } }
  }
}
