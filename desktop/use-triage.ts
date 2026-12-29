// Tri du site ouvert, partagé par les écrans qui l’appliquent. Un changement s’affiche tout de suite, puis
// s’enregistre. S’il échoue, l’écran revient à ce qui est enregistré.
import { useEffect, useMemo, useRef, useState } from 'react'
import { examine, sift } from '../src/technical-audit.ts'
import { isTriage, parseTriage, untouched, type Triage } from '../src/triage.ts'
import type { Crawl } from '../src/types.ts'
import type { Snapshot } from './bridge.ts'

const api = window.sillage
const errorText = (e: unknown) => String(e).split('Error: ').pop() || 'Tri indisponible.'

export type Sorting = {
  triage: Triage
  /** Faux tant que le tri n’est pas lu, ou s’il est illisible. Rien ne peut alors changer. */
  ready: boolean
  loading: boolean
  error: string
  change: (edit: (triage: Triage) => Triage) => void
}
type State = Omit<Sorting, 'change' | 'loading'> & { site: string }

/** Le site de démonstration est inventé. Son tri disparaît avec la fenêtre. */
const demo = 'demo'
let trial = untouched

// Une lecture ou une écriture à la fois. Dans Sillage Native, deux commandes peuvent se croiser.
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(task: () => Promise<T>) {
  const result = queue.then(task)
  queue = result.catch(() => {})
  return result
}
const waiting = (site: string): State => ({ site, triage: untouched, ready: false, error: '' })

export function useTriage(snapshot?: Snapshot): Sorting & { reload: () => void } {
  const site = !snapshot ? '' : snapshot.id ? new URL(snapshot.data.seed).origin : demo
  const [state, setState] = useState(() => waiting(''))
  // Deux clics rapides partent du même affichage. Le second doit contenir le premier.
  const live = useRef(state)
  const saved = useRef(untouched)
  function show(next: State) {
    live.current = next
    setState(next)
  }
  function read() {
    if (!site) return
    if (site === demo) return show({ ...waiting(site), triage: trial, ready: true })
    const before = live.current.triage
    inTurn(() => api.triage(site))
      .then((found) => {
        const triage = parseTriage(found)
        // Un changement fait pendant la lecture est plus récent qu’elle.
        if (live.current.site !== site || live.current.triage !== before) return
        saved.current = triage
        show({ site, triage, ready: true, error: '' })
      })
      .catch((e) => {
        if (live.current.site === site) show({ ...waiting(site), error: errorText(e) })
      })
  }
  useEffect(() => {
    show(waiting(site))
    read()
  }, [site])

  function change(edit: (triage: Triage) => Triage) {
    const current = live.current
    if (current.site !== site || !current.ready) return
    let next: Triage
    try {
      next = edit(current.triage)
      // Sillage Native enregistre sans vérifier. La fenêtre ne saurait plus relire ce tri.
      if (!isTriage(next)) throw new Error('Ce choix ne peut pas s’enregistrer. Ignore plutôt la page.')
    } catch (e) {
      return show({ ...current, error: errorText(e) })
    }
    show({ ...current, triage: next, error: '' })
    if (site === demo) {
      trial = next
      return
    }
    inTurn(() => api.triage(site, next)).then(
      () => {
        if (live.current.site === site) saved.current = next
      },
      (e) => {
        // Un changement plus récent contient celui-ci. C’est lui qui dira s’il a pu s’enregistrer.
        if (live.current.site !== site || live.current.triage !== next) return
        show({ site, triage: saved.current, ready: true, error: errorText(e) })
      },
    )
  }
  const { triage, ready, error } = state.site === site ? state : waiting(site)
  // Un fichier illisible se renomme hors de Sillage. Il se relit au retour dans la fenêtre.
  const lost = !ready && !!error
  useEffect(() => {
    if (!lost) return
    addEventListener('focus', read)
    return () => removeEventListener('focus', read)
  }, [site, lost])
  return { triage, ready, loading: !ready && !error, error, change, reload: read }
}

/** Réponses des contrôles pour chaque audit ouvert. Le tri ne les change pas. */
const examined = new WeakMap<Crawl, ReturnType<typeof examine>>()
export function audited(data: Crawl, triage: Triage) {
  const answers = examined.get(data) ?? examine(data)
  examined.set(data, answers)
  return sift(answers, triage)
}
/** Une correction annoncée ne change pas l’audit. Il ne se refait que pour le reste. */
export const useReport = (data: Crawl, triage: Triage) =>
  useMemo(() => audited(data, triage), [data, triage.ignored, triage.rules])
