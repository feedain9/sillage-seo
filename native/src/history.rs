//! Schema shared with src/history.ts. Electron imports never run a migration.
use crate::scope;
use crate::server::Server;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::time::Duration;
use url::Url;

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Cet historique Sillage est invalide ou incomplet.";
const MISSING: &str = "Cet audit est introuvable.";
const INACCESSIBLE: &str = "Impossible d’accéder au fichier d’historique de Sillage.";
const VERSION: &str = "Cet historique nécessite une version plus récente de Sillage.";
const MAX_SNAPSHOT: usize = 128 * 1024 * 1024;

const SCHEMA: &str = "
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
    PRAGMA user_version=2;";
// Chaque colonne arrive avec le premier audit qui en a besoin, toujours dans cet ordre. Les autres
// historiques restent lisibles par une version antérieure de Sillage.
const COLUMNS: [(&str, i64); 2] = [("server", 3), ("agent", 4)];
/// Valeur de truncated pour une visite d’après une liste, comme dans src/history.ts.
const FROM_LIST: i64 = 2;

fn database_error(error: rusqlite::Error) -> String {
    use rusqlite::ErrorCode::*;
    match error.sqlite_error_code() {
        Some(DatabaseBusy | DatabaseLocked) => {
            "Historique occupé. Réessaie dans quelques secondes."
        }
        Some(DiskFull) => "Espace disque insuffisant pour enregistrer l’audit.",
        Some(NotADatabase | DatabaseCorrupt) => INVALID,
        _ => INACCESSIBLE,
    }
    .into()
}

pub(crate) fn open(path: &Path, import: bool) -> Result<Connection> {
    if !import {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        if let Err(e) = options.open(path) {
            if e.kind() != ErrorKind::AlreadyExists {
                return Err(INACCESSIBLE.into());
            }
        }
    }
    let file = fs::symlink_metadata(path).map_err(|_| INACCESSIBLE)?;
    if !file.is_file() {
        return Err(INVALID.into());
    }
    #[cfg(unix)]
    if file.nlink() != 1 {
        return Err(INVALID.into());
    }
    // macOS may alias the temporary directory (/var -> /private/var).
    // Resolve only the directory. SQLite must still see and reject a replaced symlink.
    let path = std::path::absolute(path).map_err(|_| INACCESSIBLE)?;
    let path = path
        .parent()
        .ok_or(INACCESSIBLE)?
        .canonicalize()
        .map_err(|_| INACCESSIBLE)?
        .join(path.file_name().ok_or(INACCESSIBLE)?);
    let access = if import {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    };
    let db = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(database_error)?;
    db.busy_timeout(Duration::from_secs(5))
        .map_err(database_error)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;")
        .map_err(database_error)?;
    if import {
        db.execute_batch("PRAGMA query_only=ON;")
            .map_err(database_error)?;
    }
    Ok(db)
}

fn version(db: &Connection) -> Result<i64> {
    db.query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(database_error)
}

// Refuse other SQLite documents (including the crawl queue) before creating any objects.
fn schema(db: &Connection, import: bool) -> Result<i64> {
    let version = version(db)?;
    if version > 4 {
        return Err(VERSION.into());
    }
    let mut objects = db
        .prepare(
            "SELECT type, name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name",
        )
        .map_err(database_error)?;
    let names = objects
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(database_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(database_error)?;
    if names.is_empty() && version == 0 && !import {
        return Ok(0);
    }
    let mut tables = 0;
    for (kind, name) in names {
        let expected = match (kind.as_str(), name.as_str()) {
            ("table", "audits") => "id:1,seed:0,created:0,total:0,snapshot:0",
            ("table", "audit_metadata") if version == 2 => {
                "audit_id:1,rules_version:0,url_limit:0,truncated:0,reasons:0"
            }
            ("table", "audit_metadata") if version == 3 => {
                "audit_id:1,rules_version:0,url_limit:0,truncated:0,reasons:0,server:0"
            }
            ("table", "audit_metadata") if version == 4 => {
                "audit_id:1,rules_version:0,url_limit:0,truncated:0,reasons:0,server:0,agent:0"
            }
            ("table", "audit_links") if version > 1 => "audit_id:1,source:2,target:3,kind:4",
            ("index", "links_by_target") if version > 1 => continue,
            _ => return Err(INVALID.into()),
        };
        let columns: String = db
            .query_row(
                "SELECT group_concat(name || ':' || pk, ',') FROM (
                     SELECT name, pk FROM pragma_table_xinfo(?) ORDER BY cid
                 )",
                [&name],
                |r| r.get(0),
            )
            .map_err(database_error)?;
        if columns != expected {
            return Err(INVALID.into());
        }
        if name != "audits" {
            let cascade = r#"SELECT COUNT(*) FROM pragma_foreign_key_list(?)
                WHERE "table"='audits' AND "from"='audit_id' AND "to"='id' AND on_delete='CASCADE'"#;
            if db
                .query_row(cascade, [&name], |r| r.get::<_, i64>(0))
                .map_err(database_error)?
                != 1
            {
                return Err(INVALID.into());
            }
        }
        tables += 1;
    }
    if !matches!((version, tables), (0 | 1, 1) | (2..=4, 3)) {
        return Err(INVALID.into());
    }
    Ok(version)
}

fn local<T>(path: &Path, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let mut conn = open(path, false)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let version = schema(&tx, false)?;
    #[cfg(unix)]
    if fs::symlink_metadata(path).map_err(|_| INACCESSIBLE)?.mode() & 0o777 != 0o600 {
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|_| INACCESSIBLE)?;
    }
    if version < 2 {
        tx.execute_batch(SCHEMA).map_err(database_error)?;
    }
    // 0.1 can append new rows even after an upgrade. Never rewrite a snapshot.
    let sql = "SELECT id FROM audits
               WHERE NOT EXISTS (SELECT 1 FROM audit_metadata WHERE audit_id=audits.id)";
    let mut missing = tx.prepare(sql).map_err(database_error)?;
    let ids = missing
        .query_map([], |r| r.get::<_, i64>(0))
        .map_err(database_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(database_error)?;
    drop(missing);
    for id in ids {
        let data = load(&tx, id, true)?;
        index(&tx, id, &data)?;
    }
    let result = op(&tx)?;
    tx.commit().map_err(database_error)?;
    Ok(result)
}

fn web_url(value: &str) -> Option<Url> {
    if value.len() > 4096 {
        return None;
    }
    let url = Url::parse(value).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

/// Serveur exploré à la place du site en ligne. Son absence désigne le site lui-même.
fn valid_server(value: &Value) -> bool {
    let origin = |server: &Server| {
        let url = web_url(&server.origin)?;
        (url.origin().ascii_serialization() == server.origin).then_some(())
    };
    Server::deserialize(value).is_ok_and(|server| origin(&server).is_some())
        && value.get("declared").is_none_or(|v| v == true)
}

/// Agent qui a demandé la visite. Même règle que validAgent dans src/agents.ts.
fn valid_agent(value: &Value) -> bool {
    value.as_str().is_some_and(|name| {
        (1..=64).contains(&name.encode_utf16().count()) && !name.contains(char::is_control)
    })
}

// Ensure untrusted imports can be consumed by the page table, filters and link graph.
fn validate(data: &Value) -> Result<(&str, &[Value])> {
    let seed = data["seed"].as_str().ok_or(INVALID)?;
    let pages = data["pages"].as_array().ok_or(INVALID)?;
    if !(1..=10_000).contains(&pages.len())
        || !data["truncated"].is_boolean()
        || data.get("limit").is_some_and(|v| {
            !v.as_u64()
                .is_some_and(|n| (pages.len() as u64..=10_000).contains(&n))
        })
        || data.get("rulesVersion").is_some_and(|v| !v.is_string())
        || ["started", "created"]
            .iter()
            .any(|&at| data.get(at).is_some_and(|v| !v.is_string()))
        || data.get("javascript").is_some_and(|v| !v.is_boolean())
        || data.get("mobile").is_some_and(|v| v != true)
        || data.get("scope").is_some_and(|v| !scope::valid(v))
        || data.get("server").is_some_and(|v| !valid_server(v))
        || data.get("agent").is_some_and(|v| !valid_agent(v))
        || data
            .get("reasons")
            .is_some_and(|v| !v.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
    {
        return Err(INVALID.into());
    }
    let home = web_url(seed).ok_or(INVALID)?;
    let root = format!("{}/", home.origin().ascii_serialization());
    // Links from the crawler are already absolute and normalized. Include the
    // slash in the prefix comparison to distinguish example.org from example.org.evil.
    let internal = |value: &Value| {
        value
            .as_str()
            .is_some_and(|s| s.len() <= 4096 && s.starts_with(&root))
    };
    if let Some(xml) = data.get("sitemap") {
        if !internal(&xml["url"])
            || !xml["urls"]
                .as_array()
                .is_some_and(|a| a.len() <= 10_000 && a.iter().all(internal))
            || !xml["errors"]
                .as_array()
                .is_some_and(|a| a.iter().all(Value::is_string))
            || !matches!(xml["files"].as_u64(), Some(0..=25))
            || !xml["skipped"].is_u64()
        {
            return Err(INVALID.into());
        }
    }
    let mut seen = HashSet::with_capacity(pages.len());
    for page in pages {
        let address = page["url"].as_str().ok_or(INVALID)?;
        let status = page.get("status").ok_or(INVALID)?;
        if !internal(&page["url"])
            || !seen.insert(address)
            || !matches!(page["depth"].as_u64(), Some(0..=9999))
            || !(status.is_null() || matches!(status.as_u64(), Some(100..=999)))
            || !page["noindex"].is_boolean()
            || !["title", "description", "error", "contentType"]
                .iter()
                .all(|&k| page[k].is_string())
            || !["canonical", "redirect"].iter().all(|&k| {
                page[k]
                    .as_str()
                    .is_some_and(|s| s.is_empty() || web_url(s).is_some())
            })
            || !page["h1"]
                .as_array()
                .is_some_and(|a| a.len() <= 50 && a.iter().all(Value::is_string))
            || !page["links"].as_array().is_some_and(|a| {
                a.len() <= 1000
                    && a.iter().all(internal)
                    && crate::html::technical::valid(page, a.len())
            })
            || page.get("linksTruncated").is_some_and(|v| !v.is_boolean())
            || page.get("wordCount").is_some_and(|v| !v.is_u64())
            || page
                .get("contentHash")
                .is_some_and(|v| !v.as_str().is_some_and(|s| s.len() <= 128))
        {
            return Err(INVALID.into());
        }
    }
    if !seen.contains(seed) {
        return Err(INVALID.into());
    }
    Ok((seed, pages))
}

fn tag(db: &Connection, id: i64, column: &str, value: &str) -> Result<()> {
    for (name, added) in COLUMNS {
        if version(db)? < added {
            let add = format!(
                "ALTER TABLE audit_metadata ADD COLUMN {name} TEXT; PRAGMA user_version={added};"
            );
            db.execute_batch(&add).map_err(database_error)?;
        }
        if name == column {
            break;
        }
    }
    let update = format!("UPDATE audit_metadata SET {column}=? WHERE audit_id=?");
    db.execute(&update, params![value, id])
        .map_err(database_error)?;
    Ok(())
}

fn index(db: &Connection, id: i64, data: &Value) -> Result<()> {
    let metadata = "INSERT INTO audit_metadata(audit_id,rules_version,url_limit,truncated,reasons)
                    VALUES(?,?,?,?,?)";
    let partial = data["truncated"] == true || scope::narrowed(data);
    let listed = !data["scope"]["list"].is_null();
    db.execute(
        metadata,
        params![
            id,
            data["rulesVersion"].as_str().unwrap_or("0.1"),
            data["limit"].as_i64(),
            if listed { FROM_LIST } else { partial.into() },
            data.get("reasons").map(Value::to_string)
        ],
    )
    .map_err(database_error)?;
    if let Some(server) = data["server"]["origin"].as_str() {
        tag(db, id, "server", server)?;
    }
    // Les visites d’agents se passent des liens, comme dans src/history.ts.
    if let Some(agent) = data["agent"].as_str() {
        return tag(db, id, "agent", agent);
    }
    let insert = "INSERT INTO audit_links(audit_id,source,target,kind)
                  VALUES(?,?,?,?) ON CONFLICT DO NOTHING";
    let mut link = db.prepare(insert).map_err(database_error)?;
    for page in data["pages"].as_array().ok_or(INVALID)? {
        let source = page["url"].as_str().ok_or(INVALID)?;
        for target in page["links"].as_array().ok_or(INVALID)? {
            link.execute(params![
                id,
                source,
                target.as_str().ok_or(INVALID)?,
                "navigation"
            ])
            .map_err(database_error)?;
        }
        if let Some(target) = page["redirect"].as_str().filter(|s| !s.is_empty()) {
            link.execute(params![id, source, target, "redirect"])
                .map_err(database_error)?;
        }
    }
    Ok(())
}

pub fn archive(path: &Path, data: &Value) -> Result<i64> {
    let (seed, pages) = validate(data)?;
    let snapshot = data.to_string();
    if snapshot.len() > MAX_SNAPSHOT {
        return Err(INVALID.into());
    }
    let created = data["created"].as_str();
    local(path, |db| {
        let lookup = "SELECT id FROM audits
                      WHERE seed=? AND (? IS NULL OR created=?) AND snapshot=? LIMIT 1";
        let previous = db
            .query_row(lookup, params![seed, created, created, snapshot], |r| {
                r.get(0)
            })
            .optional()
            .map_err(database_error)?;
        if let Some(id) = previous {
            return Ok(id);
        }
        let insert = "INSERT INTO audits(seed,created,total,snapshot)
                      VALUES(?,COALESCE(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),?,?)";
        db.execute(insert, params![seed, created, pages.len() as i64, snapshot])
            .map_err(database_error)?;
        let id = db.last_insert_rowid();
        index(db, id, data)?;
        Ok(id)
    })
}

/// Audits et ce que l’historique en sait. Une colonne encore absente vaut NULL.
fn audits(db: &Connection) -> Result<String> {
    let version = version(db)?;
    if version < 2 {
        let none = "NULL AS truncated,NULL AS server,NULL AS agent";
        return Ok(format!("(SELECT *,{none} FROM audits)"));
    }
    let known = COLUMNS.map(|(name, added)| {
        let absent = if version < added { "NULL AS " } else { "" };
        format!("{absent}{name}")
    });
    Ok(format!(
        "(SELECT audits.*,truncated,{} FROM audits LEFT JOIN audit_metadata ON audit_id=id)",
        known.join(",")
    ))
}

fn entries(db: &Connection, import: bool) -> Result<Value> {
    // Preserve the source's ordering while importing. A late import in Native
    // gets a fresh id even when the crawl predates the existing local audits.
    let order = if import { "" } else { "created DESC," };
    let source = audits(db)?;
    let sql = format!(
        "SELECT id,seed,created,total,server,agent,COALESCE(truncated,0) FROM {source}
         ORDER BY {order}id DESC"
    );
    let mut statement = db.prepare(&sql).map_err(database_error)?;
    let rows = statement
        .query_map([], |r| {
            let mut entry = json!({
                "id": r.get::<_,i64>(0)?,
                "seed":r.get::<_,String>(1)?,
                "created":r.get::<_,String>(2)?,
                "total":r.get::<_,i64>(3)?,
            });
            for (column, name) in [(4, "server"), (5, "agent")] {
                if let Some(value) = r.get::<_, Option<String>>(column)? {
                    entry[name] = value.into();
                }
            }
            let truncated: i64 = r.get(6)?;
            for (on, name) in [
                (truncated != 0, "partial"),
                (truncated == FROM_LIST, "list"),
            ] {
                if on {
                    entry[name] = true.into();
                }
            }
            Ok(entry)
        })
        .map_err(database_error)?;
    let mut entries = Vec::new();
    for row in rows {
        let item = row.map_err(database_error)?;
        if !matches!(item["id"].as_i64(), Some(1..=9_007_199_254_740_991))
            || !matches!(item["total"].as_i64(), Some(1..=10_000))
            || item["seed"].as_str().and_then(web_url).is_none()
        {
            return Err(INVALID.into());
        }
        entries.push(item);
    }
    Ok(Value::Array(entries))
}

/// Un audit tel qu’il est enregistré, pas encore vérifié.
struct Saved {
    snapshot: String,
    created: String,
    rules: Option<String>,
    seed: String,
    total: i64,
}

fn find(db: &Connection, id: i64, legacy: bool) -> Result<Saved> {
    let sql = if legacy {
        "SELECT snapshot,created,NULL,seed,total FROM audits WHERE id=?"
    } else {
        "SELECT snapshot,created,rules_version,seed,total FROM audits LEFT JOIN audit_metadata ON audit_id=audits.id WHERE id=?"
    };
    let mut query = db.prepare(sql).map_err(database_error)?;
    let mut rows = query.query([id]).map_err(database_error)?;
    let row = rows.next().map_err(database_error)?.ok_or(MISSING)?;
    let raw = row
        .get_ref(0)
        .map_err(database_error)?
        .as_str()
        .map_err(|_| INVALID)?;
    if raw.len() > MAX_SNAPSHOT {
        return Err(INVALID.into());
    }
    Ok(Saved {
        snapshot: raw.to_owned(),
        created: row.get(1).map_err(database_error)?,
        rules: row.get(2).map_err(database_error)?,
        seed: row.get(3).map_err(database_error)?,
        total: row.get(4).map_err(database_error)?,
    })
}

fn parse(saved: Saved) -> Result<Value> {
    let mut data: Value = serde_json::from_str(&saved.snapshot).map_err(|_| INVALID)?;
    let (seed, pages) = validate(&data)?;
    if seed != saved.seed || pages.len() as i64 != saved.total {
        return Err(INVALID.into());
    }
    if data["created"].is_null() {
        data["created"] = saved.created.into();
    }
    if let Some(version) = saved.rules {
        data["rulesVersion"] = version.into();
    } else if data["rulesVersion"].is_null() {
        data["rulesVersion"] = json!("0.1");
    }
    Ok(data)
}

fn load(db: &Connection, id: i64, legacy: bool) -> Result<Value> {
    parse(find(db, id, legacy)?)
}

pub fn list(path: &Path) -> Result<Value> {
    local(path, |db| entries(db, false))
}

pub fn read(path: &Path, id: i64) -> Result<Value> {
    // La base est libre pendant la vérification, qui prend dix fois plus de temps que la lecture.
    parse(local(path, |db| find(db, id, false))?)
}

/// Façon de lire les pages. Deux audits ne se comparent que s’ils les ont lues de la même façon.
#[derive(Clone, Copy, Default)]
pub struct Mode {
    pub javascript: bool,
    pub mobile: bool,
}

impl Mode {
    /// `data` est un audit, ou les réglages d’une visite.
    pub fn of(data: &Value) -> Self {
        Self {
            javascript: data["javascript"] == true,
            mobile: data["mobile"] == true,
        }
    }
}

/// Audits de cette adresse lus avec leurs scripts ou en version mobile. Le savoir demande de lire les
/// captures, donc list ne le dit pas.
pub fn modes(path: &Path, seed: &str) -> Result<Value> {
    local(path, |db| {
        let sql = "SELECT id, COALESCE(json_extract(snapshot,'$.javascript'),0) AS javascript,
                       COALESCE(json_extract(snapshot,'$.mobile'),0) AS mobile
                   FROM audits WHERE seed=? AND (javascript OR mobile) ORDER BY id";
        let mut query = db.prepare(sql).map_err(database_error)?;
        let rows = query
            .query_map([seed], |r| {
                let mut reading = json!({ "id": r.get::<_, i64>(0)? });
                for (column, name) in [(1, "javascript"), (2, "mobile")] {
                    if r.get(column)? {
                        reading[name] = true.into();
                    }
                }
                Ok(reading)
            })
            .map_err(database_error)?;
        let readings = rows.collect::<rusqlite::Result<_>>();
        readings.map(Value::Array).map_err(database_error)
    })
}

/// Audits comparables à une visite.
pub struct Series {
    pub seed: String,
    pub mode: Mode,
    /// Serveur exploré à la place du site en ligne.
    pub server: Option<String>,
    /// Nombre de pages lues par la visite.
    pub total: i64,
}

impl Series {
    pub fn of(audit: &Value) -> Result<Self> {
        let field = |found: Option<&str>| found.map(String::from);
        Ok(Self {
            seed: field(audit["seed"].as_str()).ok_or(INVALID)?,
            mode: Mode::of(audit),
            server: field(audit["server"]["origin"].as_str()),
            total: audit["pages"].as_array().ok_or(INVALID)?.len() as i64,
        })
    }
}

/// Dernier audit du site en ligne. À défaut, l’audit précédent du même serveur. Un audit qui compte moins
/// de la moitié des pages, ou qui n’a lu qu’une liste, passe après les autres, comme dans
/// src/reference.ts.
pub fn baseline(path: &Path, series: &Series, before: i64) -> Result<Option<i64>> {
    local(path, |db| {
        let source = audits(db)?;
        let sql = format!(
            "SELECT id FROM {source} WHERE id < ? AND seed=?
             AND COALESCE(json_extract(snapshot,'$.javascript'),0)=?
             AND COALESCE(json_extract(snapshot,'$.mobile'),0)=?
             AND (server IS NULL OR server=?)
             ORDER BY server IS NOT NULL,total*2 < ? OR truncated IS {FROM_LIST},id DESC LIMIT 1"
        );
        let Series {
            seed,
            mode,
            server,
            total,
        } = series;
        db.query_row(
            &sql,
            params![before, seed, mode.javascript, mode.mobile, server, total],
            |r| r.get(0),
        )
        .optional()
        .map_err(database_error)
    })
}

/// Native uses visit time for chronology and the local id only to break ties.
pub fn previous(path: &Path, series: &Series, before: i64) -> Result<Option<i64>> {
    local(path, |db| {
        let source = audits(db)?;
        let sql = format!(
            "SELECT id FROM {source}
             WHERE seed=?2 AND (created,id) < (
                 SELECT created,id FROM audits WHERE id=?1 AND seed=?2
                 AND COALESCE(json_extract(snapshot,'$.javascript'),0)=?3
                 AND COALESCE(json_extract(snapshot,'$.mobile'),0)=?4
             )
             AND COALESCE(json_extract(snapshot,'$.javascript'),0)=?3
             AND COALESCE(json_extract(snapshot,'$.mobile'),0)=?4
             AND (server IS NULL OR server=?5)
             ORDER BY server IS NOT NULL,
             total*2 < ?6 OR truncated IS {FROM_LIST},created DESC,id DESC LIMIT 1"
        );
        let Series {
            seed,
            mode,
            server,
            total,
        } = series;
        db.query_row(
            &sql,
            params![before, seed, mode.javascript, mode.mobile, server, total],
            |r| r.get(0),
        )
        .optional()
        .map_err(database_error)
    })
}

pub fn remove(path: &Path, id: i64) -> Result<()> {
    local(path, |db| {
        db.execute("DELETE FROM audits WHERE id=?", [id])
            .map_err(database_error)?;
        Ok(())
    })
}

pub fn import_list(path: &Path) -> Result<Value> {
    if fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound) {
        return Ok(json!([]));
    }
    let mut db = open(path, true)?;
    let tx = db.transaction().map_err(database_error)?;
    schema(&tx, true)?;
    entries(&tx, true)
}

pub fn import_read(path: &Path, id: i64) -> Result<Value> {
    let mut db = open(path, true)?;
    let tx = db.transaction().map_err(database_error)?;
    let version = schema(&tx, true)?;
    load(&tx, id, version < 2)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "sillage-history-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Temp(dir)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const SEED: &str = "https://exemple.test/";
    fn online(seed: &str, javascript: bool) -> Series {
        let mode = Mode {
            javascript,
            mobile: false,
        };
        Series {
            seed: seed.into(),
            mode,
            server: None,
            total: 0,
        }
    }
    const DATE: &str = "2026-03-08T10:20:30.000Z";
    fn sample() -> Value {
        let target = format!("{SEED}ancien");
        let page = json!({"url": SEED, "links":[target,target], "redirect":"","title":"Accueil",
            "h1":["Accueil"], "description":"", "contentType":"text/html","canonical":"",
            "error":"","noindex":false,"depth":0,"status":200
        });
        let mut redirect = page.clone();
        redirect["url"] = json!(target);
        redirect["redirect"] = json!(format!("{SEED}nouveau"));
        redirect["status"] = json!(301);
        redirect["links"] = json!([]);
        json!({"seed": SEED, "truncated": true, "pages": [page,redirect]})
    }

    #[test]
    fn optional_technical_fields_are_validated_on_import() {
        let mut data = sample();
        assert!(validate(&data).is_ok());
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap();
        data["pages"][0]["technical"] = fixture["expected"].clone();
        assert!(validate(&data).is_ok());
        for (field, invalid) in [
            ("emptyAlt", json!(5)),
            ("missingDimensions", json!(-1)),
            ("lang", json!("<html>")),
            ("ogTitle", json!(1)),
            (
                "hreflang",
                json!([{"url":"https://demo:pass@exemple.test/", "lang":"fr"}]),
            ),
            ("hreflang", json!([{"url":SEED, "lang":"fr_FR"}])),
            (
                "hreflang",
                json!(vec![json!({"url": SEED, "lang":"fr"}); 33]),
            ),
        ] {
            let mut changed = data.clone();
            changed["pages"][0]["technical"][field] = invalid;
            assert!(validate(&changed).is_err());
        }
        let http = json!({"bytes": 2, "gzip": false, "charset": true, "nofollow": false,
            "hsts": true, "csp": false, "nosniff": true, "frame": false});
        let site = json!({"robots": 404, "invalid": 0, "sitemaps": 0});
        let changed = |key: &str, value: Value| {
            let mut data = data.clone();
            data["pages"][0][key] = value;
            validate(&data).is_ok()
        };
        let with = |base: &Value, key: &str, value: Value| {
            let mut copy = base.clone();
            copy[key] = value;
            copy
        };
        let nofollow = |positions| with(&fixture["expected"], "nofollowLinks", positions);
        for (key, value) in [
            ("http", http.clone()),
            ("http", with(&http, "ms", json!(12))),
            ("similarity", json!("")),
            ("similarity", json!("0123456789abcdef")),
            ("prose", json!("")),
            ("prose", json!("abcd-_09.ABCDEFGHIJKL")),
            ("searchBlocked", json!(["Bingbot", "Googlebot"])),
            ("site", site.clone()),
            ("site", with(&site, "closed", json!(true))),
            ("serverUrls", json!(true)),
            ("technical", nofollow(json!([0, 1]))),
        ] {
            assert!(changed(key, value.clone()), "{key} {value}");
        }
        for (key, value) in [
            ("http", with(&http, "bytes", json!(2_097_153))),
            ("http", with(&http, "gzip", json!("oui"))),
            ("http", with(&http, "ms", json!(-1))),
            ("similarity", json!("xyz")),
            ("similarity", json!("0123456789ABCDEF")),
            ("prose", json!("abcd")),
            ("prose", json!("abcdefgh.")),
            ("prose", json!("abcdefg")),
            ("prose", json!("abcd fgh")),
            ("prose", json!("abcdefgh.".repeat(999) + "abcdefghijkl")),
            ("prose", json!(null)),
            ("searchBlocked", json!(["Autre"])),
            ("searchBlocked", json!(["Bingbot", "Bingbot"])),
            ("searchBlocked", json!("Googlebot")),
            ("site", json!({"robots": 200, "invalid": 0})),
            ("site", with(&site, "robots", json!(99))),
            ("site", with(&site, "closed", json!(false))),
            ("serverUrls", json!("http://localhost:3000")),
            ("technical", nofollow(json!([1, 0]))),
            ("technical", nofollow(json!([1, 1]))),
            ("technical", nofollow(json!([2]))),
        ] {
            assert!(!changed(key, value.clone()), "{key} {value}");
        }
    }

    #[test]
    fn read_only_import_and_byte_preserving_upgrade() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        assert_eq!(import_list(&path).unwrap(), json!([]));
        assert!(import_read(&path, 38).is_err());
        assert!(!path.exists());
        let old = Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE audits (
            id INTEGER PRIMARY KEY AUTOINCREMENT, seed TEXT NOT NULL, created TEXT NOT NULL,
            total INTEGER NOT NULL, snapshot TEXT NOT NULL);",
        )
        .unwrap();
        let original = serde_json::to_string_pretty(&sample()).unwrap();
        old.execute(
            "INSERT INTO audits VALUES(38,?,?,2,?)",
            params![SEED, DATE, original],
        )
        .unwrap();
        drop(old);
        let before = fs::read(&path).unwrap();
        let mut expected = sample();
        expected["created"] = json!(DATE);
        expected["rulesVersion"] = json!("0.1");
        assert_eq!(
            import_list(&path).unwrap(),
            json!([{"id":38,"seed":SEED,"total":2,"created":DATE}])
        );
        assert_eq!(import_read(&path, 38).unwrap(), expected);
        assert_eq!(before, fs::read(&path).unwrap());
        assert_eq!(fs::read_dir(&tmp.0).unwrap().count(), 1);
        assert_eq!(read(&path, 38).unwrap(), expected);
        assert_eq!(import_read(&path, 38).unwrap(), expected);
        let db = Connection::open(&path).unwrap();
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        let text: String = db
            .query_row("SELECT snapshot FROM audits WHERE id=38", [], |r| r.get(0))
            .unwrap();
        assert_eq!(text, original);
        let kinds: String = db
            .query_row(
                "SELECT group_concat(kind,',') FROM (SELECT kind FROM audit_links ORDER BY kind)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kinds, "navigation,redirect");
        db.execute(
            "INSERT INTO audits VALUES(39,?,?,2,?)",
            params![SEED, DATE, original],
        )
        .unwrap();
        assert_eq!(read(&path, 39).unwrap(), expected);
        assert_eq!(
            db.query_row("SELECT count(*) FROM audit_links", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            4
        );
    }

    #[test]
    fn idempotent_archive_distinguishes_renderers_and_cascades() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let mut data = sample();
        data["created"] = json!(DATE);
        data["reasons"] = json!(["limit"]);
        data["limit"] = json!(2);
        data["rulesVersion"] = json!("0.4");
        let html = archive(&path, &data).unwrap();
        #[cfg(unix)]
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert_eq!(read(&path, html).unwrap(), data);
        assert_eq!(archive(&path, &data).unwrap(), html);
        data["javascript"] = json!(true);
        let js = archive(&path, &data).unwrap();
        data["javascript"] = json!(false);
        let other = archive(&path, &data).unwrap();
        assert_eq!(list(&path).unwrap()[0]["id"], json!(other));
        assert_eq!(list(&path).unwrap().as_array().unwrap().len(), 3);
        assert_eq!(
            baseline(&path, &online(SEED, true), other).unwrap(),
            Some(js)
        );
        assert_eq!(
            baseline(&path, &online(SEED, false), other).unwrap(),
            Some(html)
        );
        assert_eq!(
            baseline(&path, &online(SEED, false), i64::MAX).unwrap(),
            Some(other)
        );
        assert_eq!(baseline(&path, &online(SEED, true), js).unwrap(), None);
        let readings = modes(&path, SEED).unwrap();
        assert_eq!(readings, json!([{"id": js, "javascript": true}]));
        assert_eq!(modes(&path, "https://autre.test/").unwrap(), json!([]));
        assert_eq!(
            baseline(&path, &online("https://autre.test/", false), i64::MAX).unwrap(),
            None
        );
        remove(&path, other).unwrap();
        assert_eq!(read(&path, other).unwrap_err(), MISSING);
        let db = Connection::open(&path).unwrap();
        for table in ["audit_metadata", "audit_links"] {
            assert_eq!(
                db.query_row(
                    &format!("SELECT count(*) FROM {table} WHERE audit_id=?"),
                    [other],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
        }
        let reasons: String = db
            .query_row(
                "SELECT reasons FROM audit_metadata WHERE audit_id=?",
                [html],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(reasons, r#"["limit"]"#);
    }

    #[test]
    fn a_mobile_visit_is_compared_with_another_mobile_visit() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let mut day = 0;
        let mut save = |javascript: bool, mobile: bool| {
            day += 1;
            let mut data = sample();
            data["created"] = json!(format!("2026-03-{day:02}T10:20:30.000Z"));
            for (key, on) in [("javascript", javascript), ("mobile", mobile)] {
                if on {
                    data[key] = json!(true);
                }
            }
            assert_eq!(Mode::of(&data).mobile, mobile);
            archive(&path, &data).unwrap()
        };
        let [computer, phone, both, last] = [
            save(false, false),
            save(false, true),
            save(true, true),
            save(false, false),
        ];
        let found = json!([
            {"id": phone, "mobile": true},
            {"id": both, "javascript": true, "mobile": true}
        ]);
        assert_eq!(modes(&path, SEED).unwrap(), found);
        let series = |javascript, mobile| Series {
            mode: Mode { javascript, mobile },
            ..online(SEED, false)
        };
        for search in [baseline, previous] {
            let before =
                |javascript, mobile, id| search(&path, &series(javascript, mobile), id).unwrap();
            assert_eq!(before(false, false, last), Some(computer));
            assert_eq!(before(false, true, phone), None);
            assert_eq!(before(true, true, both), None);
        }
        let next = save(false, true);
        for search in [baseline, previous] {
            assert_eq!(
                search(&path, &series(false, true), next).unwrap(),
                Some(phone)
            );
        }
    }

    #[test]
    fn a_list_is_the_last_choice() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let mut day = 0;
        let mut save = |scope: Value| {
            day += 1;
            let mut data = sample();
            data["created"] = json!(format!("2026-03-{day:02}T10:20:30.000Z"));
            if !scope.is_null() {
                data["scope"] = scope;
            }
            archive(&path, &data).unwrap()
        };
        let scope = json!({"list": 1});
        let [whole, first, last] = [save(Value::Null), save(scope.clone()), save(scope)];
        for search in [baseline, previous] {
            let before = |id| search(&path, &online(SEED, false), id).unwrap();
            assert_eq!((before(first), before(last)), (Some(whole), Some(whole)));
        }
        let marked = |entry: &Value| (entry["id"].clone(), entry.get("list").is_some());
        let rows = list(&path).unwrap();
        let found: Vec<_> = rows.as_array().unwrap().iter().map(marked).collect();
        let expected = [(last, true), (first, true), (whole, false)];
        assert_eq!(found, expected.map(|(id, listed)| (json!(id), listed)));
        remove(&path, whole).unwrap();
        for search in [baseline, previous] {
            assert_eq!(
                search(&path, &online(SEED, false), last).unwrap(),
                Some(first)
            );
        }
    }

    #[test]
    fn a_narrowed_visit_is_marked_partial() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        for (day, (scope, partial)) in [
            (json!({"only": ["/blog/"]}), true),
            (json!({"list": 3}), true),
            (json!({"ignore": ["utm_*"]}), false),
        ]
        .into_iter()
        .enumerate()
        {
            let mut data = sample();
            data["truncated"] = json!(false);
            data["created"] = json!(format!("2026-03-{:02}T10:20:30.000Z", day + 1));
            data["scope"] = scope.clone();
            let id = archive(&path, &data).unwrap();
            assert_eq!(read(&path, id).unwrap()["scope"], scope);
            assert_eq!(list(&path).unwrap()[0].get("partial").is_some(), partial);
        }
        for (key, value) in [
            ("mobile", json!(false)),
            ("mobile", json!("oui")),
            ("scope", json!({"list": ["/a"]})),
            ("scope", json!({"only": []})),
            ("scope", Value::Null),
        ] {
            let mut data = sample();
            data[key] = value;
            assert_eq!(archive(&path, &data).unwrap_err(), INVALID, "{key}");
        }
    }

    #[test]
    fn late_import_is_older_even_with_a_larger_id() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let mut data = sample();
        data["created"] = json!(DATE);
        let latest = archive(&path, &data).unwrap();
        data["created"] = json!("2026-03-01T10:20:30.000Z");
        let imported = archive(&path, &data).unwrap();
        data["javascript"] = json!(false);
        let same_time = archive(&path, &data).unwrap();
        data["created"] = json!("2026-03-06T10:20:30.000Z");
        data["javascript"] = json!(true);
        let rendered = archive(&path, &data).unwrap();
        data["javascript"] = json!(false);
        data["seed"] = json!(format!("{SEED}ancien"));
        let other_seed = archive(&path, &data).unwrap();

        assert!(imported > latest);
        let rows = list(&path).unwrap();
        let ids: Vec<_> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].as_i64().unwrap())
            .collect();
        assert_eq!(ids, [latest, other_seed, rendered, same_time, imported]);
        assert_eq!(
            previous(&path, &online(SEED, false), latest).unwrap(),
            Some(same_time)
        );
        assert_eq!(
            previous(&path, &online(SEED, false), same_time).unwrap(),
            Some(imported)
        );
        assert_eq!(
            previous(&path, &online(SEED, false), imported).unwrap(),
            None
        );
        assert_eq!(
            previous(&path, &online(SEED, true), rendered).unwrap(),
            None
        );
        assert_eq!(
            previous(&path, &online(SEED, false), other_seed).unwrap(),
            None
        );
        assert_eq!(previous(&path, &online(SEED, false), 999).unwrap(), None);
        assert_eq!(baseline(&path, &online(SEED, false), latest).unwrap(), None);
        assert_eq!(import_list(&path).unwrap()[0]["id"], json!(other_seed));
    }

    #[test]
    fn a_server_is_compared_with_the_online_site_and_never_the_reverse() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let version = || version(&Connection::open(&path).unwrap()).unwrap();
        let mut day = 0;
        let mut save = |origin: Option<&str>| {
            day += 1;
            let mut data = sample();
            data["created"] = json!(format!("2026-03-{day:02}T10:20:30.000Z"));
            if let Some(origin) = origin {
                data["server"] = json!({"origin": origin, "network": "local"});
            }
            (archive(&path, &data).unwrap(), data)
        };
        let (near, far) = ("http://localhost:3000", "http://localhost:4000");
        let (site, _) = save(None);
        // Une version antérieure lit encore cet historique. Elle ignorerait qu’un audit vient d’ailleurs.
        assert_eq!(version(), 2);
        let (first, data) = save(Some(near));
        assert_eq!(version(), 3);
        let (other, _) = save(Some(far));
        let (second, _) = save(Some(near));
        assert_eq!(read(&path, first).unwrap()["server"], data["server"]);
        for entries in [list(&path).unwrap(), import_list(&path).unwrap()] {
            let rows = entries.as_array().unwrap().iter();
            let found: Vec<_> = rows
                .map(|row| (row["id"].as_i64().unwrap(), row.get("server")))
                .collect();
            let expected = [
                (second, Some(near)),
                (other, Some(far)),
                (first, Some(near)),
                (site, None),
            ];
            assert_eq!(json!(found), json!(expected));
        }
        let on = |server: &str| Series {
            server: Some(server.into()),
            ..online(SEED, false)
        };
        for search in [baseline, previous] {
            assert_eq!(search(&path, &on(near), second).unwrap(), Some(site));
        }
        assert_eq!(
            baseline(&path, &online(SEED, false), i64::MAX).unwrap(),
            Some(site)
        );
        remove(&path, site).unwrap();
        for search in [baseline, previous] {
            assert_eq!(search(&path, &on(near), second).unwrap(), Some(first));
            assert_eq!(search(&path, &on(far), other).unwrap(), None);
            assert_eq!(search(&path, &online(SEED, false), second).unwrap(), None);
        }
        // L’import relit cette version sans la modifier.
        let bytes = fs::read(&path).unwrap();
        assert_eq!(import_read(&path, first).unwrap()["server"], data["server"]);
        assert_eq!(bytes, fs::read(&path).unwrap());
        for server in [
            json!({"origin": "http://localhost:3000/", "network": "local"}),
            json!({"origin": "http://nom:mdp@localhost:3000", "network": "local"}),
            json!({"origin": near, "network": "autre"}),
            json!({"origin": near}),
            json!({"origin": near, "network": "local", "declared": false}),
            Value::Null,
        ] {
            let mut altered = data.clone();
            altered["server"] = server;
            assert_eq!(archive(&path, &altered).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn an_agent_visit_is_named_and_a_short_one_is_the_last_choice() {
        let tmp = Temp::new();
        let near = "http://localhost:3000";
        // Le premier audit d’un agent peut suivre ceux du site seul, ou celui d’un serveur.
        for (name, earlier) in [("site", None), ("serveur", Some(near))] {
            let path = tmp.0.join(name);
            let mut data = sample();
            let two = data["pages"].clone();
            let mut third = two[0].clone();
            third["url"] = json!(format!("{SEED}nouveau"));
            third["links"] = json!([]);
            data["pages"].as_array_mut().unwrap().push(third);
            data["created"] = json!("2026-03-01T10:20:30.000Z");
            data["truncated"] = json!(false);
            if let Some(origin) = earlier {
                data["server"] = json!({"origin": origin, "network": "local"});
            }
            let own = archive(&path, &data).unwrap();
            // Coupée ou allée au bout, une visite plus courte se choisit de la même façon.
            let cut = earlier.is_none();
            data["pages"] = two;
            data["created"] = json!("2026-03-02T10:20:30.000Z");
            data["truncated"] = json!(cut);
            data["agent"] = json!("Claude Code");
            let agent = archive(&path, &data).unwrap();
            let db = Connection::open(&path).unwrap();
            assert_eq!(version(&db).unwrap(), 4);
            for entries in [list(&path).unwrap(), import_list(&path).unwrap()] {
                assert_eq!(entries[0]["agent"], "Claude Code");
                assert_eq!(entries[0].get("partial").is_some(), cut);
                assert_eq!(entries[0]["server"], json!(earlier));
                assert!(entries[1].get("agent").is_none() && entries[1].get("partial").is_none());
            }
            assert_eq!(read(&path, agent).unwrap()["agent"], "Claude Code");
            let links = |id| {
                let count = "SELECT count(*) FROM audit_links WHERE audit_id=?";
                db.query_row(count, [id], |r| r.get::<_, i64>(0)).unwrap()
            };
            assert_eq!((links(own), links(agent)), (2, 0));
            // Deux pages en couvrent la moitié de quatre, pas de cinq.
            for (total, expected) in [(4, agent), (5, own)] {
                data["created"] = json!(format!("2026-03-1{total}T10:20:30.000Z"));
                let last = archive(&path, &data).unwrap();
                let series = Series {
                    server: earlier.map(String::from),
                    total,
                    ..online(SEED, false)
                };
                for search in [baseline, previous] {
                    assert_eq!(search(&path, &series, last).unwrap(), Some(expected));
                }
                remove(&path, last).unwrap();
            }
        }
        let path = tmp.0.join("noms");
        let named = |agent: Value| {
            let mut data = sample();
            data["agent"] = agent;
            archive(&path, &data)
        };
        for name in ["x", &"é".repeat(64), &"🐸".repeat(32)] {
            assert!(named(json!(name)).is_ok(), "{name}");
        }
        let long = "🐸".repeat(33);
        for name in ["", "a\nb", "a\u{85}b", &long] {
            assert_eq!(named(json!(name)).unwrap_err(), INVALID, "{name}");
        }
        assert_eq!(named(Value::Null).unwrap_err(), INVALID);
    }

    #[test]
    fn rollback_and_refusal_of_unknown_files() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        list(&path).unwrap();
        let fail: Result<()> = local(&path, |db| {
            db.execute_batch("INSERT INTO audits VALUES(1,'x','y',1,'z');")
                .unwrap();
            Err("échec".into())
        });
        assert!(fail.is_err());
        assert_eq!(list(&path).unwrap(), json!([]));
        let db = Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA user_version = 5;").unwrap();
        assert_eq!(archive(&path, &sample()).unwrap_err(), VERSION);
        assert_eq!(import_list(&path).unwrap_err(), VERSION);
        db.execute_batch("PRAGMA user_version = 2; CREATE TABLE foreign_data(id INTEGER);")
            .unwrap();
        let before = fs::read(&path).unwrap();
        assert!(list(&path).is_err());
        assert!(archive(&path, &sample()).is_err());
        assert_eq!(before, fs::read(&path).unwrap());
        assert!(list(&tmp.0).is_err());
        let other = tmp.0.join("foreign");
        fs::write(&other, "texte").unwrap();
        assert!(list(&other).is_err());
        assert_eq!(fs::read_to_string(&other).unwrap(), "texte");
    }

    #[test]
    fn malformed_snapshots_fail_without_partial_changes() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        let good = archive(&path, &sample()).unwrap();
        for (field, value) in [
            ("links", json!(["https://exemple.test.evil/"])),
            ("url", json!("https://user@exemple.test/")),
            ("h1", json!("titre")),
            ("status", json!(200.5)),
            ("redirect", json!("file:///etc/")),
            ("depth", json!(-1)),
        ] {
            let mut data = sample();
            data["pages"][0][field] = value;
            assert_eq!(archive(&path, &data).unwrap_err(), INVALID);
        }
        let db = Connection::open(&path).unwrap();
        db.execute(
            "INSERT INTO audits VALUES(2,?,?,2,?)",
            params![SEED, DATE, sample().to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO audits VALUES(3,?,?,2,'{')",
            params![SEED, DATE],
        )
        .unwrap();
        assert_eq!(import_read(&path, 3).unwrap_err(), INVALID);
        assert!(list(&path).is_err());
        let count = db
            .query_row("SELECT count(*) FROM audit_metadata", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(import_read(&path, good).unwrap()["seed"], SEED);
    }

    #[cfg(unix)]
    #[test]
    fn ignores_symbolic_and_hard_links() {
        let tmp = Temp::new();
        let path = tmp.0.join("audit.sqlite");
        list(&path).unwrap();
        let alias = tmp.0.join("alias");
        std::os::unix::fs::symlink(&path, &alias).unwrap();
        assert!(import_list(&alias).is_err());
        assert!(archive(&alias, &sample()).is_err());
        fs::remove_file(&alias).unwrap();
        fs::hard_link(&path, &alias).unwrap();
        assert!(archive(&alias, &sample()).is_err());
    }
}
