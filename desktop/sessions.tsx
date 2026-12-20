import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Copy, RotateCw } from 'lucide-react'
import { agentNames, readPreference, resolveSession, type Preference } from '../src/session.ts'
import type { Provider } from '../src/providers.ts'
import type { Bridge } from './bridge.ts'
const preferenceKey = 'sillage.assistant'
const api = window.sillage
type Sessions = Awaited<ReturnType<Bridge['providers']>>

export function useSessions() {
  const [choice, setChoice] = useState<Preference>(() => {
    try {
      return readPreference(localStorage.getItem(preferenceKey))
    } catch {
      return 'auto'
    }
  })
  const [sessions, setSessions] = useState<Sessions>([])
  const discoverOnStart = useRef(choice !== 'local' && choice !== 'ollama')
  const [checking, setChecking] = useState(discoverOnStart.current)
  const [models, setModels] = useState<string[]>([])
  const [model, setModel] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const turn = ++generation.current
    setChecking(true)
    const values = await api.providers().catch(() => [])
    if (turn === generation.current) {
      setSessions(values)
      setChecking(false)
    }
  }, [])
  const refreshModels = useCallback(async () => {
    const items: string[] = await api.ollamaModels().catch(() => [])
    setModels(items)
    setModel((current) => (items.includes(current) ? current : (items[0] ?? '')))
  }, [])
  useEffect(() => {
    if (discoverOnStart.current) void refresh()
    return () => {
      ++generation.current
    }
  }, [refresh])
  useEffect(() => {
    if (choice === 'ollama') void refreshModels()
  }, [choice, refreshModels])
  const mode = resolveSession(choice, sessions)
  const missing =
    (choice === 'codex' || choice === 'claude') && mode === 'local' && !checking ? choice : undefined
  useEffect(() => {
    if (!missing && !(choice === 'auto' && mode === 'local' && !checking)) return
    const focused = () => void refresh()
    window.addEventListener('focus', focused)
    return () => window.removeEventListener('focus', focused)
  }, [missing, refresh, choice, mode, checking])
  function select(next: Preference) {
    setChoice(next)
    try {
      localStorage.setItem(preferenceKey, next)
    } catch {
      /* The current session still has the preference. */
    }
  }
  return {
    choice,
    select,
    sessions,
    checking,
    mode,
    missing,
    models,
    model,
    setModel,
    refreshModels,
    refresh,
  }
}

type State = ReturnType<typeof useSessions>
export function SessionMenu({ state, close }: { state: State; close: () => void }) {
  const { choice, select, sessions, checking, refresh, refreshModels } = state
  const [more, setMore] = useState(choice === 'ollama')
  const option = (id: Preference, title: string, detail: string) => (
    <button
      type="button"
      key={id}
      aria-pressed={choice === id}
      onClick={() => {
        select(id)
        if (id === 'ollama' && choice === id) void refreshModels()
        close()
      }}
    >
      <span>
        {title}
        <small>{detail}</small>
      </span>
      {choice === id && <Check size={16} />}
    </button>
  )
  const available = sessions.some((v) => v.connected)
  const preferred = resolveSession('auto', sessions)
  const order: Provider[] = preferred === 'claude' ? ['claude', 'codex'] : ['codex', 'claude']
  return (
    <div className="options" aria-label="Mode de réponse">
      <div className="chatHead">
        <strong>Sessions sur ce Mac</strong>
        <button
          type="button"
          title="Actualiser les connexions"
          aria-label="Actualiser les connexions"
          disabled={checking}
          onClick={() => {
            void refresh()
            if (choice === 'ollama') void refreshModels()
          }}
        >
          <RotateCw size={15} className={checking ? 'spin' : ''} />
        </button>
      </div>
      {option(
        'auto',
        'Automatique',
        checking && !sessions.length
          ? 'Vérification des sessions…'
          : available
            ? agentNames[preferred] + ' · session active'
            : 'Analyse locale · aucune session active',
      )}
      {order.map((id) => {
        const s = sessions.find((v) => v.id === id)
        const detail =
          checking && !s
            ? 'Vérification…'
            : s?.connected
              ? 'Connecté · ' + s.version
              : s?.installed
                ? 'Se connecter · ' + s.version
                : 'CLI non détecté'
        return option(id, agentNames[id], detail)
      })}
      {option('local', agentNames.local, 'Sans modèle ni envoi externe')}
      {more ? (
        option('ollama', agentNames.ollama, 'Serveur local facultatif')
      ) : (
        <button type="button" className="moreModels" onClick={() => setMore(true)}>
          Autres modèles
          <ChevronRight size={14} />
        </button>
      )}
    </div>
  )
}
export function SessionHelp({ id, state }: { id: Provider; state: State }) {
  const [copied, setCopied] = useState(false)
  const login = id === 'codex' ? 'codex login' : 'claude auth login'
  const installed = state.sessions.find((s) => s.id === id)?.installed
  return (
    <div className="login">
      <strong>
        {agentNames[id]} {installed ? 'déconnecté' : 'non détecté'}
      </strong>
      <p>
        {!installed ? 'Installe le CLI officiel. ' : ''}Dans le Terminal, lance <code>{login}</code>.
        L’analyse locale reste disponible.
      </p>
      <div>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(login).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copié' : 'Copier la commande'}
        </button>
        <button type="button" onClick={() => void state.refresh()}>
          Vérifier
        </button>
      </div>
    </div>
  )
}
