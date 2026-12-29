import { closeSync, existsSync, lstatSync, openSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { ScopeOptions } from './scope.ts'
import { validSignals } from './snapshot.ts'
import type { Crawl, Page, Server } from './types.ts'

type Settings = {
  seed: string
  limit: number
  sitemap?: string
  javascript: boolean
  resources?: true
  external?: true
  mobile?: true
  /** Le site demande un mot de passe. Il faut le redonner pour reprendre, il n’est jamais écrit. */
  login?: true
  scope?: ScopeOptions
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
    const { seed, limit, javascript, sitemap, scope, server, ...asked } = JSON.parse(
      String(row.settings),
    )
    const flags = (['resources', 'external', 'mobile', 'login'] as const).filter((key) => asked[key])
    return {
      seed,
      limit,
      javascript,
      ...(sitemap ? { sitemap } : {}),
      ...Object.fromEntries(flags.map((key) => [key, true])),
      ...(scope ? { scope } : {}),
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

/** Supprimer un point de reprise, avec les fichiers que SQLite pose à côté. */
export async function clearCheckpoint(path: string) {
  for (const suffix of ['-shm', '-wal', '-journal', '']) await rm(path + suffix, { force: true })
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
  /** La visite commence. Une reprise trouve ses réglages déjà enregistrés. */
  readonly fresh: boolean

  /** first commence par la page de départ. Une liste d’URL la suit. */
  constructor(path: string, settings: Settings, first: Job[]) {
    if (!existsSync(path)) closeSync(openSync(path, 'wx', 0o600))
    if (!lstatSync(path).isFile()) invalid()
    this.db = new DatabaseSync(path)
    try {
      const sessionExists = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session'").get()
      if (!sessionExists && this.db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) invalid()
      this.fresh = !sessionExists
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000')
      const json = JSON.stringify(settings)
      this.transaction(() => {
        if (!sessionExists) {
          this.db.exec(`
            CREATE TABLE session (
              id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL, version TEXT NOT NULL,
              total INTEGER NOT NULL DEFAULT 0, reasons TEXT NOT NULL DEFAULT '[]',
              started TEXT, finished TEXT
            );
            CREATE TABLE sitemap (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
            CREATE TABLE queue (
              id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, depth INTEGER NOT NULL, page TEXT
            );
          `)
          this.db
            .prepare('INSERT INTO session(id,settings,version,started) VALUES(1,?,?,?)')
            .run(json, rulesVersion, new Date().toISOString())
          const insert = this.db.prepare('INSERT INTO queue(url,depth) VALUES(?,?)')
          for (const job of first) insert.run(job.url, job.depth)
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
    const row = this.db.prepare('SELECT * FROM session WHERE id=1').get()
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
      const page: Page = JSON.parse(job.page)
      if (
        page.url !== url ||
        page.depth !== depth ||
        !Array.isArray(page.links) ||
        !page.links.every(trusted) ||
        !validSignals({ ...page }, page.links.length)
      )
        invalid()
      bytes += Buffer.byteLength(job.page) - (page.prose?.length ?? 0)
      if (bytes > pageBudget) invalid()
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
      // Une version plus ancienne ne le notait pas.
      started: row.started as string | undefined,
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
    if (this.db.isOpen) this.db.close()
  }
}
