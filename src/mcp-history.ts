import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isCrawl } from './snapshot.ts'
import type { Crawl } from './types.ts'

const folders = { native: 'org.sillage.native', classic: 'Sillage' } as const
const names = { native: 'Sillage Native', classic: 'Sillage' }
type App = keyof typeof folders
export type SavedAudit = {
  id: string
  created: string
  seed: string
  pages: number
  limit: number | null
  truncated: boolean | null
  /** Serveur exploré à la place du site en ligne. */
  server?: string
  app: App
}

// Ne pas ouvrir History ici. Son constructeur migre les anciennes bases.
function readOnly<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; PRAGMA busy_timeout = 2000; BEGIN')
    return work(db)
  } finally {
    db.close()
  }
}

// Les bases 0.1 n’ont pas de métadonnées. Le serveur n’y figure qu’à partir du premier concerné.
function metadata(db: DatabaseSync) {
  const columns = db.prepare("SELECT name FROM pragma_table_info('audit_metadata')").all()
  const has = (name: string) => columns.some((column) => column.name === name)
  const read = (name: string) => (has(name) ? name : 'NULL AS ' + name)
  return {
    fields: ['url_limit', 'truncated', 'server'].map(read).join(', '),
    join: columns.length ? 'LEFT JOIN audit_metadata ON audit_id = audits.id' : '',
  }
}

// Avec root, un audit d’un autre site est traité comme absent, sans lire sa capture.
function load(db: DatabaseSync, id: number, root = ''): Crawl {
  const sql =
    'SELECT snapshot, created FROM audits WHERE id = ? AND length(CAST(snapshot AS BLOB)) <= ?'
  const limit = 128 * 1024 * 1024
  const row = root
    ? db.prepare(sql + ' AND substr(seed, 1, length(?)) = ?').get(id, limit, root, root)
    : db.prepare(sql).get(id, limit)
  if (!row || typeof row.snapshot !== 'string') throw new Error()
  const data = JSON.parse(row.snapshot)
  data.created ??= row.created
  data.rulesVersion ??= '0.1'
  if (!isCrawl(data) || !data.seed.startsWith(root)) throw new Error()
  return data
}

/** Sélection explicite au démarrage. Les identifiants et le fichier viennent de la personne. */
export function readHistory(path: string, id: number, beforeId?: number) {
  try {
    return readOnly(path, (db) => ({
      current: load(db, id),
      before: beforeId ? load(db, beforeId) : undefined,
    }))
  } catch {
    throw new Error(
      'Impossible de lire la sélection. Vérifie le fichier SQLite et les identifiants des audits.',
    )
  }
}

/** Audits enregistrés d’une seule origine, dans les deux applications. Aucune écriture. */
export function savedHistory(origin: string, home = homedir()) {
  const root = origin + '/'
  const stores = (Object.keys(folders) as App[])
    .map((app) => ({
      app,
      path: join(home, 'Library', 'Application Support', folders[app], 'sillage.sqlite'),
    }))
    .filter(({ path }) => existsSync(path))

  /** notice nomme l’application dont l’historique n’a pas pu être lu. */
  function list(): { audits: SavedAudit[]; notice?: string } {
    const audits = new Map<string, SavedAudit>()
    const failed: App[] = []
    for (const { app, path } of stores) {
      try {
        const rows = readOnly(path, (db) => {
          const { fields, join } = metadata(db)
          return db
            .prepare(
              `SELECT id, seed, created, total, ${fields} FROM audits ${join}
               WHERE substr(seed, 1, length(?1)) = ?1 ORDER BY created DESC, id DESC LIMIT 500`,
            )
            .all(root)
        })
        for (const row of rows) {
          // Un audit importé dans Sillage Native existe dans les deux bases.
          const key = JSON.stringify([row.seed, row.created, row.total, row.server])
          if (audits.has(key)) continue
          audits.set(key, {
            id: app + '-' + row.id,
            created: String(row.created),
            seed: String(row.seed),
            pages: Number(row.total),
            limit: row.url_limit === null ? null : Number(row.url_limit),
            truncated: row.truncated === null ? null : !!row.truncated,
            ...(row.server ? { server: String(row.server) } : {}),
            app,
          })
        }
      } catch {
        failed.push(app)
      }
    }
    if (failed.length && failed.length === stores.length)
      throw new Error('Historique de Sillage occupé ou illisible. Réessaie dans quelques secondes.')
    return {
      audits: [...audits.values()].sort((a, b) => b.created.localeCompare(a.created)),
      ...(failed.length
        ? {
            notice: `Historique de ${names[failed[0]]} occupé ou illisible. Ses audits manquent dans list_audits.`,
          }
        : {}),
    }
  }

  function open(id: string, beforeId?: string) {
    const locate = (value: string) => {
      const [, app, n] = /^(native|classic)-([1-9]\d{0,15})$/.exec(value) ?? []
      const store = stores.find((s) => s.app === app)
      if (!store) throw new Error('Audit introuvable. Reprends un identifiant de list_audits.')
      return { path: store.path, n: Number(n) }
    }
    const read = (value: string) => {
      const { path, n } = locate(value)
      try {
        return readOnly(path, (db) => load(db, n, root))
      } catch {
        throw new Error('Audit introuvable. Reprends un identifiant de list_audits.')
      }
    }
    const current = read(id)
    if (beforeId) return { current, before: read(beforeId) }
    const { path, n } = locate(id)
    return { current, before: previous(path, current, n) }
  }

  // La référence automatique suit les mêmes règles que l’application. Le site en ligne passe
  // avant tout. À défaut, un serveur se compare à son propre audit précédent.
  function previous(path: string, current: Crawl, n = Number.MAX_SAFE_INTEGER) {
    try {
      return readOnly(path, (db) => {
        const { fields, join } = metadata(db)
        const row = db
          .prepare(
            `SELECT id FROM (SELECT id, seed, created, snapshot, ${fields} FROM audits ${join})
             WHERE seed = ?1 AND (created < ?2 OR (created = ?2 AND id < ?3))
               AND COALESCE(json_extract(snapshot, '$.javascript'), 0) = ?4
               AND (server IS NULL OR server = ?5)
             ORDER BY server IS NOT NULL, created DESC, id DESC LIMIT 1`,
          )
          .get(
            current.seed,
            current.created ?? '',
            n,
            Number(!!current.javascript),
            current.server?.origin ?? null,
          )
        return row ? load(db, Number(row.id), root) : undefined
      })
    } catch {
      // Un ancien audit illisible ne doit pas empêcher d’ouvrir celui qui est demandé.
    }
  }

  /** Meilleure référence enregistrée pour un crawl qui vient de finir. */
  function reference(current: Crawl) {
    const found = stores.flatMap(({ path }) => previous(path, current) ?? [])
    const online = (crawl: Crawl) => Number(!crawl.server)
    return found.sort(
      (a, b) => online(b) - online(a) || (b.created ?? '').localeCompare(a.created ?? ''),
    )[0]
  }
  return { list, open, reference }
}
