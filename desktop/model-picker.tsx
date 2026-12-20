import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  RotateCw,
  Search,
  Star,
  Undo2,
  X,
  LoaderCircle,
} from 'lucide-react'
import { ProviderIcon } from './provider-icon.tsx'
import { SessionModes, SessionHelp, type useSessions } from './sessions.tsx'
import { agentNames, type Mode } from '../src/session.ts'
import type { Provider } from '../src/providers.ts'
import {
  defaults,
  effortName,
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
type Sessions = ReturnType<typeof useSessions>
type Tab = Provider | 'favorites' | 'ollama'
type Entry = { provider: Provider; model: string; label: string }
const providers: Provider[] = ['claude', 'codex']
const favoriteKey = 'sillage.favorites'
const fallback: Catalog = { source: 'unavailable', models: [] }
function readFavorites(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(favoriteKey) ?? '[]')
    if (Array.isArray(raw))
      return raw
        .filter(
          (v): v is string =>
            typeof v === 'string' &&
            /^(claude|codex):/.test(v) &&
            isModelId(v.slice(v.indexOf(':') + 1)),
        )
        .slice(0, 128)
  } catch {
    /* Optional local preferences. */
  }
  return []
}
const shortName = (label: string) =>
  label
    .replace(/^Par défaut\s*·\s*/i, '')
    .replace(/^GPT-/i, '')
    .replace(/^(\d+(?:\.\d+)?)-/, '$1 ')
const searchKey = (text: string) => text.toLowerCase().replace(/[-.\s]+/g, '')
const favoriteId = (row: Entry) => row.provider + ':' + row.model

export function useModelPicker(mode: Mode) {
  const provider = mode === 'claude' || mode === 'codex' ? mode : undefined
  const [saved, setSaved] = useState(() => ({ codex: read('codex'), claude: read('claude') }))
  const [catalogs, setCatalogs] = useState<Partial<Record<Provider, Catalog>>>({})
  const turns = useRef({ codex: 0, claude: 0 })
  const load = useCallback(async (id: Provider, refresh = false) => {
    const ticket = ++turns.current[id]
    if (refresh) setCatalogs((prev) => ({ ...prev, [id]: undefined }))
    const catalog = await window.sillage.modelCatalog(id, refresh).catch(() => fallback)
    if (ticket === turns.current[id]) setCatalogs((prev) => ({ ...prev, [id]: catalog }))
  }, [])
  useEffect(() => {
    if (provider) void load(provider)
  }, [provider, load])
  const catalog = provider ? catalogs[provider] : undefined
  const options = provider ? saved[provider] : defaults
  const { model, effort } = options
  const info = catalog && modelInfo(catalog, model)
  const problem = !provider
    ? ''
    : !catalog
      ? 'Chargement des modèles…'
      : model && !info
        ? 'Modèle indisponible. Choisis un autre modèle ou rétablis les réglages par défaut.'
        : effort && !info?.efforts.includes(effort)
          ? 'Ce niveau de réflexion est indisponible. Choisis un autre niveau.'
          : ''
  function save(id: Provider, value: ModelOptions) {
    setSaved((prev) => ({ ...prev, [id]: value }))
    try {
      localStorage.setItem(key(id), JSON.stringify(value))
    } catch {
      /* Memory only. */
    }
  }
  const caption =
    (info?.label ?? 'Modèle par défaut') +
    ' · ' +
    (effort ? 'Réflexion ' + effortName(effort).toLowerCase() : 'Réflexion par défaut')
  return { provider, catalogs, catalog, options, info, load, save, saved, problem, caption }
}
type Picker = ReturnType<typeof useModelPicker>

export function ModelTrigger({
  session,
  picker,
  open,
  disabled,
  toggle,
}: {
  session: Sessions
  picker: Picker
  open: boolean
  disabled: boolean
  toggle: () => void
}) {
  const { mode } = session
  const name = agentNames[mode]
  const label =
    mode === 'ollama'
      ? session.model
      : picker.info
        ? shortName(picker.info.label)
        : picker.options.model
  const effort = picker.options.effort || picker.info?.defaultEffort
  const title = name + (picker.provider ? ' · ' + picker.caption : label ? ' · ' + label : '')
  return (
    <button
      type="button"
      className="modelTrigger"
      id="model-trigger"
      data-provider={mode}
      data-model={mode === 'ollama' ? session.model : picker.options.model}
      data-effort={picker.options.effort}
      aria-label={title}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-controls={open ? 'model-menu' : undefined}
      title={title}
      disabled={disabled}
      onClick={toggle}
    >
      <ProviderIcon id={mode} />
      <span>{label || name}</span>
      {picker.provider && <small>· {effort ? effortName(effort) : 'Auto'}</small>}
      <ChevronDown size={13} />
    </button>
  )
}

function EffortSlider({ picker }: { picker: Picker }) {
  const { provider, info, options, save } = picker
  if (!provider || !info?.efforts.length) return null
  const levels = info.defaultEffort ? info.efforts : ['', ...info.efforts]
  const current = options.effort || info.defaultEffort || ''
  const index = Math.max(0, levels.indexOf(current))
  const value = current ? effortName(current) : 'Par défaut'
  const automatic = !options.effort && !!info.defaultEffort
  const label = value + (automatic ? ' · Auto' : '')
  return (
    <div className="effortPicker" title="Effort de réflexion demandé au modèle">
      <div className="effortValue">
        <span>{label}</span>
        {options.effort && (
          <button
            type="button"
            aria-label="Réflexion par défaut"
            title="Réflexion par défaut"
            onClick={() => save(provider, { ...options, effort: '' })}
          >
            <Undo2 size={13} />
          </button>
        )}
      </div>
      <div
        className="effortTrack"
        style={{ '--fraction': index / Math.max(1, levels.length - 1) } as React.CSSProperties}
      >
        <div className="effortDots" aria-hidden="true">
          {levels.map((level, i) => (
            <i key={level} data-on={i <= index} />
          ))}
        </div>
        <input
          type="range"
          min={0}
          max={levels.length - 1}
          step={1}
          value={index}
          aria-label="Réflexion"
          aria-valuetext={label}
          onChange={(event) =>
            save(provider, { ...options, effort: levels[Number(event.target.value)] })
          }
        />
      </div>
    </div>
  )
}

export function ModelMenu({
  session,
  picker,
  close,
}: {
  session: Sessions
  picker: Picker
  close: () => void
}) {
  const { mode, choice, sessions, checking } = session
  const { provider, load, catalogs, save } = picker
  const [tab, setTab] = useState<Tab>(
    provider ?? session.missing ?? (mode === 'ollama' ? 'ollama' : 'claude'),
  )
  const [modes, setModes] = useState(mode === 'local')
  const [query, setQuery] = useState('')
  const [favorites, setFavorites] = useState(readFavorites)
  const [cursor, setCursor] = useState(-1)
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const connected = (id: Provider) => sessions.some((s) => s.id === id && s.connected)
  const tabs = tab === 'favorites' ? providers : tab === 'ollama' ? [] : [tab]
  const ready = tabs.filter(connected)
  const loading = ready.some((id) => !catalogs[id])
  const missing = tab === 'claude' || tab === 'codex' ? (!connected(tab) ? tab : undefined) : undefined
  const catalog = tab === 'claude' || tab === 'codex' ? catalogs[tab] : undefined
  const rows: Entry[] = ready
    .flatMap((id) =>
      (catalogs[id]?.models ?? [])
        .filter((model) => model.id)
        .map((model) => ({ provider: id, model: model.id, label: shortName(model.label) })),
    )
    .filter(
      (row) =>
        (tab !== 'favorites' || favorites.includes(favoriteId(row))) &&
        searchKey(row.label + ' ' + row.model + ' ' + agentNames[row.provider]).includes(
          searchKey(query),
        ),
    )
  const toFetch = modes ? '' : ready.join(',')
  useEffect(() => {
    for (const id of providers) if (toFetch.split(',').includes(id)) void load(id)
  }, [toFetch, load])
  useEffect(() => {
    if (!modes) search.current?.focus()
    else
      root.current?.querySelector<HTMLButtonElement>('.sessionModes button[aria-pressed=true]')?.focus()
  }, [tab, modes])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Element
      if (!root.current?.contains(target) && !target.closest('#model-trigger')) close()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [close])
  useEffect(() => {
    if (cursor >= 0)
      list.current?.querySelectorAll('.modelChoice')[cursor]?.scrollIntoView({ block: 'nearest' })
    else list.current?.scrollTo(0, 0)
  }, [cursor, query, tab])
  function changeTab(next: Tab) {
    setTab(next)
    setCursor(-1)
    setQuery('')
    setModes(false)
  }
  function choose(row: Entry) {
    const old = picker.saved[row.provider]
    session.select(row.provider)
    if (old.model !== row.model) save(row.provider, { model: row.model, effort: '' })
    setCursor(-1)
  }
  function toggleFavorite(row: Entry) {
    const key = favoriteId(row)
    const next = favorites.includes(key) ? favorites.filter((id) => id !== key) : [...favorites, key]
    setFavorites(next)
    setCursor(-1)
    try {
      localStorage.setItem(favoriteKey, JSON.stringify(next))
    } catch {
      /* Memory only. */
    }
  }
  function closeAndFocus() {
    close()
    document.getElementById('model-trigger')?.focus()
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (query) {
        setQuery('')
        setCursor(-1)
        search.current?.focus()
      } else closeAndFocus()
      return
    }
    if (e.key === 'Tab') {
      const elements = Array.from(
        root.current!.querySelectorAll<HTMLElement>('button:enabled,input:enabled'),
      )
      if (e.shiftKey && e.target === elements[0]) {
        e.preventDefault()
        elements.at(-1)?.focus()
      } else if (!e.shiftKey && e.target === elements.at(-1)) {
        e.preventDefault()
        elements[0]?.focus()
      }
    }
    if (modes || !rows.length) return
    if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key)) {
      e.preventDefault()
      const row = rows[Number(e.key) - 1]
      if (row) choose(row)
    }
    if (e.target !== search.current) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor(
        e.key === 'ArrowDown' ? (cursor + 1) % rows.length : cursor <= 0 ? rows.length - 1 : cursor - 1,
      )
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      const row = rows[cursor] ?? rows[0]
      if (row) choose(row)
    }
  }
  const activeTitle = choice === 'auto' ? 'Automatique' : agentNames[choice]
  const selectedInfo = picker.info?.label.replace(/^Par défaut\s*·\s*/i, '')
  const showSlider =
    provider &&
    (tab === provider ||
      (tab === 'favorites' &&
        rows.some(
          (row) => row.provider === provider && row.model === (picker.options.model || picker.info?.id),
        )))
  return (
    <div
      id="model-menu"
      ref={root}
      role="dialog"
      aria-label="Modèles et réflexion"
      className="options"
      onKeyDown={onKey}
    >
      <div className="modelTabs">
        {(['favorites', 'claude', 'codex', ...(mode === 'ollama' ? ['ollama'] : [])] as Tab[]).map(
          (id) => {
            const title = id === 'favorites' ? 'Favoris' : agentNames[id]
            return (
              <button
                type="button"
                key={id}
                title={title}
                aria-label={title}
                aria-pressed={!modes && id === tab}
                onClick={() => changeTab(id)}
              >
                {id === 'favorites' ? <Star size={16} /> : <ProviderIcon id={id} size={17} />}
              </button>
            )
          },
        )}
        <div className="modelUtilities">
          {showSlider && !modes && (
            <button
              type="button"
              title="Rétablir les réglages du CLI"
              aria-label="Rétablir les réglages du CLI"
              onClick={() => {
                save(provider, defaults)
                changeTab(provider)
              }}
            >
              <Undo2 size={15} />
            </button>
          )}
          <button
            type="button"
            disabled={checking || (!modes && loading)}
            title="Actualiser les modèles et les connexions"
            aria-label="Actualiser les modèles"
            onClick={() => {
              void session.refresh()
              for (const id of providers) if (connected(id)) void load(id, true)
              if (mode === 'ollama') void session.refreshModels()
            }}
          >
            <RotateCw size={15} className={checking || (!modes && loading) ? 'spin' : ''} />
          </button>
        </div>
      </div>
      {modes ? (
        <SessionModes state={session} close={closeAndFocus} />
      ) : (
        <>
          <div className="modelSearch">
            <Search size={16} />
            <input
              ref={search}
              type="text"
              aria-label="Rechercher des modèles"
              placeholder="Rechercher des modèles"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setCursor(-1)
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="Effacer la recherche"
                onClick={() => {
                  setQuery('')
                  setCursor(-1)
                  search.current?.focus()
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="modelList" ref={list}>
            {tab === 'ollama' ? (
              <>
                {session.models
                  .filter((m) => searchKey(m).includes(searchKey(query)))
                  .map((m) => (
                    <button
                      className="ollamaChoice"
                      key={m}
                      type="button"
                      aria-pressed={session.model === m}
                      onClick={() => {
                        session.setModel(m)
                        closeAndFocus()
                      }}
                    >
                      {m}
                      {m === session.model && <Check size={15} />}
                    </button>
                  ))}
                {!session.models.length && (
                  <p>Démarre Ollama pour voir les modèles installés sur ce Mac.</p>
                )}
                {session.models.length > 0 &&
                  !session.models.some((m) => searchKey(m).includes(searchKey(query))) && (
                    <p>Aucun modèle trouvé.</p>
                  )}
              </>
            ) : loading || (!sessions.length && checking) ? (
              <p role="status">
                <LoaderCircle className="spin" size={14} />
                Chargement des modèles…
              </p>
            ) : missing ? (
              <SessionHelp key={missing} state={session} id={missing} />
            ) : (
              <>
                {catalog && catalog.source !== 'cli' && (
                  <p role="status">
                    Catalogue indisponible.{' '}
                    {catalog.source === 'aliases'
                      ? 'Vérifie ces alias dans Claude Code.'
                      : 'Tu peux utiliser le modèle par défaut.'}
                  </p>
                )}
                {catalog && !catalog.models.some((m) => m.id) && (
                  <button
                    type="button"
                    className="useDefaults"
                    onClick={() => {
                      if (tab === 'claude' || tab === 'codex') {
                        session.select(tab)
                        save(tab, defaults)
                      }
                    }}
                  >
                    Utiliser le modèle par défaut
                  </button>
                )}
                {rows.map((row, i) => {
                  const id = favoriteId(row)
                  const starred = favorites.includes(id)
                  const active =
                    provider === row.provider &&
                    (picker.options.model
                      ? picker.options.model === row.model
                      : picker.info?.id === row.model ||
                        selectedInfo ===
                          catalogs[provider]?.models.find((m) => m.id === row.model)?.label)
                  const starTitle = starred
                    ? 'Retirer ' + row.label + ' des favoris'
                    : 'Ajouter ' + row.label + ' aux favoris'
                  return (
                    <div className={'modelRow' + (cursor === i ? ' highlighted' : '')} key={id}>
                      <button
                        type="button"
                        className="modelChoice"
                        aria-keyshortcuts={i < 9 ? 'Meta+' + (i + 1) : undefined}
                        aria-pressed={!!active}
                        data-provider={row.provider}
                        data-model={row.model}
                        title={agentNames[row.provider] + ' · ' + row.model}
                        onClick={() => choose(row)}
                      >
                        {tab === 'favorites' && <ProviderIcon id={row.provider} size={13} />}
                        <span>{row.label}</span>
                        {i < 9 && <kbd aria-hidden="true">⌘{i + 1}</kbd>}
                        <span className="picked">{active && <Check size={15} />}</span>
                      </button>
                      <button
                        type="button"
                        className="modelStar"
                        aria-label={starTitle}
                        title={starTitle}
                        aria-pressed={starred}
                        onClick={() => toggleFavorite(row)}
                      >
                        <Star size={14} fill={starred ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  )
                })}
                {!rows.length && (tab === 'favorites' || !!query) && (
                  <p>
                    {tab === 'favorites' && !query
                      ? 'Utilise l’étoile à côté d’un modèle pour le retrouver ici.'
                      : 'Aucun modèle trouvé.'}
                  </p>
                )}
              </>
            )}
          </div>
          {showSlider && <EffortSlider picker={picker} />}
          {provider && tab !== provider && tab !== 'favorites' && !missing && !loading && (
            <div className="modelHint">Choisis un modèle pour régler la réflexion.</div>
          )}
        </>
      )}
      <button
        type="button"
        className="responseMode"
        aria-label="Mode de réponse"
        aria-expanded={modes}
        onClick={() => setModes(!modes)}
      >
        <span>Mode de réponse</span>
        <span>{activeTitle}</span>
        {modes ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
    </div>
  )
}
