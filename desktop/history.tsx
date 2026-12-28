import { ChevronRight, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { grouped } from '../src/agents.ts'
import type { Entry } from '../src/history.ts'
import { servedBy } from '../src/technical-server.ts'

type Props = {
  entries: Entry[]
  /** Audit affiché. */
  current?: number
  busy: boolean
  open: (id: number) => void
  remove: (id: number) => void
}

/** Audits enregistrés. Quand un agent enchaîne les visites, seule la dernière reste dépliée. */
export function SavedAudits({ entries, current, busy, open, remove }: Props) {
  // Listes que la personne a dépliées ou repliées. Son choix est retenu pour chaque visite de la liste.
  const [choices, setChoices] = useState<Record<number, boolean | undefined>>({})
  const row = (item: Entry) => {
    const served = servedBy(item.seed, item.server)
    const agent = item.agent && 'via ' + item.agent
    const server = item.server && 'servi par ' + item.server
    return (
      <div key={item.id} className={'saved ' + (current === item.id ? 'chosen' : '')}>
        <button
          disabled={busy}
          onClick={() => open(item.id)}
          title={[item.seed, server, agent].filter(Boolean).join(' · ')}
        >
          <strong>{new URL(item.seed).host}</strong>
          <small>
            {new Date(item.created).toLocaleString('fr-FR', {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            · {item.total} URL
          </small>
          {served && <small>sur {served}</small>}
          {agent && <small>{agent}</small>}
        </button>
        <button
          title="Supprimer l’audit"
          aria-label="Supprimer l’audit"
          disabled={busy}
          onClick={() => remove(item.id)}
        >
          <Trash2 size={14} />
        </button>
      </div>
    )
  }
  const groups = grouped(entries)
  const site = ({ seed }: Entry) => new URL(seed).origin
  const choice = (visits: Entry[]) =>
    visits.map(({ id }) => choices[id]).find((open) => open !== undefined)
  const keep = (visits: Entry[], open?: boolean) => visits.map(({ id }) => [id, open])
  // Une visite qui s’ajoute reprend l’état de sa liste, car les plus anciennes finissent par s’effacer.
  useEffect(() => {
    setChoices(Object.fromEntries(groups.flatMap((visits) => keep(visits, choice(visits)))))
  }, [entries])
  return groups.flatMap((visits, index) => {
    const [last, ...earlier] = visits
    if (earlier.length < 2) return visits.map(row)
    const origin = site(last)
    // Sans choix de sa part, la liste montre l’audit affiché.
    const unfolded = choice(visits) ?? earlier.some(({ id }) => id === current)
    // Les visites s’ajoutent en haut et s’effacent en bas. Le rang du groupe se compte donc depuis le bas.
    const rank = groups.slice(index).filter(([first]) => first.agent && site(first) === origin).length
    return [
      row(last),
      <details key={origin + ' ' + rank} className="earlier" open={unfolded}>
        <summary
          onClick={(event) => {
            event.preventDefault()
            setChoices({ ...choices, ...Object.fromEntries(keep(visits, !unfolded)) })
          }}
        >
          <ChevronRight size={13} />
          {earlier.length} visites précédentes
        </summary>
        {earlier.map(row)}
      </details>,
    ]
  })
}
