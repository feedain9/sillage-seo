import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, RotateCw, Undo2 } from 'lucide-react'
import { agentNames, type Mode } from '../src/session.ts'
import type { Provider } from '../src/providers.ts'
import {
  defaults,
  effortName,
  extendedEffort,
  isEffort,
  isModelId,
  modelInfo,
  type Catalog,
  type ModelOptions,
} from '../src/model-options.ts'

const key = (id: Provider) => 'sillage.generation.' + id
function read(id: Provider): ModelOptions {
  try {
    const raw = JSON.parse(localStorage.getItem(key(id)) ?? 'null')
    if (raw && isModelId(raw.model) && isEffort(raw.effort))
      return { model: raw.model, effort: raw.effort }
  } catch {
    /* Local storage may be unavailable in an isolated profile. */
  }
  return defaults
}
export function useModelPicker(mode: Mode) {
  const provider = mode === 'claude' || mode === 'codex' ? mode : undefined
  const [saved, setSaved] = useState(() => ({ codex: read('codex'), claude: read('claude') }))
  const [result, setResult] = useState<{ provider: Provider; catalog: Catalog }>()
  const turn = useRef(0)
  const load = useCallback(
    async (refresh: boolean) => {
      if (!provider) return
      const ticket = ++turn.current
      setResult(undefined)
      const catalog = await window.sillage
        .modelCatalog(provider, refresh)
        .catch((): Catalog => ({ source: 'unavailable', models: [] }))
      if (ticket === turn.current) setResult({ provider, catalog })
    },
    [provider],
  )
  useEffect(() => {
    void load(false)
    return () => {
      ++turn.current
    }
  }, [load])
  const catalog = result?.provider === provider ? result?.catalog : undefined
  const options = provider ? saved[provider] : defaults
  const { model, effort } = options
  const info = catalog && modelInfo(catalog, model)
  const staleModel = !!model && !info
  const staleEffort = !!effort && !info?.efforts.includes(effort)
  const problem = !provider
    ? ''
    : !catalog
      ? 'Chargement des réglages du modèle…'
      : staleModel
        ? 'Modèle indisponible. Choisis un modèle ou rétablis les réglages du CLI.'
        : staleEffort
          ? 'Choisis un niveau de réflexion disponible pour ce modèle.'
          : ''
  function save(value: ModelOptions) {
    if (!provider) return
    setSaved((prev) => ({ ...prev, [provider]: value }))
    try {
      localStorage.setItem(key(provider), JSON.stringify(value))
    } catch {
      /* Keep the choice in memory. */
    }
  }
  const caption =
    (info?.label ?? 'Modèle par défaut') +
    ' · ' +
    (effort ? 'Réflexion ' + effortName(effort).toLowerCase() : 'Réflexion par défaut')
  return { provider, catalog, options, info, load, save, staleModel, staleEffort, problem, caption }
}
export function ModelPicker({
  state,
  busy,
}: {
  state: ReturnType<typeof useModelPicker>
  busy: boolean
}) {
  const { provider, catalog, options, info, load, save, staleModel, staleEffort, problem } = state
  if (!provider) return null
  const { model, effort } = options
  const name = agentNames[provider]
  const automatic = catalog && modelInfo(catalog, '')
  const defaultLabel = automatic?.label.replace(/^Par défaut(?:\s*·\s*)?/i, '')
  const defaultEffort = info?.defaultEffort
  const showModel = !model && defaultLabel
  const showEffort = !effort && defaultEffort
  const hasChoices = !!info?.efforts.length
  return (
    <div className="modelPicker">
      <div className="pickerLine">
        <label>
          <span>Modèle{showModel && <small>Auto</small>}</span>
          <span>
            <select
              aria-label={'Modèle ' + name}
              title={model ? (info?.label ?? model) : 'Par défaut du CLI'}
              value={model}
              disabled={busy || !catalog}
              onChange={(event) => save({ model: event.target.value, effort: '' })}
            >
              <option value="">
                {catalog
                  ? defaultLabel
                    ? 'Auto · ' + defaultLabel
                    : 'Par défaut du CLI'
                  : 'Chargement…'}
              </option>
              {catalog && staleModel && (
                <option disabled value={model}>
                  Indisponible · {model}
                </option>
              )}
              {catalog?.models
                .filter((m) => m.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
            </select>
            {showModel && <b aria-hidden="true">{defaultLabel}</b>}
            <ChevronDown size={12} />
          </span>
        </label>
        <label>
          <span>Réflexion{showEffort && <small>Auto</small>}</span>
          <span>
            <select
              aria-label={'Réflexion ' + name}
              title="Effort de raisonnement demandé au modèle"
              value={effort}
              disabled={busy || !catalog || (!hasChoices && !staleEffort)}
              onChange={(event) => save({ model, effort: event.target.value })}
            >
              <option value="">
                {!hasChoices && info
                  ? 'Non réglable'
                  : defaultEffort
                    ? 'Auto · ' + effortName(defaultEffort)
                    : 'Par défaut'}
              </option>
              {catalog && staleEffort && (
                <option disabled value={effort}>
                  Indisponible
                </option>
              )}
              {info?.efforts.map((level) => (
                <option key={level} value={level}>
                  {effortName(level)}
                </option>
              ))}
            </select>
            {showEffort && <b aria-hidden="true">{effortName(defaultEffort)}</b>}
            <ChevronDown size={12} />
          </span>
        </label>
        <div className="pickerButtons">
          <button
            type="button"
            disabled={busy || !catalog}
            title="Actualiser les modèles"
            aria-label="Actualiser les modèles"
            onClick={() => void load(true)}
          >
            <RotateCw size={13} className={catalog ? '' : 'spin'} />
          </button>
          <button
            type="button"
            disabled={busy || !(model || effort)}
            title="Rétablir les réglages du CLI"
            aria-label="Rétablir les réglages du CLI"
            onClick={() => save(defaults)}
          >
            <Undo2 size={14} />
          </button>
        </div>
      </div>
      {catalog && (
        <div role="status">
          {catalog.source !== 'cli' && (
            <p>
              Catalogue indisponible ·{' '}
              {catalog.source === 'aliases'
                ? 'alias Claude à vérifier selon le compte.'
                : 'réglages du CLI disponibles.'}
            </p>
          )}
          {problem ? (
            <p>{problem}</p>
          ) : extendedEffort(effort) ? (
            <p>Ce niveau peut augmenter le délai et la consommation de quota.</p>
          ) : null}
        </div>
      )}
    </div>
  )
}
