import { useEffect } from 'react'

// Échap y vide une recherche. Une autre saisie ne doit pas disparaître avec l’écran.
const filled = (target: EventTarget | null) =>
  target instanceof HTMLInputElement &&
  !['checkbox', 'radio'].includes(target.type) &&
  target.value !== ''

/** Échap ferme cet écran, sauf depuis un champ rempli. */
export function useEscape(close: () => void) {
  useEffect(() => listen(close, false), [close])
}

/** Un détail ouvert se ferme avant l’écran qui le contient. */
export function useEscapeDetail(open: boolean, close: () => void) {
  useEffect(() => (open ? listen(close, true) : undefined), [open, close])
}

/** Fermer l’écran arrêterait cette opération ou cacherait son échec. Échap attend sa fin. */
export const useEscapeHold = (running: boolean) => useEscapeDetail(running, stay)
const stay = () => {}

function listen(close: () => void, first: boolean) {
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || filled(event.target)) return
    event.preventDefault()
    close()
  }
  document.addEventListener('keydown', key, first)
  return () => document.removeEventListener('keydown', key, first)
}
