import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { Pair } from './bridge.ts'
import { date, time } from './stamp.ts'

export type Point = {
  id: number
  value: number
  created: string
  /** Ligne affichée sous la date. */
  detail: string
  partial?: boolean
}
type Props = {
  /** Du plus ancien au plus récent. */
  points: Point[]
  name: string
  format: (value: number) => string
  percent: boolean
  pair?: Pair
  choose: (id: number) => void
}

const height = 164
const edge = { top: 14, right: 54, bottom: 28, left: 46 }
const floor = height - edge.bottom
/** Largeur moyenne d’un caractère des dates et espace à garder entre deux, en pixels. */
const letter = 6.1
const gap = 14

/** Graduations rondes. Un pourcentage garde au moins dix points, pour ne pas dramatiser un écart d’un point. */
function ticksOf(values: number[], percent: boolean) {
  const low = percent ? Math.min(90, ...values) : 0
  const high = percent ? 100 : Math.max(2, ...values)
  const rough = (high - low) / 3
  const size = 10 ** Math.floor(Math.log10(rough))
  const step = Math.max(1, size * [1, 2, 5, 10].find((times) => size * times >= rough)!)
  const ticks = []
  for (let tick = Math.floor(low / step) * step; tick < high + step; tick += step)
    if (!percent || tick <= 100) ticks.push(tick)
  return ticks
}

const day = (created: string, year: boolean) =>
  new Date(created).toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'short',
    ...(year && { year: '2-digit' }),
  })

/** Une mesure d’un audit à l’autre. Les audits sont espacés pareil, quel que soit le temps entre eux. */
export function Curve({ points, name, format, percent, pair, choose }: Props) {
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hovered, hover] = useState<number>()
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setWidth(contentRect.width))
    observer.observe(frame.current!)
    return () => observer.disconnect()
  }, [])
  const last = points.length - 1
  const active = hovered === undefined ? undefined : Math.min(hovered, last)
  const ticks = ticksOf(
    points.map(({ value }) => value),
    percent,
  )
  const room = Math.max(0, width - edge.left - edge.right)
  const step = last > 0 ? room / last : 0
  const x = (index: number) => (last > 0 ? edge.left + index * step : edge.left + room / 2)
  const [low, high] = [ticks[0], ticks[ticks.length - 1]]
  const y = (value: number) => floor - ((value - low) / (high - low)) * (floor - edge.top)
  const line = points.map(({ value }, index) => `${index ? 'L' : 'M'}${x(index)} ${y(value)}`).join('')
  const chosen = [pair?.a, pair?.b].map((id) => points.findIndex((point) => point.id === id))

  // Les deux audits comparés gardent leur date. Les autres prennent la place qui reste.
  const labels: { index: number; text: string; from: number; to: number; strong: boolean }[] = []
  function label(index: number, text: string, strong = false) {
    const half = (text.length * letter) / 2
    const from = Math.min(Math.max(0, x(index) - half), Math.max(0, width - half * 2))
    const to = from + half * 2
    const free = (other: { text: string; from: number; to: number }) =>
      text !== other.text && (to + gap < other.from || from > other.to + gap)
    if (strong || labels.every(free)) labels.push({ index, text, from, to, strong })
  }
  if (width && last >= 0) {
    const years = new Set(points.map(({ created }) => new Date(created).getFullYear())).size > 1
    const dates = points.map(({ created }) => day(created, years))
    const [a, b] = chosen
    const same = a >= 0 && b >= 0 && dates[a] === dates[b]
    const named = (index: number) => (same ? time(points[index].created) : dates[index])
    if (b >= 0) label(b, 'Après · ' + named(b), true)
    if (a >= 0) {
      const before = labels[0]
      label(a, 'Avant · ' + named(a), true)
      const [, mine] = labels
      // Trop près l’une de l’autre, la première se range à gauche de la seconde.
      if (before && mine && mine.to + gap > before.from) {
        const shift = mine.to + gap - before.from
        const left = Math.min(shift, mine.from)
        mine.from -= left
        mine.to -= left
        before.from += shift - left
        before.to += shift - left
      }
    }
    for (const index of [last, 0]) label(index, dates[index])
    const longest = Math.max(...dates.map(({ length }) => length))
    const rhythm = Math.max(1, Math.ceil((longest * letter + gap) / step))
    for (let index = last - rhythm; index > 0; index -= rhythm) label(index, dates[index])
  }

  function nearest(clientX: number) {
    const from = frame.current!.getBoundingClientRect().left
    return Math.min(last, Math.max(0, Math.round((clientX - from - edge.left) / (step || 1))))
  }
  function onKey(event: KeyboardEvent) {
    // Échap vient peut-être de fermer un détail, ouvert sous la courbe.
    if (event.defaultPrevented) return
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }
    if (event.key in moves) hover(Math.min(last, Math.max(0, (active ?? last + 1) + moves[event.key])))
    else if (['Enter', ' '].includes(event.key) && active !== undefined) choose(points[active].id)
    else if (event.key === 'Escape' && active !== undefined) hover(undefined)
    else return
    event.preventDefault()
  }
  const dense = step > 0 && step < 14
  const shown = active === undefined ? undefined : points[active]
  return (
    <div
      ref={frame}
      className="curve"
      role="group"
      aria-label={`${name}. Flèches pour parcourir les audits, Entrée pour voir ce que chacun a changé.`}
      tabIndex={0}
      onKeyDown={onKey}
      onBlur={() => hover(undefined)}
      onPointerMove={(event) => hover(nearest(event.clientX))}
      onPointerLeave={() => hover(undefined)}
      onClick={(event) => choose(points[nearest(event.clientX)].id)}
    >
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="grid" x1={edge.left} x2={width - edge.right} y1={y(tick)} y2={y(tick)} />
              <text className="tick" x={edge.left - 9} y={y(tick) + 4} textAnchor="end">
                {format(tick)}
              </text>
            </g>
          ))}
          {chosen
            .filter((index) => index >= 0)
            .map((index) => (
              <line
                key={index}
                className="compared"
                x1={x(index)}
                x2={x(index)}
                y1={y(points[index].value)}
                y2={floor}
              />
            ))}
          {active !== undefined && (
            <line className="crosshair" x1={x(active)} x2={x(active)} y1={edge.top} y2={floor} />
          )}
          <path className="series" d={line} />
          {points.map(
            ({ id, value, partial }, index) =>
              (!dense || index === last || index === active || chosen.includes(index)) && (
                <circle
                  key={id}
                  className={partial ? 'mark partial' : 'mark'}
                  cx={x(index)}
                  cy={y(value)}
                  r={index === active || chosen.includes(index) ? 6 : 4.5}
                />
              ),
          )}
          <text className="end" x={x(last) + 11} y={y(points[last].value) + 4}>
            {format(points[last].value)}
          </text>
          {labels.map(({ index, text, from, to, strong }) => (
            <text
              key={text + index}
              className={strong ? 'tick strong' : 'tick'}
              x={(from + to) / 2}
              y={height - 8}
              textAnchor="middle"
            >
              {text}
            </text>
          ))}
        </svg>
      )}
      <div className="curveTip" role="status">
        {shown && (
          <div
            style={{ '--x': x(active!) + 'px' } as CSSProperties}
            data-side={x(active!) > width / 2 ? 'left' : 'right'}
          >
            <strong>{format(shown.value)}</strong>
            <span>{date(shown.created)}</span>
            <span>{shown.detail}</span>
          </div>
        )}
      </div>
    </div>
  )
}
