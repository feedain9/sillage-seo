// Morceaux communs aux vues de l’exploration du site.
import { ChevronLeft, ChevronRight, Info, Search } from 'lucide-react'
import type { Page } from '../src/types.ts'

export const format = new Intl.NumberFormat('fr-FR').format
export const quantity = (n: number, singular: string, plural = singular + 's') =>
  format(n) + ' ' + (n > 1 ? plural : singular)
export const short = (url: string) => {
  const parsed = URL.parse(url)
  return parsed ? parsed.pathname + parsed.search : url
}
export const match = (url: string, query: string, pages: Map<string, Page>) =>
  url.toLowerCase().includes(query) || pages.get(url)?.title?.toLowerCase().includes(query)

export function caption(page?: Page) {
  if (!page) return 'Hors échantillon'
  if (page.error === 'robots') return 'Exclue par robots.txt'
  if (page.error || !page.status) return 'Non vérifiée'
  if (page.redirect) {
    const sameOrigin = URL.parse(page.redirect)?.origin === URL.parse(page.url)?.origin
    return 'Redirection vers ' + (sameOrigin ? short(page.redirect) : page.redirect)
  }
  if (page.status === 404) return 'Page introuvable'
  if (page.status >= 400) return 'Erreur HTTP'
  return page.title || (/html/i.test(page.contentType) ? 'Sans titre' : page.contentType || 'Ressource')
}

export function Code({ page }: { page?: Page }) {
  const n = page?.status
  const color = !n ? 'gray' : n >= 400 ? 'red' : n >= 300 ? 'amber' : ''
  return (
    <span
      className={'badge ' + color}
      title={page?.error === 'robots' ? 'Bloquée par robots.txt' : n ? 'HTTP ' + n : 'Non vérifiée'}
    >
      {n || (page?.error === 'robots' ? 'Robots' : '—')}
    </span>
  )
}

/** Une page de liste. Si la liste a raccourci entre-temps, c’est la dernière qui existe encore. */
export function sheet<T>(rows: readonly T[], page: number, size: number) {
  const current = Math.max(0, Math.min(page, Math.ceil(rows.length / size) - 1))
  return { current, shown: rows.slice(current * size, (current + 1) * size) }
}

export function Pager({
  page,
  count,
  size,
  change,
  label,
}: {
  page: number
  count: number
  size: number
  change: (n: number) => void
  label: string
}) {
  const total = Math.ceil(count / size)
  if (total < 2) return null
  return (
    <div className="mapPager">
      <button
        aria-label={'Page précédente · ' + label}
        disabled={!page}
        onClick={() => change(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      <span>
        {page + 1}/{total}
      </span>
      <button
        aria-label={'Page suivante · ' + label}
        disabled={page + 1 >= total}
        onClick={() => change(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  )
}

export function Query({
  value,
  change,
  label = 'Rechercher une URL ou un titre',
  enter,
}: {
  value: string
  change: (value: string) => void
  label?: string
  enter?: () => void
}) {
  return (
    <label className="search">
      <Search size={15} />
      <input
        type="search"
        aria-label={label}
        placeholder="Rechercher par URL ou titre"
        value={value}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') enter?.()
        }}
      />
    </label>
  )
}

export function Blank({ title, body }: { title: string; body: string }) {
  return (
    <div className="mapBlank">
      <Info size={24} />
      <h2>{title}</h2>
      <p>{body}</p>
    </div>
  )
}
