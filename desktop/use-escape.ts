import { useEffect, useRef } from 'react'

// Échap y vide une recherche. Une autre saisie ne doit pas disparaître avec l’écran.
const filled = (target: EventTarget | null) =>
  target instanceof HTMLInputElement &&
  !['checkbox', 'radio'].includes(target.type) &&
  target.value !== ''
/** Vrai si cet appui ferme quelque chose. Il ne sert alors qu’une fois. */
function taken(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || filled(event.target)) return false
  event.preventDefault()
  return true
}

/** Échap ferme cet écran, sauf depuis un champ rempli. */
export function useEscape(close: () => void) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (taken(event)) close()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
}

/** Détails ouverts, dans l’ordre de leur ouverture. */
const details: (() => void)[] = []
document.addEventListener(
  'keydown',
  (event) => {
    if (details.length && taken(event)) details.at(-1)!()
  },
  true,
)
/** Un détail ouvert se ferme avant l’écran qui le contient. Le dernier ouvert se ferme en premier. */
export function useEscapeDetail(open: boolean, close: () => void) {
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    if (!open) return
    const detail = () => latest.current()
    details.push(detail)
    return () => void details.splice(details.indexOf(detail), 1)
  }, [open])
}

/** Fermer l’écran arrêterait cette opération ou cacherait son échec. Échap attend sa fin. */
export const useEscapeHold = (running: boolean) => useEscapeDetail(running, stay)
const stay = () => {}
