import type { Provider } from './providers.ts'

export type AgentModel = {
  id: string
  label: string
  efforts: string[]
  defaultEffort?: string
  isDefault?: boolean
}
export type Catalog = { source: 'cli' | 'aliases' | 'unavailable'; models: AgentModel[] }
export type ModelOptions = { model: string; effort: string }
export const defaults: ModelOptions = { model: '', effort: '' }

const levels: Record<string, string> = {
  none: 'Aucune',
  minimal: 'Minimale',
  low: 'Faible',
  medium: 'Moyenne',
  high: 'Élevée',
  xhigh: 'Très élevée',
  max: 'Maximale',
  ultra: 'Ultra',
  persistent: 'Persistante',
}
export function effortName(effort: string) {
  return Object.hasOwn(levels, effort) ? levels[effort] : effort
}
export function extendedEffort(effort: string) {
  return ['xhigh', 'max', 'ultra', 'persistent'].includes(effort)
}
export function isModelId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === '' || /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}(?:\[1m\])?$/.test(value))
  )
}
export function isEffort(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || Object.hasOwn(levels, value))
}

export function fallbackCatalog(provider: Provider): Catalog {
  // Documented aliases, not an assertion about the current account's entitlements.
  if (provider === 'claude')
    return {
      source: 'aliases',
      models: ['opus', 'sonnet', 'haiku', 'fable'].map((id) => ({
        id,
        label: id[0].toUpperCase() + id.slice(1),
        efforts: [],
      })),
    }
  return { source: 'unavailable', models: [] }
}

export function modelInfo(catalog: Catalog, model: string) {
  return model
    ? catalog.models.find((row) => row.id === model)
    : catalog.models.find((row) => row.isDefault)
}
export function validateOptions(catalog: Catalog, options: ModelOptions) {
  const { model, effort } = options
  if (!isModelId(model) || !isEffort(effort)) throw new Error('Réglages du modèle invalides.')
  const info = modelInfo(catalog, model)
  if (model && !info)
    throw new Error('Modèle indisponible. Actualise la liste ou choisis un autre modèle.')
  if (effort && !info?.efforts.includes(effort))
    throw new Error('Niveau de réflexion indisponible pour ce modèle.')
  return { model, effort }
}
export function requestedOptions(catalog: Catalog, { model, effort }: ModelOptions) {
  const info = modelInfo(catalog, model)
  const defaultModel = info?.label.replace(/^Par défaut(?:\s*·\s*)?/i, '')
  const modelText = model
    ? info?.label && info.label !== model
      ? info.label + ' (' + model + ')'
      : model
    : 'Par défaut du CLI' + (defaultModel ? ' · ' + defaultModel : '')
  const effortText = effort ? effortName(effort) + ' (' + effort + ')' : 'Par défaut du CLI'
  return 'Modèle demandé · ' + modelText + '\nRéflexion demandée · ' + effortText
}
