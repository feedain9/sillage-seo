import { ChevronLeft, ChevronRight } from 'lucide-react'

type Props = {
  offset: number
  size: number
  total: number
  move: (offset: number) => void
  /** Ce que la liste contient, au féminin pluriel, comme Preuves. */
  what: string
}
/** Avancer dans une liste trop longue pour un seul écran. */
export function Pager({ offset, size, total, move, what }: Props) {
  if (total <= size) return
  return (
    <div>
      <button aria-label={what + ' précédentes'} disabled={!offset} onClick={() => move(offset - size)}>
        <ChevronLeft size={16} />
      </button>
      {offset + 1}–{Math.min(offset + size, total)} sur {total.toLocaleString('fr-FR')}
      <button
        aria-label={what + ' suivantes'}
        disabled={offset + size >= total}
        onClick={() => move(offset + size)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  )
}
