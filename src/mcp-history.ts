import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fromList, History } from './history.ts'
import { closest } from './reference.ts'
import { isCrawl } from './snapshot.ts'
import { triagePath } from './triage-store.ts'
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
  /** La visite n’a lu qu’une liste d’adresses. */
  list?: true
  /** Serveur exploré à la place du site en ligne. */
  server?: string
  /** Agent qui a demandé la visite. Absent pour celles de la personne. */
  agent?: string
  app: App
}
const store = (home: string, app: App) =>
  join(home, 'Library', 'Application Support', folders[app], 'sillage.sqlite')

/** Fichiers du tri, d’abord celui de l’application qui garde cet audit. Une visite d’agent va dans Native. */
export function sortedBeside(id = '', home = homedir()) {
  const apps: App[] = id.startsWith('classic-') ? ['classic', 'native'] : ['native', 'classic']
  return apps.map((app) => triagePath(store(home, app)))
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

// Audits et ce que l’historique en sait. Les bases 0.1 n’ont pas de métadonnées. Le serveur et l’agent
// n’y figurent qu’à partir du premier audit concerné. visited est le serveur qu’un agent a exploré.
function known(db: DatabaseSync) {
  const columns = db.prepare("SELECT name FROM pragma_table_info('audit_metadata')").all()
  const has = (name: string) => columns.some((column) => column.name === name)
  const read = (name: string) => (has(name) ? name : 'NULL AS ' + name)
  const fields = ['url_limit', 'truncated', 'server', 'agent'].map(read).join(', ')
  const join = columns.length ? 'LEFT JOIN audit_metadata ON audit_id = audits.id' : ''
  return `(SELECT *, CASE WHEN agent IS NOT NULL AND server IS NOT NULL
      THEN json_extract(snapshot, '$.server') END AS visited
    FROM (SELECT audits.*, ${fields} FROM audits ${join}))`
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

/**
 * Ajoute la visite d’un agent à l’historique de Sillage Native, même si l’application est ouverte ou
 * n’a jamais servi. Celui de Sillage classique n’est jamais modifié.
 */
export function saveVisit(crawl: Crawl, home = homedir()) {
  const path = store(home, 'native')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  // SQLite créerait un fichier lisible par les autres comptes du Mac.
  closeSync(openSync(path, 'a', 0o600))
  const history = new History(path)
  try {
    return 'native-' + history.save(crawl)
  } finally {
    history.close()
  }
}

type Origin = Pick<Crawl, 'agent' | 'server'>

/**
 * Audits enregistrés d’une seule origine, dans les deux applications. Aucune écriture. Ceux que readable
 * refuse passent pour absents.
 */
export function savedHistory(
  origin: string,
  home = homedir(),
  readable: (audit: Origin) => boolean = () => true,
) {
  const root = origin + '/'
  const stores = (Object.keys(folders) as App[])
    .map((app) => ({ app, path: store(home, app) }))
    .filter(({ path }) => existsSync(path))
  type Row = Record<string, unknown>
  const shown = ({ agent, visited }: Row) =>
    !visited || readable({ agent: String(agent), server: JSON.parse(String(visited)) })

  /** notice nomme l’application dont l’historique n’a pas pu être lu. */
  function list(): { audits: SavedAudit[]; notice?: string } {
    const audits = new Map<string, SavedAudit>()
    const failed: App[] = []
    for (const { app, path } of stores) {
      try {
        const rows = readOnly(path, (db) =>
          db
            .prepare(
              `SELECT id, seed, created, total, url_limit, truncated, server, agent, visited
               FROM ${known(db)}
               WHERE substr(seed, 1, length(?1)) = ?1 ORDER BY created DESC, id DESC LIMIT 500`,
            )
            .all(root),
        )
        for (const row of rows.filter(shown)) {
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
            ...(row.truncated === fromList ? { list: true } : {}),
            ...(row.server ? { server: String(row.server) } : {}),
            ...(row.agent ? { agent: String(row.agent) } : {}),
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

  function take(db: DatabaseSync, id: number) {
    const crawl = load(db, id, root)
    if (!readable(crawl)) throw new Error()
    return crawl
  }

  function locate(id: string) {
    const [, app, n] = /^(native|classic)-([1-9]\d{0,15})$/.exec(id) ?? []
    const store = stores.find((s) => s.app === app)
    if (!store) throw new Error('Audit introuvable. Reprends un identifiant de list_audits.')
    return { path: store.path, n: Number(n) }
  }
  function read(id: string) {
    const { path, n } = locate(id)
    try {
      return readOnly(path, (db) => take(db, n))
    } catch {
      throw new Error('Audit introuvable. Reprends un identifiant de list_audits.')
    }
  }
  function open(id: string, beforeId?: string) {
    const current = read(id)
    if (beforeId) return { current, before: read(beforeId) }
    const { path, n } = locate(id)
    return { current, before: previous(path, current, n) }
  }

  // La référence automatique est choisie comme dans l’application. Voir pickReference.
  function previous(path: string, current: Crawl, n = Number.MAX_SAFE_INTEGER) {
    try {
      return readOnly(path, (db) => {
        const rows = db
          .prepare(
            `SELECT id, agent, visited FROM ${known(db)}
             WHERE seed = ?1 AND (created < ?2 OR (created = ?2 AND id < ?3))
               AND COALESCE(json_extract(snapshot, '$.javascript'), 0) = ?4
               AND COALESCE(json_extract(snapshot, '$.mobile'), 0) = ?7
               AND (server IS NULL OR server = ?5)
             ORDER BY server IS NOT NULL, total * 2 < ?6 OR truncated IS ${fromList},
               created DESC, id DESC`,
          )
          .all(
            current.seed,
            current.created ?? '',
            n,
            Number(!!current.javascript),
            current.server?.origin ?? null,
            current.pages.length,
            Number(!!current.mobile),
          )
        const row = rows.find(shown)
        return row ? take(db, Number(row.id)) : undefined
      })
    } catch {
      // Un ancien audit illisible ne doit pas empêcher d’ouvrir celui qui est demandé.
    }
  }

  /** Meilleure référence enregistrée pour un crawl qui vient de finir. */
  function reference(current: Crawl) {
    const found = stores.flatMap(({ path }) => previous(path, current) ?? [])
    found.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''))
    return closest(current, found)
  }
  return { list, open, read, reference }
}
