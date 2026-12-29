import type { Entry } from '../src/history.ts'

export const date = (v: string | null) =>
  v
    ? new Date(v).toLocaleString('fr-FR', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Date inconnue'

export const time = (v: string) =>
  new Date(v).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

/** Ce qui distingue un audit des autres du même site, dans un menu. */
export const stamp = (e: Entry) =>
  [e.id > 0 && '#' + e.id, date(e.created), e.total + ' URL', e.agent && 'via ' + e.agent]
    .filter(Boolean)
    .join(' · ')
