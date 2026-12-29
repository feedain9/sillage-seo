//! Shared with src/checkpoint.ts. A page and its discovered jobs commit together.
use crate::frontier::{canonical_origin, Job, State, Step};
use crate::history;
use crate::scope::Options;
use crate::server::Server;
use chrono::{SecondsFormat, Utc};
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
    /// Contrôler aussi les liens vers d’autres sites.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub external: bool,
    /// Se présenter comme un téléphone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mobile: bool,
    /// Le site demande un mot de passe. Il faut le redonner pour reprendre, il n’est jamais écrit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub login: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<Options>,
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
    /// Absent quand une version plus ancienne a commencé la visite.
    pub started: Option<String>,
    pub finished: Option<String>,
}
impl Restore {
    /// first commence par la page de départ. Une liste d’URL la suit.
    pub fn fresh(first: Vec<String>) -> Self {
        let jobs = first.into_iter().map(|url| Job { url, depth: 0 });
        Self {
            jobs: jobs.collect(),
            started: Some(now()),
            ..Self::default()
        }
    }
}

/// Date écrite comme dans src/crawler.ts.
pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Le dernier champ vaut faux quand une autre version de la collecte a lu les pages.
fn settings(db: &Connection) -> Result<(Settings, usize, bool), String> {
    let (body, total, version): (String, u32, String) = db
        .query_row(
            "SELECT settings,total,version FROM session WHERE id=1 AND length(settings)<?",
            [MAX_BYTES as i64],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| INVALID)?;
    let total = total as usize;
    let opts: Settings = serde_json::from_str(&body).map_err(|_| INVALID)?;
    let origin = canonical_origin(&opts.seed).ok_or(INVALID)?;
    if !(1..=10000).contains(&opts.limit)
        || total > opts.limit
        || opts.scope.as_ref().is_some_and(|scope| !scope.valid())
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

/// Supprimer un point de reprise, avec les fichiers que SQLite pose à côté.
pub fn clear(path: &Path) -> Result<(), String> {
    for suffix in ["-wal", "-shm", "-journal", ""] {
        let mut file = path.as_os_str().to_owned();
        file.push(suffix);
        match std::fs::remove_file(file) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err("Suppression de la progression impossible.".into());
            }
            _ => {}
        }
    }
    Ok(())
}

fn empty(db: &Connection) -> Result<bool, String> {
    db.query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
        r.get(0)
    })
    .map_err(|_| INVALID.into())
}

pub struct Checkpoint(Connection);

impl Checkpoint {
    /// first n’est donné que pour une visite neuve.
    pub fn open(
        path: &Path,
        opts: &Settings,
        first: Option<Vec<String>>,
    ) -> Result<(Self, Restore), String> {
        let resume = first.is_none();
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
                total INTEGER NOT NULL DEFAULT 0, reasons TEXT NOT NULL DEFAULT '[]',
                started TEXT, finished TEXT);
              CREATE TABLE sitemap (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
              CREATE TABLE queue (id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, depth INTEGER NOT NULL, page TEXT);",
            ).map_err(|_| WRITE)?;
            let saved = Restore::fresh(first.unwrap_or_default());
            tx.execute(
                "INSERT INTO session(id,settings,version,started) VALUES(1,?,?,?)",
                params![json!(opts).to_string(), VERSION, saved.started],
            )
            .map_err(|_| WRITE)?;
            let mut insert = tx
                .prepare("INSERT INTO queue(url,depth) VALUES(?,0)")
                .map_err(|_| WRITE)?;
            for job in &saved.jobs {
                insert.execute([&job.url]).map_err(|_| WRITE)?;
            }
            saved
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
                saved.bytes += raw.len() - crate::prose::size(&page);
                if saved.bytes > MAX_BYTES {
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
        let (reasons, started, finished): (String, _, _) = db
            .query_row("SELECT * FROM session WHERE id=1", [], |r| {
                Ok((
                    r.get("reasons")?,
                    r.get("started").unwrap_or_default(),
                    r.get("finished")?,
                ))
            })
            .map_err(|_| INVALID)?;
        saved.reasons = serde_json::from_str(&reasons).map_err(|_| INVALID)?;
        (saved.started, saved.finished) = (started, finished);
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
