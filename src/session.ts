import type { Provider } from './providers.ts'

export const agentNames = {
  codex: 'Codex',
  claude: 'Claude Code',
  local: 'Analyse locale',
  ollama: 'Ollama',
}
export type Mode = keyof typeof agentNames
export type Preference = Mode | 'auto'
type Availability = { id: Provider; connected: boolean }
export function readPreference(value: unknown): Preference {
  return value === 'codex' || value === 'claude' || value === 'local' || value === 'ollama'
    ? value
    : 'auto'
}

// A pinned provider may go offline. Its requests must never be reassigned to another account.
export function resolveSession(choice: Preference, states: Availability[]): Mode {
  if (choice === 'local' || choice === 'ollama') return choice
  const ready = (id: Provider) => states.some((s) => s.id === id && s.connected)
  if (choice !== 'auto') return ready(choice) ? choice : 'local'
  return ready('codex') ? 'codex' : ready('claude') ? 'claude' : 'local'
}
