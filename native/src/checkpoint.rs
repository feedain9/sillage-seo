//! Shared with src/checkpoint.ts. A page and its discovered jobs commit together.
use crate::frontier::{canonical_origin, Job, State, Step};
use crate::history;
use crate::server::Server;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

pub const MAX_BYTES: usize = 64 * 1024 * 1024;
pub const VERSION: &str = "0.5";
const INVALID: &str = "Point de reprise invalide ou incomplet. Vérifie le crawl en pause.";
const OUTDATED: &str =
    "Une autre version de Sillage a commencé ce crawl. Supprime-le puis relance la visite.";
const WRITE: &str = "Impossible d’enregistrer le crawl en cours. Vérifie l’espace disponible.";

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub seed: String,
    pub limit: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sitemap: Option<String>,
    pub javascript: bool,
    /// Contrôler aussi les images, feuilles de style et scripts du même site.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resources: bool,
    /// Serveur local ou préproduction. Il reçoit toutes les requêtes à la place du site.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<Server>,
}

#[derive(Default)]
pub struct Restore {
    pub pages: Vec<Value>,
    pub jobs: Vec<Job>,
    pub reasons: BTreeSet<String>,
    pub bytes: usize,
    pub spent: usize,
    pub sitemap: Option<Value>,
    pub finished: Option<String>,
}
impl Restore {
    pub fn fresh(settings: &Settings) -> Self {
        Self {
            jobs: vec![Job {
                url: settings.seed.clone(),
                depth: 0,
            }],
            ..Self::default()
        }
    }
}

/// Le dernier champ vaut faux quand une autre version de la collecte a lu les pages.
fn settings(db: &Connection) -> Result<(Settings, usize, bool), String> {
    let (body, total, version): (String, u32, String) = db
        .query_row(
            "SELECT settings,total,version FROM session WHERE id=1 AND length(settings)<65536",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| INVALID)?;
    let total = total as usize;
    let opts: Settings = serde_json::from_str(&body).map_err(|_| INVALID)?;
    let origin = canonical_origin(&opts.seed).ok_or(INVALID)?;
    if opts.javascript
        || !(1..=10000).contains(&opts.limit)
        || total > opts.limit
        || opts
            .sitemap
            .as_ref()
            .is_some_and(|s| canonical_origin(s).as_ref() != Some(&origin))
    {
        return Err(INVALID.into());
    }
    Ok((opts, total, version == VERSION))
}

pub fn pending(path: &Path) -> Result<Value, String> {
    if !path.try_exists().map_err(|_| INVALID)? {
        return Ok(Value::Null);
    }
    // Le SQLite d’Apple refuse d’ouvrir en lecture seule une base WAL sans -wal ni -shm.
    let db = history::open(path, false).map_err(|_| INVALID)?;
    db.execute_batch("PRAGMA query_only=ON;")
        .map_err(|_| INVALID)?;
    if empty(&db)? {
        return Ok(Value::Null);
    }
    let (config, total, current) = settings(&db)?;
    let mut value = json!(config);
    value["total"] = json!(total);
    if !current {
        value["outdated"] = json!(true);
    }
    Ok(value)
}

fn empty(db: &Connection) -> Result<bool, String> {
    db.query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
        r.get(0)
    })
    .map_err(|_| INVALID.into())
}

pub struct Checkpoint(Connection);

impl Checkpoint {
    pub fn open(path: &Path, opts: &Settings, resume: bool) -> Result<(Self, Restore), String> {
        if resume && !path.try_exists().map_err(|_| INVALID)? {
            return Err("Aucun crawl à reprendre.".into());
        }
        let mut db = history::open(path, false).map_err(|_| WRITE)?;
        let fresh = empty(&db)?;
        if resume && fresh {
            return Err(INVALID.into());
        }
        if !resume && !fresh {
            return Err("Reprends ou supprime le crawl en pause.".into());
        }
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")
            .map_err(|_| WRITE)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| WRITE)?;
        let restored = if fresh {
            tx.execute_batch(
                "CREATE TABLE session (
                id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL, version TEXT NOT NULL,
                total INTEGER NOT NULL DEFAULT 0, reasons TEXT NOT NULL DEFAULT '[]', finished TEXT);
              CREATE TABLE sitemap (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
              CREATE TABLE queue (id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, depth INTEGER NOT NULL, page TEXT);",
            ).map_err(|_| WRITE)?;
            tx.execute(
                "INSERT INTO session(id,settings,version) VALUES(1,?,?)",
                params![json!(opts).to_string(), VERSION],
            )
            .map_err(|_| WRITE)?;
            tx.execute("INSERT INTO queue(url,depth) VALUES(?,0)", [&opts.seed])
                .map_err(|_| WRITE)?;
            Restore::fresh(opts)
        } else {
            let (prior, total, current) = settings(&tx)?;
            if !current {
                return Err(OUTDATED.into());
            }
            if &prior != opts {
                return Err(INVALID.into());
            }
            Self::restore(&tx, opts, total)?
        };
        tx.commit().map_err(|_| WRITE)?;
        Ok((Self(db), restored))
    }

    fn restore(db: &Connection, opts: &Settings, total: usize) -> Result<Restore, String> {
        let mut saved = Restore::default();
        let origin = canonical_origin(&opts.seed).ok_or(INVALID)?;
        let trusted = |v: &Value| v.as_str().and_then(canonical_origin).as_ref() == Some(&origin);
        let mut statement = db
            .prepare("SELECT id,url,depth,page FROM queue ORDER BY id")
            .map_err(|_| INVALID)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, u32>(0)? as usize,
                    row.get::<_, String>(1)?,
                    row.get::<_, u32>(2)? as usize,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|_| INVALID)?;
        for row in rows {
            let (id, url, depth, body) = row.map_err(|_| INVALID)?;
            if id != saved.jobs.len() + 1
                || id > opts.limit
                || depth >= id
                || (id <= total) != body.is_some()
            {
                return Err(INVALID.into());
            }
            if let Some(raw) = body {
                saved.bytes += raw.len();
                if saved.bytes > MAX_BYTES {
                    return Err(INVALID.into());
                }
                let page: Value = serde_json::from_str(&raw).map_err(|_| INVALID)?;
                let links = page["links"].as_array().ok_or(INVALID)?;
                if page["url"] != url
                    || page["depth"] != depth
                    || links.len() > 1000
                    || !links.iter().all(trusted)
                    || !crate::html::technical::valid(&page, links.len())
                {
                    return Err(INVALID.into());
                }
                saved.spent += links.len();
                saved.pages.push(page);
            }
            saved.jobs.push(Job { url, depth });
        }
        if saved.pages.len() != total {
            return Err(INVALID.into());
        }
        let (reasons, finished): (String, Option<String>) = db
            .query_row("SELECT reasons,finished FROM session WHERE id=1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(|_| INVALID)?;
        saved.reasons = serde_json::from_str(&reasons).map_err(|_| INVALID)?;
        saved.finished = finished;
        let xml: Option<String> = db
            .query_row("SELECT data FROM sitemap WHERE id=1", [], |r| r.get(0))
            .optional()
            .map_err(|_| INVALID)?;
        if let Some(raw) = xml {
            let data: Value = serde_json::from_str(&raw).map_err(|_| INVALID)?;
            let urls = data["urls"].as_array().ok_or(INVALID)?;
            if opts.sitemap.is_none()
                || data["url"].as_str() != opts.sitemap.as_deref()
                || urls.len() > 10000
                || !urls.iter().all(trusted)
            {
                return Err(INVALID.into());
            }
            saved.sitemap = Some(data)
        }
        Ok(saved)
    }

    pub fn commit(
        &mut self,
        total: usize,
        page: Option<&str>,
        sitemap: Option<&Value>,
        queue: &State,
        step: &Step,
        reasons: &BTreeSet<String>,
    ) -> Result<(), String> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| WRITE)?;
        if let Some(raw) = page {
            if tx
                .execute(
                    "UPDATE queue SET page=? WHERE id=? AND page IS NULL",
                    params![raw, total as i64],
                )
                .map_err(|_| WRITE)?
                != 1
            {
                return Err(INVALID.into());
            }
        }
        if let Some(data) = sitemap {
            tx.execute(
                "INSERT INTO sitemap(id,data) VALUES(1,?)",
                [data.to_string()],
            )
            .map_err(|_| WRITE)?;
        }
        {
            let mut statement = tx
                .prepare_cached("INSERT INTO queue(url,depth) VALUES(?,?)")
                .map_err(|_| WRITE)?;
            for job in queue.added(step.added.len()) {
                statement
                    .execute(params![job.url, job.depth as i64])
                    .map_err(|_| WRITE)?;
            }
        }
        tx.execute(
            "UPDATE session SET total=?, reasons=? WHERE id=1",
            params![total as i64, json!(reasons).to_string()],
        )
        .map_err(|_| WRITE)?;
        tx.commit().map_err(|_| WRITE.into())
    }

    pub fn finish(&self, created: &str, reasons: &BTreeSet<String>) -> Result<(), String> {
        self.0
            .execute(
                "UPDATE session SET finished=?, reasons=? WHERE id=1",
                params![created, json!(reasons).to_string()],
            )
            .map_err(|_| WRITE)?;
        Ok(())
    }
}
