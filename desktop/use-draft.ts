import { useState } from 'react'

const drafts = new Map<string, unknown>()

/** Comme useState, mais la saisie survit à la fermeture de l’écran, jusqu’à celle de Sillage. */
export function useDraft<T>(audit: number, name: string, initial: T | (() => T)) {
  const key = audit + '/' + name
  const [value, setValue] = useState(drafts.has(key) ? (drafts.get(key) as T) : initial)
  const change = (next: T) => {
    drafts.set(key, next)
    setValue(next)
  }
  return [value, change] as const
}

/** Enregistrée, une saisie n’est plus un brouillon, sauf si elle a changé depuis. */
export function forgetDraft(audit: number, name: string, saved: unknown) {
  const key = audit + '/' + name
  if (drafts.get(key) === saved) drafts.delete(key)
}
