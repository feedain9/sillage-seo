import { DatabaseSync } from 'node:sqlite'
import { startUrl } from './crawler.ts'

export type Plan = {
  seed: string
  limit: number
  javascript: boolean
  sitemap?: string
  cadence: 'daily' | 'weekly'
  start: number
}
export type Job = Plan & {
  id: number
  enabled: boolean
  next: number
  state: 'waiting' | 'running' | 'failed' | 'done'
  last?: number
  auditId?: number
  message: string
}
export type ScheduleAction =
  { action: 'add'; plan: Plan } | { action: 'enable' | 'pause' | 'remove' | 'run'; id: number }

function planOf(input: Plan, now: number): Plan {
  if (
    !input ||
    typeof input.seed !== 'string' ||
    typeof input.javascript !== 'boolean' ||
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
  const seed = startUrl(input.seed)
  let sitemap: string | undefined
  if (input.sitemap !== undefined) {
    const xml = typeof input.sitemap === 'string' && URL.parse(input.sitemap, seed)
    if (!xml || xml.origin !== seed.origin || xml.username || xml.password || xml.href.length > 4096)
      throw new Error('Le sitemap doit appartenir à la même origine.')
    xml.hash = ''
    sitemap = xml.href
  }
  return {
    seed: seed.href,
    limit: input.limit,
    javascript: input.javascript,
    sitemap,
    cadence: input.cadence,
    start: input.start,
  }
}

// Advance on the local calendar so a DST change won't move an 08:00 run to 09:00.
// Always use the original hour, even after a nonexistent spring-forward time.
export function nextRun(plan: Plan, now: number) {
  const origin = new Date(plan.start)
  const next = new Date(plan.start)
  while (next.getTime() <= now) {
    next.setDate(next.getDate() + (plan.cadence === 'daily' ? 1 : 7))
    next.setHours(origin.getHours(), origin.getMinutes(), origin.getSeconds(), origin.getMilliseconds())
  }
  return next.getTime()
}

export class Schedules {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL)',
    )
    for (const job of this.list()) {
      if (job.state === 'running')
        this.save({ ...job, state: 'failed', message: 'Interrompu à la fermeture de Sillage.' })
    }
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
  due(now = Date.now()) {
    return this.list().find((j) => j.enabled && j.state !== 'running' && j.next <= now)
  }
  update(action: Exclude<ScheduleAction, { action: 'run' }>, now = Date.now()) {
    if (action?.action === 'add') {
      const plan = planOf(action.plan, now)
      const list = this.list()
      if (list.length >= 50) throw new Error('Limite de 50 planifications atteinte.')
      if (list.some((j) => j.seed === plan.seed && j.start === plan.start))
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
  finish(id: number, message: string, auditId?: number, now = Date.now()) {
    const job = this.list().find((j) => j.id === id && j.state === 'running')
    if (!job) throw new Error('Aucun crawl actif.')
    return this.save({
      ...job,
      state: auditId ? 'done' : 'failed',
      message,
      auditId,
      next: nextRun(job, now),
    })
  }
  close() {
    this.db.close()
  }
}
