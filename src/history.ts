import { DatabaseSync } from 'node:sqlite'
import type { Crawl } from './types.ts'

export type Entry = {
  id: number
  seed: string
  created: string
  total: number
  /** Origine du serveur exploré à la place du site en ligne. */
  server?: string
}

export class History {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
    try {
      this.db.exec('PRAGMA busy_timeout = 5000')
      this.transaction(() => this.migrate())
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 3 dès qu’un audit porte sur un serveur. Une version antérieure de Sillage s’arrête à 2. */
  private get version() {
    return Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
  }

  private migrate() {
    const { version } = this
    if (version > 3) throw new Error('Cet historique nécessite une version plus récente de Sillage.')
    // Keep the 0.1 snapshots and their original identifiers byte-for-byte.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS audits (
        id INTEGER PRIMARY KEY AUTOINCREMENT, seed TEXT NOT NULL, created TEXT NOT NULL,
        total INTEGER NOT NULL, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_metadata (
        audit_id INTEGER PRIMARY KEY REFERENCES audits(id) ON DELETE CASCADE,
        rules_version TEXT NOT NULL, url_limit INTEGER, truncated INTEGER NOT NULL,
        reasons TEXT);
      CREATE TABLE IF NOT EXISTS audit_links (
        audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
        source TEXT NOT NULL, target TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('navigation', 'redirect')),
        PRIMARY KEY (audit_id, source, target, kind)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS links_by_target ON audit_links(audit_id, target, kind);
    `)
    // Backfill only missing indexes, including entries saved later by 0.1.
    const missing = this.db.prepare(`
      SELECT id FROM audits
      WHERE NOT EXISTS (SELECT 1 FROM audit_metadata WHERE audit_id = audits.id)
    `)
    // Finish querying the index before modifying it, without loading every snapshot at once.
    const snapshot = this.db.prepare('SELECT snapshot FROM audits WHERE id = ?')
    for (const row of missing.all()) {
      const data = snapshot.get(row.id)
      this.index(Number(row.id), JSON.parse(data?.snapshot as string))
    }
    if (version < 2) this.db.exec('PRAGMA user_version = 2')
  }

  // La colonne arrive avec le premier audit qui en a besoin. Les autres historiques restent
  // lisibles par une version antérieure, qui prendrait sinon ce serveur pour le site en ligne.
  private tag(id: number, server: string) {
    if (this.version < 3)
      this.db.exec('ALTER TABLE audit_metadata ADD COLUMN server TEXT; PRAGMA user_version = 3')
    this.db.prepare('UPDATE audit_metadata SET server = ? WHERE audit_id = ?').run(server, id)
  }

  private index(id: number, crawl: Crawl) {
    const meta = this.db.prepare(`
      INSERT INTO audit_metadata(audit_id,rules_version,url_limit,truncated,reasons)
      VALUES(?,?,?,?,?)
    `)
    meta.run(
      id,
      crawl.rulesVersion ?? '0.1',
      crawl.limit ?? null,
      Number(crawl.truncated),
      crawl.reasons === undefined ? null : JSON.stringify(crawl.reasons),
    )
    if (crawl.server) this.tag(id, crawl.server.origin)
    const link = this.db.prepare(`
      INSERT INTO audit_links(audit_id,source,target,kind) VALUES(?,?,?,?)
      ON CONFLICT DO NOTHING
    `)
    for (const page of crawl.pages) {
      for (const url of page.links) link.run(id, page.url, url, 'navigation')
      if (page.redirect) link.run(id, page.url, page.redirect, 'redirect')
    }
  }

  // An interrupted process can replay an already archived checkpoint.
  archive(crawl: Crawl) {
    return this.save(crawl, true)
  }

  save(crawl: Crawl, fromCheckpoint = false) {
    const snapshot = JSON.stringify(crawl)
    return this.transaction(() => {
      if (fromCheckpoint && crawl.created) {
        const row = this.db
          .prepare('SELECT id FROM audits WHERE seed=? AND created=? AND snapshot=? LIMIT 1')
          .get(crawl.seed, crawl.created, snapshot)
        if (row) return Number(row.id)
      }
      const insert = this.db.prepare('INSERT INTO audits(seed,created,total,snapshot) VALUES(?,?,?,?)')
      const created = crawl.created ?? new Date().toISOString()
      const id = Number(insert.run(crawl.seed, created, crawl.pages.length, snapshot).lastInsertRowid)
      this.index(id, crawl)
      return id
    })
  }

  private get server() {
    return this.version < 3 ? 'NULL' : 'server'
  }

  list(): Entry[] {
    const rows = this.db.prepare(`
      SELECT id, seed, created, total, ${this.server} AS server FROM audits
      LEFT JOIN audit_metadata ON audit_id = audits.id ORDER BY id DESC
    `)
    return rows.all().map(({ server, ...entry }) => (server ? { ...entry, server } : entry) as Entry)
  }

  /** Dernier audit du site en ligne. À défaut, l’audit précédent du même serveur. */
  baseline(
    seed: string,
    javascript: boolean,
    before = Number.MAX_SAFE_INTEGER,
    server: string | null = null,
  ): number | undefined {
    const row = this.db
      .prepare(
        `
      SELECT id, ${this.server} AS server FROM audits
      LEFT JOIN audit_metadata ON audit_id = audits.id
      WHERE id < ? AND seed = ? AND COALESCE(json_extract(snapshot, '$.javascript'), 0) = ?
      AND (server IS NULL OR server = ?)
      ORDER BY server IS NOT NULL, id DESC LIMIT 1
    `,
      )
      .get(before, seed, Number(javascript), server)
    return row ? Number(row.id) : undefined
  }

  private load(id: number) {
    const statement = this.db.prepare(`
      SELECT snapshot, created, rules_version FROM audits
      LEFT JOIN audit_metadata ON audit_id = audits.id WHERE audits.id = ?
    `)
    const row = statement.get(id)
    if (!row) throw new Error('Cet audit est introuvable.')
    return {
      data: JSON.parse(row.snapshot as string) as Crawl,
      created: row.created as string,
      rulesVersion: String(row.rules_version ?? '0.1'),
    }
  }

  get(id: number): Crawl {
    return this.load(id).data
  }

  // Version 0.1 stored dates only in SQLite. Unknown budgets and reasons remain absent.
  read(id: number): Crawl {
    const { data, created, rulesVersion } = this.load(id)
    return { ...data, created: data.created ?? created, rulesVersion }
  }

  remove(id: number) {
    this.db.prepare('DELETE FROM audits WHERE id=?').run(id)
  }

  close() {
    this.db.close()
  }
}
