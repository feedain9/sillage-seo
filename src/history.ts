import { DatabaseSync } from 'node:sqlite'
import { agentVisits } from './agents.ts'
import { latest, type Mode } from './reference.ts'
import { narrowed } from './scope.ts'
import type { Crawl } from './types.ts'

export type Entry = {
  id: number
  seed: string
  created: string
  total: number
  /** Origine du serveur exploré à la place du site en ligne. */
  server?: string
  /** Agent qui a demandé la visite. */
  agent?: string
  /** La visite n’a pas lu tout le site, parce qu’elle s’est arrêtée ou parce qu’on le lui a demandé. */
  partial?: true
  /** Elle n’a lu qu’une liste d’adresses, sans suivre leurs liens. */
  list?: true
}
/** Audit lu avec ses scripts ou en version mobile. */
export type Reading = Mode & { id: number }
/** Valeur de truncated pour une visite d’après une liste. Une version antérieure la lit comme partielle. */
export const fromList = 2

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

  /** 2 au départ, 3 dès qu’un audit porte sur un serveur, 4 dès qu’un audit vient d’un agent. */
  private get version() {
    return Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
  }

  private migrate() {
    const { version } = this
    if (version > 4) throw new Error('Cet historique nécessite une version plus récente de Sillage.')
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

  // Chaque colonne arrive avec le premier audit qui en a besoin, toujours dans cet ordre. Les autres
  // historiques restent lisibles par une version antérieure de Sillage.
  private tag(id: number, column: 'server' | 'agent', value: string) {
    const add = (name: string, version: number) =>
      this.db.exec(
        `ALTER TABLE audit_metadata ADD COLUMN ${name} TEXT; PRAGMA user_version = ${version}`,
      )
    if (this.version < 3) add('server', 3)
    if (column === 'agent' && this.version < 4) add('agent', 4)
    this.db.prepare(`UPDATE audit_metadata SET ${column} = ? WHERE audit_id = ?`).run(value, id)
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
      crawl.scope?.list === undefined ? Number(crawl.truncated || narrowed(crawl)) : fromList,
      crawl.reasons === undefined ? null : JSON.stringify(crawl.reasons),
    )
    if (crawl.server) this.tag(id, 'server', crawl.server.origin)
    if (crawl.agent) this.tag(id, 'agent', crawl.agent)
    // Les liens font les quatre cinquièmes du poids d’un audit et aucun écran ne lit cette table.
    // Un agent peut relancer une visite à chaque correction. Les siennes s’en passent.
    if (crawl.agent) return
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
      if (crawl.agent) this.forget(crawl)
      return id
    })
  }

  // Seules les plus anciennes visites d’agents s’effacent. Celles de la personne restent toujours. Un site
  // encore présent garde aussi l’audit sur lequel Sillage l’ouvre et le plus parlant de ceux des agents.
  // Vingt petites vérifications suffiraient sinon à les chasser.
  private forget(crawl: Crawl) {
    const site = ({ seed }: { seed: string }) => new URL(seed).origin
    const rows = this.db.prepare(`
      SELECT id, seed, total, truncated AS partial, truncated = ${fromList} AS list, server, agent
      FROM audits JOIN audit_metadata ON audit_id = id ORDER BY created DESC, id DESC
    `)
    const visits = rows.all() as unknown as Entry[]
    const alike = visits.filter(
      ({ agent, server, seed }) =>
        agent && (crawl.server ? server : !server && site({ seed }) === site(crawl)),
    )
    const recent = alike.slice(0, agentVisits)
    const best = [...new Set(recent.map(site))].flatMap((origin) =>
      [visits, alike].map((list) => latest(list.filter((visit) => site(visit) === origin))),
    )
    for (const visit of alike.slice(agentVisits)) if (!best.includes(visit)) this.remove(visit.id)
  }

  private get server() {
    return this.version < 3 ? 'NULL' : 'server'
  }

  list(): Entry[] {
    const rows = this.db.prepare(`
      SELECT id, seed, created, total, truncated, ${this.server} AS server,
        ${this.version < 4 ? 'NULL' : 'agent'} AS agent
      FROM audits LEFT JOIN audit_metadata ON audit_id = audits.id ORDER BY id DESC
    `)
    const entries = rows.all().map(({ server, agent, truncated, ...entry }) => ({
      ...entry,
      ...(server ? { server } : {}),
      ...(agent ? { agent } : {}),
      ...(truncated ? { partial: true } : {}),
      ...(truncated === fromList ? { list: true } : {}),
    }))
    return entries as unknown as Entry[]
  }

  /**
   * Audits de cette adresse lus avec leurs scripts ou en version mobile. Le savoir demande de lire les
   * captures, donc list() ne le dit pas.
   */
  modes(seed: string): Reading[] {
    const rows = this.db.prepare(`
      SELECT id, json_extract(snapshot, '$.javascript') AS javascript,
        json_extract(snapshot, '$.mobile') AS mobile
      FROM audits WHERE seed = ? AND (javascript OR mobile) ORDER BY id
    `)
    return rows.all(seed).map(({ id, javascript, mobile }) => ({
      id: Number(id),
      ...(javascript ? { javascript: true } : {}),
      ...(mobile ? { mobile: true } : {}),
    }))
  }

  /** Audit auquel comparer une visite de total pages. Même choix que pickReference. */
  baseline(
    seed: string,
    { javascript, mobile }: Mode,
    before = Number.MAX_SAFE_INTEGER,
    server: string | null = null,
    total = 0,
  ): number | undefined {
    const row = this.db
      .prepare(
        `
      SELECT id, ${this.server} AS server FROM audits
      LEFT JOIN audit_metadata ON audit_id = audits.id
      WHERE id < ? AND seed = ? AND COALESCE(json_extract(snapshot, '$.javascript'), 0) = ?
      AND COALESCE(json_extract(snapshot, '$.mobile'), 0) = ?
      AND (server IS NULL OR server = ?)
      ORDER BY server IS NOT NULL, total * 2 < ? OR truncated IS ${fromList}, id DESC LIMIT 1
    `,
      )
      .get(before, seed, Number(!!javascript), Number(!!mobile), server, total)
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
