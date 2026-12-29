// Visites planifiées. native/src/schedule.rs applique les mêmes règles à la même base.
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { startUrl } from './address.ts'
import { cleaner, firstUrls, scopeOptions, type ScopeOptions } from './scope.ts'
import type { Scope } from './types.ts'
import { resolveUrl } from './urls.ts'

/** Réglages d’un crawl lancé à la main, sauf le serveur et le mot de passe, qui ne se planifient pas. */
type Settings = {
  seed: string
  limit: number
  javascript: boolean
  sitemap?: string
  resources?: boolean
  external?: boolean
  mobile?: boolean
  scope?: ScopeOptions
}
export type Plan = Settings & { cadence: 'daily' | 'weekly'; start: number }
export type Job = Plan & {
  id: number
  enabled: boolean
  next: number
  state: 'waiting' | 'running' | 'failed' | 'done'
  last?: number
  auditId?: number
  message: string
  /** Présente tant que la personne ne l’a pas vue. */
  alert?: Alert
}
/**
 * Problème apparu, ou visite en échec. pair donne l’audit qui a montré ce problème et, avant lui, celui
 * auquel il se compare. La visite suivante repart de ce dernier. Un problème pas encore vu passerait sinon
 * pour ancien dès le lendemain.
 */
export type Alert = { text: string; pair?: { a: number; b: number } }
/** Ce qu’une visite a donné. Sans audit, elle a échoué ou la personne l’a arrêtée. */
export type Result = {
  message: string
  auditId?: number
  alert?: Alert
  /** Voir Outcome dans outcome.ts. */
  uncertain?: boolean
}
/** Visite montrée dans la fenêtre. Comme dans un audit, une liste d’adresses n’y est qu’un nombre. */
export type Visit = Omit<Job, 'scope'> & {
  scope?: Scope
  /** URL déjà lues, pendant la visite. */
  read?: number
}
export type ScheduleAction =
  | { action: 'add'; plan: Plan }
  | { action: 'enable' | 'pause' | 'remove' | 'run' | 'stop' | 'seen'; id: number }

const settingsOf = ({
  seed,
  limit,
  javascript,
  sitemap,
  resources,
  external,
  mobile,
  scope,
}: Settings): Settings => ({
  seed,
  limit,
  javascript,
  ...(sitemap && { sitemap }),
  ...(resources && { resources }),
  ...(external && { external }),
  ...(mobile && { mobile }),
  ...(scope && { scope }),
})

/** Une erreur se dit maintenant, pas à l’heure de la visite. */
function planOf(input: Plan, now: number): Plan {
  if (
    !input ||
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 10000 ||
    (input.cadence !== 'daily' && input.cadence !== 'weekly') ||
    !Number.isSafeInteger(input.start) ||
    input.start <= now ||
    input.start > now + 366 * 86400000
  )
    throw new Error(
      'Choisis une date future dans les 12 prochains mois et une limite de 1 à 10 000 URL.',
    )
  const { limit, cadence, start, javascript, sitemap, resources, external, mobile } = input
  if (
    typeof input.seed !== 'string' ||
    typeof javascript !== 'boolean' ||
    (sitemap !== undefined && typeof sitemap !== 'string') ||
    [resources, external, mobile].some((flag) => flag !== undefined && typeof flag !== 'boolean')
  )
    throw new Error('Paramètres de crawl invalides.')
  const scope = scopeOptions(input.scope)
  const clean = cleaner(scope?.ignore)
  const seed = clean(startUrl(input.seed))
  firstUrls(seed, scope, limit, clean)
  const xml = sitemap === undefined ? undefined : resolveUrl(sitemap, seed.href)
  if (xml === null || (xml && xml.origin !== seed.origin))
    throw new Error('Le sitemap doit avoir la même origine que le site.')
  const chosen = { ...input, seed: seed.href, sitemap: xml?.href, scope }
  return { ...settingsOf(chosen), cadence, start }
}

/**
 * Prochaine date après now. Elle suit le calendrier du Mac, pour qu’une visite de 8 h reste à 8 h après un
 * changement d’heure. Une heure sautée ce jour-là se décale, et revient dès la visite suivante.
 */
export function nextRun({ start, cadence }: Pick<Plan, 'start' | 'cadence'>, now: number) {
  const origin = new Date(start)
  const step = cadence === 'daily' ? 1 : 7
  let next = start
  for (let days = step; next <= now; days += step)
    next = new Date(
      origin.getFullYear(),
      origin.getMonth(),
      origin.getDate() + days,
      origin.getHours(),
      origin.getMinutes(),
      origin.getSeconds(),
      origin.getMilliseconds(),
    ).getTime()
  return next
}

export class Schedules {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL)',
    )
    this.recover('Interrompu à la fermeture de Sillage.')
  }
  /** Clore, avec ce message, les visites « en cours » que personne ne fait plus. */
  recover(message = 'Résultat perdu, faute de pouvoir l’écrire. Vérifie l’espace disponible.') {
    for (const job of this.list())
      if (job.state === 'running') this.save({ ...job, state: 'failed', message })
  }
  private save(job: Job) {
    this.db.prepare('UPDATE jobs SET data=? WHERE id=?').run(JSON.stringify(job), job.id)
    return job
  }
  list(): Job[] {
    return this.db
      .prepare('SELECT id,data FROM jobs')
      .all()
      .map((row) => ({ ...JSON.parse(String(row.data)), id: Number(row.id) }) as Job)
      .sort((a, b) => a.next - b.next || a.id - b.id)
  }
  visits(): Visit[] {
    return this.list().map(({ scope, ...job }) =>
      scope ? { ...job, scope: { ...scope, list: scope.list?.length } } : job,
    )
  }
  due(now = Date.now()) {
    return this.list().find((j) => j.enabled && j.state !== 'running' && j.next <= now)
  }
  update(action: Exclude<ScheduleAction, { action: 'run' | 'stop' }>, now = Date.now()) {
    if (action?.action === 'add') {
      const plan = planOf(action.plan, now)
      const list = this.list()
      if (list.length >= 50) throw new Error('Limite de 50 planifications atteinte.')
      const settings = settingsOf(plan)
      if (list.some((j) => j.start === plan.start && isDeepStrictEqual(settingsOf(j), settings)))
        throw new Error('Cette visite est déjà prévue.')
      this.db
        .prepare('INSERT INTO jobs(data) VALUES (?)')
        .run(
          JSON.stringify({ ...plan, next: plan.start, enabled: true, state: 'waiting', message: '' }),
        )
    } else {
      const job = this.idle(action?.id)
      if (action.action === 'remove') this.db.prepare('DELETE FROM jobs WHERE id=?').run(job.id)
      else if (action.action === 'pause') this.save({ ...job, enabled: false })
      else if (action.action === 'enable') this.save({ ...job, enabled: true, next: nextRun(job, now) })
      else if (action.action === 'seen') this.save({ ...job, alert: undefined })
      else throw new Error('Action inconnue.')
    }
    return this.list()
  }
  private idle(id: number) {
    const job = this.list().find((j) => j.id === id)
    if (!job || job.state === 'running') throw new Error('Planification indisponible ou en cours.')
    return job
  }
  claim(id: number, now = Date.now()) {
    const job = this.idle(id)
    return this.save({
      ...job,
      state: 'running',
      last: now,
      next: nextRun(job, now),
      message: 'Exploration en cours…',
      auditId: undefined,
    })
  }
  finish(id: number, { message, auditId, alert, uncertain }: Result, now = Date.now()) {
    const job = this.list().find((j) => j.id === id && j.state === 'running')
    if (!job) throw new Error('Aucun crawl actif.')
    // Un problème déjà signalé reste à voir, sauf si cet audit montre qu’il a disparu.
    const pending = job.alert?.pair && job.alert
    return this.save({
      ...job,
      state: auditId ? 'done' : 'failed',
      message,
      auditId,
      alert: auditId ? (alert ?? (uncertain ? pending : undefined)) : (pending ?? alert ?? job.alert),
      next: nextRun(job, now),
    })
  }
  close() {
    this.db.close()
  }
}
