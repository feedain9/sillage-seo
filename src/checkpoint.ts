import { closeSync, existsSync, lstatSync, openSync } from 'node:fs'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { validSignals } from './snapshot.ts'
import type { Crawl, Page, Server } from './types.ts'

type Settings = {
  seed: string
  limit: number
  sitemap?: string
  javascript: boolean
  resources?: true
  server?: Server
}
/** outdated : pages lues par une autre version de la collecte. Le crawl ne peut plus reprendre. */
export type Pending = Settings & { total: number; outdated?: true }
export type Job = { url: string; depth: number }

export const pageBudget = 64 * 1024 * 1024
/** Version de la collecte. Les pages de deux versions ne se mélangent pas dans un crawl. */
export const rulesVersion = '0.5'

// The UI only needs one small row. Don't open a writable connection or deserialize pages here.
export function pending(path: string): Pending | null {
  if (!existsSync(path) || !lstatSync(path).isFile()) return null
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare('SELECT settings,total,version FROM session WHERE id=1').get()
    if (!row) return null
    const { seed, limit, javascript, sitemap, resources, server } = JSON.parse(String(row.settings))
    return {
      seed,
      limit,
      javascript,
      ...(sitemap ? { sitemap } : {}),
      ...(resources ? { resources: true } : {}),
      ...(server ? { server } : {}),
      total: Number(row.total),
      ...(row.version === rulesVersion ? {} : { outdated: true }),
    }
  } catch {
    return null
  } finally {
    db.close()
  }
}

function invalid(): never {
  throw new Error('Point de reprise invalide ou incomplet.')
}

// One SQLite transaction per visited URL. Its result and the newly discovered jobs
// become durable together, before the progress callback is emitted.
export class Checkpoint {
  private db: DatabaseSync
  private insertJob: StatementSync
  private finishJob: StatementSync
  private progress: StatementSync

  constructor(path: string, settings: Settings) {
    if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
    if (!lstatSync(path).isFile()) invalid()
    this.db = new DatabaseSync(path)
    try {
      const sessionExists = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session'").get()
      if (!sessionExists && this.db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) invalid()
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000')
      const json = JSON.stringify(settings)
      this.transaction(() => {
        if (!sessionExists) {
          this.db.exec(`
            CREATE TABLE session (
              id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL, version TEXT NOT NULL,
              total INTEGER NOT NULL DEFAULT 0, reasons TEXT NOT NULL DEFAULT '[]',
              finished TEXT
            );
            CREATE TABLE sitemap (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
            CREATE TABLE queue (
              id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, depth INTEGER NOT NULL, page TEXT
            );
          `)
          this.db
            .prepare('INSERT INTO session(id,settings,version) VALUES(1,?,?)')
            .run(json, rulesVersion)
          this.db.prepare('INSERT INTO queue(url,depth) VALUES(?,0)').run(settings.seed)
        }
        const row = this.db.prepare('SELECT settings, version FROM session WHERE id=1').get()
        if (row?.version !== rulesVersion)
          throw new Error(
            'Une autre version de Sillage a commencé ce crawl. Supprime-le puis relance la visite.',
          )
        if (row.settings !== json)
          throw new Error('Les paramètres du crawl doivent correspondre au point de reprise.')
      })
      this.insertJob = this.db.prepare('INSERT INTO queue(url,depth) VALUES(?,?)')
      this.finishJob = this.db.prepare('UPDATE queue SET page=? WHERE id=? AND page IS NULL')
      this.progress = this.db.prepare('UPDATE session SET total=?, reasons=? WHERE id=1')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private transaction(work: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  restore(settings: Settings, trusted: (url: string) => boolean) {
    const row = this.db.prepare('SELECT total,reasons,finished FROM session WHERE id=1').get()
    if (!row) invalid()
    const pages: Page[] = []
    const queue: Job[] = []
    let bytes = 0
    for (const job of this.db.prepare('SELECT id,url,depth,page FROM queue ORDER BY id').iterate()) {
      const url = String(job.url)
      const depth = Number(job.depth)
      if (
        job.id !== queue.length + 1 ||
        queue.length >= settings.limit ||
        !trusted(url) ||
        !Number.isInteger(depth) ||
        depth < 0 ||
        depth >= settings.limit
      )
        invalid()
      queue.push({ url, depth })
      if (job.page === null) continue
      if (typeof job.page !== 'string' || job.id !== pages.length + 1) invalid()
      bytes += Buffer.byteLength(job.page)
      if (bytes > pageBudget) invalid()
      const page: Page = JSON.parse(job.page)
      if (
        page.url !== url ||
        page.depth !== depth ||
        !Array.isArray(page.links) ||
        !page.links.every(trusted) ||
        !validSignals({ ...page }, page.links.length)
      )
        invalid()
      pages.push(page)
    }
    if (queue[0]?.url !== settings.seed || pages.length !== row.total) invalid()
    const document = this.db.prepare('SELECT data FROM sitemap WHERE id=1').get()
    const sitemap: Crawl['sitemap'] = document ? JSON.parse(String(document.data)) : undefined
    if (sitemap && (!settings.sitemap || !trusted(sitemap.url) || !sitemap.urls.every(trusted)))
      invalid()
    const reasons = JSON.parse(String(row.reasons))
    if (!Array.isArray(reasons) || reasons.some((reason) => typeof reason !== 'string')) invalid()
    return {
      queue,
      pages,
      reasons: new Set<string>(reasons),
      bytes,
      sitemap,
      finished: row.finished as string | null,
    }
  }

  page(total: number, json: string, discovered: Job[], reasons: Set<string>) {
    this.transaction(() => {
      if (this.finishJob.run(json, total).changes !== 1) invalid()
      for (const job of discovered) this.insertJob.run(job.url, job.depth)
      this.progress.run(total, JSON.stringify([...reasons]))
    })
  }

  sitemap(data: NonNullable<Crawl['sitemap']>, discovered: Job[], reasons: Set<string>) {
    this.transaction(() => {
      this.db.prepare('INSERT INTO sitemap(id,data) VALUES(1,?)').run(JSON.stringify(data))
      this.db.prepare('UPDATE session SET reasons=? WHERE id=1').run(JSON.stringify([...reasons]))
      for (const job of discovered) this.insertJob.run(job.url, job.depth)
    })
  }

  finish(created: string, reasons: Set<string>) {
    this.db
      .prepare('UPDATE session SET finished=?, reasons=? WHERE id=1')
      .run(created, JSON.stringify([...reasons]))
  }

  close() {
    this.db.close()
  }
}
