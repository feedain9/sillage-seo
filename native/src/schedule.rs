//! Visites planifiées. Même base et mêmes règles que src/schedule.ts. La fenêtre surveille les
//! échéances, voir native/desktop/src/planner.rs.
use crate::{crawl, history};
use chrono::{Days, Local, NaiveDateTime, Offset, TimeDelta, TimeZone};
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use url::Url;

type Result<T> = std::result::Result<T, String>;
const DATE: &str =
    "Choisis une date future dans les 12 prochains mois et une limite de 1 à 10 000 URL.";
const BUSY: &str = "Planification indisponible ou en cours.";
const UNREADABLE: &str = "Les visites planifiées sont illisibles. Elles viennent peut-être d’une version plus récente de Sillage.";
const WRITE: &str = "Impossible d’enregistrer les visites planifiées. Vérifie l’espace disponible.";
pub const CLOSED: &str = "Interrompu à la fermeture de Sillage.";
pub const LOST: &str = "Résultat perdu, faute de pouvoir l’écrire. Vérifie l’espace disponible.";
const YEAR: i64 = 366 * 86_400_000;
const MAX: usize = 50;
/// Réglages d’un crawl lancé à la main, sauf le serveur et le mot de passe, qui ne se planifient pas.
const OPTIONS: [&str; 6] = [
    "javascript",
    "sitemap",
    "resources",
    "external",
    "mobile",
    "scope",
];

fn open(path: &Path) -> Result<Connection> {
    let db = history::open(path, false).map_err(|_| UNREADABLE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL)",
    )
    .map_err(|_| UNREADABLE)?;
    Ok(db)
}

/// Lire puis écrire sans qu’une autre demande s’intercale.
fn change<T>(path: &Path, task: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let mut db = open(path)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| WRITE)?;
    let result = task(&tx)?;
    tx.commit().map_err(|_| WRITE)?;
    Ok(result)
}

fn write(db: &Connection, sql: &str, values: impl rusqlite::Params) -> Result<()> {
    db.execute(sql, values).map(drop).map_err(|_| WRITE.into())
}
fn save(db: &Connection, job: &Value) -> Result<()> {
    let values = params![job.to_string(), number(job, "id")?];
    write(db, "UPDATE jobs SET data=? WHERE id=?", values)
}
fn insert(db: &Connection, job: &Value) -> Result<()> {
    write(db, "INSERT INTO jobs(data) VALUES (?)", [job.to_string()])
}

fn number(job: &Value, key: &str) -> Result<i64> {
    job[key].as_i64().ok_or_else(|| UNREADABLE.into())
}
/// Nombre de jours entre deux visites.
fn step(job: &Value) -> Option<Days> {
    match job["cadence"].as_str() {
        Some("daily") => Some(Days::new(1)),
        Some("weekly") => Some(Days::new(7)),
        _ => None,
    }
}
fn running(job: &Value) -> bool {
    job["state"] == "running"
}

/// Toutes les visites, la plus proche d’abord.
fn jobs(db: &Connection) -> Result<Vec<Value>> {
    let mut query = db
        .prepare("SELECT id,data FROM jobs")
        .map_err(|_| UNREADABLE)?;
    let rows = query
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|_| UNREADABLE)?;
    let mut jobs = Vec::new();
    for row in rows {
        let (id, data): (i64, String) = row.map_err(|_| UNREADABLE)?;
        let mut job: Value = serde_json::from_str(&data).map_err(|_| UNREADABLE)?;
        if !job.is_object() || step(&job).is_none() {
            return Err(UNREADABLE.into());
        }
        job["id"] = id.into();
        jobs.push((number(&job, "next")?, id, job));
    }
    jobs.sort_by_key(|(next, id, _)| (*next, *id));
    Ok(jobs.into_iter().map(|(_, _, job)| job).collect())
}

/// Paramètres du moteur pour cette visite.
pub fn args(job: &Value) -> Value {
    let given = OPTIONS.iter().filter_map(|key| {
        let value = job.get(key).filter(|value| !value.is_null())?;
        Some((key.to_string(), value.clone()))
    });
    json!([
        job["seed"],
        job["limit"],
        given.collect::<serde_json::Map<_, _>>()
    ])
}

/// Une erreur se dit maintenant, pas à l’heure de la visite.
fn plan(input: &Value, now: i64) -> Result<Value> {
    let start = input["start"].as_i64().filter(|start| {
        let limit = input["limit"].as_u64().unwrap_or_default();
        *start > now && *start <= now + YEAR && (1..=10_000).contains(&limit)
    });
    let start = start.filter(|_| step(input).is_some()).ok_or(DATE)?;
    let mut args = args(input);
    // Un chemin désigne un sitemap du site.
    if let Some(raw) = input["sitemap"].as_str() {
        let site = input["seed"]
            .as_str()
            .and_then(|seed| Url::parse(seed).ok());
        let xml = site.filter(|_| !raw.trim().is_empty());
        let xml = xml.and_then(|site| site.join(raw).ok());
        args[2]["sitemap"] = xml.map_or_else(|| raw.to_owned(), String::from).into();
    }
    let mut plan = json!(crawl::settings(&args)?);
    plan["cadence"] = input["cadence"].clone();
    plan["start"] = start.into();
    Ok(plan)
}

/// Même début et mêmes réglages. La fréquence seule n’en fait pas une autre visite.
fn same(a: &Value, b: &Value) -> bool {
    a["start"] == b["start"] && args(a) == args(b)
}

/// Instant où l’horloge du Mac montre cette heure. Vécue deux fois, c’est la première. Sautée par un
/// changement d’heure, elle se décale d’autant. Date() fait de même en JavaScript.
fn instant(local: NaiveDateTime) -> i64 {
    let day = TimeDelta::days(1);
    let [before, after] = [local - day, local + day].map(|nearby| {
        let offset = Local.offset_from_utc_datetime(&nearby).fix();
        local - TimeDelta::seconds(offset.local_minus_utc().into())
    });
    let exact = |utc: &NaiveDateTime| Local.from_utc_datetime(utc).naive_local() == local;
    let utc = if exact(&after) && !exact(&before) {
        after
    } else {
        before
    };
    utc.and_utc().timestamp_millis()
}

/// Prochaine date après now. Elle suit le calendrier du Mac, pour qu’une visite de 8 h reste à 8 h après
/// un changement d’heure.
pub fn next_run(job: &Value, now: i64) -> Result<i64> {
    let step = step(job).ok_or(UNREADABLE)?;
    let mut next = number(job, "start")?;
    let origin = Local.timestamp_millis_opt(next).single();
    let mut day = origin.ok_or(UNREADABLE)?.naive_local();
    while next <= now {
        day = day.checked_add_days(step).ok_or(UNREADABLE)?;
        next = instant(day);
    }
    Ok(next)
}

/// Clore, avec ce message, les visites « en cours » que personne ne fait plus.
pub fn recover(path: &Path, message: &str) -> Result<()> {
    change(path, |db| {
        for mut job in jobs(db)?.into_iter().filter(running) {
            job["state"] = "failed".into();
            job["message"] = message.into();
            save(db, &job)?;
        }
        Ok(())
    })
}

/// Visites montrées dans la fenêtre. Comme dans un audit, une liste d’adresses n’y est qu’un nombre.
pub fn list(path: &Path) -> Result<Vec<Value>> {
    let mut jobs = jobs(&open(path)?)?;
    for list in jobs
        .iter_mut()
        .filter_map(|job| job.pointer_mut("/scope/list"))
    {
        *list = list.as_array().map_or(0, Vec::len).into();
    }
    Ok(jobs)
}

/// Son heure est passée, et elle n’est ni en pause ni en cours.
fn expected(job: &Value, now: i64) -> bool {
    job["enabled"] == true && !running(job) && job["next"].as_i64().is_some_and(|n| n <= now)
}
/// Première visite attendue.
pub fn due(path: &Path, now: i64) -> Result<Option<Value>> {
    let mut jobs = jobs(&open(path)?)?.into_iter();
    Ok(jobs.find(|job| expected(job, now)))
}

fn idle(db: &Connection, id: &Value) -> Result<Value> {
    let mut jobs = jobs(db)?.into_iter();
    let job = jobs.find(|job| job["id"] == *id && !running(job));
    job.ok_or_else(|| BUSY.into())
}

/// Ajouter, suspendre, réactiver ou supprimer une planification.
pub fn update(path: &Path, input: &Value, now: i64) -> Result<()> {
    change(path, |db| {
        if input["action"] == "add" {
            let mut plan = plan(&input["plan"], now)?;
            let known = jobs(db)?;
            if known.len() >= MAX {
                return Err("Limite de 50 planifications atteinte.".into());
            }
            if known.iter().any(|job| same(job, &plan)) {
                return Err("Cette visite est déjà prévue.".into());
            }
            wait(&mut plan, true);
            return insert(db, &plan);
        }
        let mut job = idle(db, &input["id"])?;
        match input["action"].as_str() {
            Some("remove") => {
                let id = number(&job, "id")?;
                return write(db, "DELETE FROM jobs WHERE id=?", [id]);
            }
            Some("pause") => job["enabled"] = false.into(),
            Some("seen") => put(&mut job, "alert", None),
            Some("enable") => {
                job["next"] = next_run(&job, now)?.into();
                job["enabled"] = true.into();
            }
            _ => return Err("Action inconnue.".into()),
        }
        save(db, &job)
    })
}

/// Une visite qui n’a encore rien donné.
fn wait(plan: &mut Value, enabled: bool) {
    plan["next"] = plan["start"].clone();
    plan["enabled"] = enabled.into();
    plan["state"] = "waiting".into();
    plan["message"] = "".into();
}

/// Réserver l’échéance avant de partir. Elle ne servira pas deux fois. Si la personne ne l’a pas demandée
/// (asked), la visite doit être encore attendue. Elle a pu être mise en pause ou faite entre-temps.
pub fn claim(path: &Path, id: i64, asked: bool, now: i64) -> Result<Value> {
    change(path, |db| {
        let mut job = idle(db, &id.into())?;
        if !asked && !expected(&job, now) {
            return Err(BUSY.into());
        }
        job["next"] = next_run(&job, now)?.into();
        job["state"] = "running".into();
        job["last"] = now.into();
        job["message"] = "Exploration en cours…".into();
        put(&mut job, "auditId", None);
        save(db, &job)?;
        Ok(job)
    })
}

/// Écrire ce que la visite a donné, soit message, auditId, alert et uncertain. Sans audit, elle a échoué ou
/// la personne l’a arrêtée. Voir Result dans src/schedule.ts.
pub fn finish(path: &Path, id: i64, visit: &Value, now: i64) -> Result<Value> {
    let field = |from: &Value, key: &str| from.get(key).filter(|value| !value.is_null()).cloned();
    let given = |key: &str| field(visit, key);
    change(path, |db| {
        let mut jobs = jobs(db)?.into_iter();
        let job = jobs.find(|job| job["id"] == id && running(job));
        let mut job = job.ok_or("Aucun crawl actif.")?;
        let (audit, alert) = (given("auditId"), given("alert"));
        job["next"] = next_run(&job, now)?.into();
        job["state"] = audit.as_ref().map_or("failed", |_| "done").into();
        job["message"] = given("message").unwrap_or_default();
        // Un problème déjà signalé reste à voir, sauf si cet audit montre qu’il a disparu.
        let known = field(&job, "alert");
        let pending = known.clone().filter(|alert| !alert["pair"].is_null());
        let alert = if audit.is_some() {
            alert.or(pending.filter(|_| visit["uncertain"] == true))
        } else {
            pending.or(alert).or(known)
        };
        put(&mut job, "alert", alert);
        put(&mut job, "auditId", audit);
        save(db, &job)?;
        Ok(job)
    })
}

fn put(job: &mut Value, key: &str, value: Option<Value>) {
    if let Some(fields) = job.as_object_mut() {
        fields.shift_remove(key);
        fields.extend(value.map(|value| (key.to_string(), value)));
    }
}

/// Copier les planifications de Sillage classique. Elles arrivent en pause, car les deux applications
/// exploreraient sinon le même site. Leurs audits ont d’autres numéros ici.
pub fn import(source: &Path, path: &Path) -> Result<usize> {
    if !source.try_exists().map_err(|_| UNREADABLE)? {
        return Ok(0);
    }
    let found = jobs(&history::open(source, true).map_err(|_| UNREADABLE)?)?;
    change(path, |db| {
        let mut known = jobs(db)?;
        let before = known.len();
        for job in found {
            let Ok(settings) = crawl::settings(&args(&job)) else {
                continue;
            };
            let mut copy = json!(settings);
            for key in ["cadence", "start"] {
                copy[key] = job[key].clone();
            }
            wait(&mut copy, false);
            if !known.iter().any(|job| same(job, &copy)) {
                insert(db, &copy)?;
                known.push(copy);
            }
        }
        Ok(known.len() - before)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const NOW: i64 = 1_800_000_000_000;

    fn temp(name: &str, task: impl FnOnce(&Path)) {
        let id = std::process::id();
        let dir = std::env::temp_dir().join(format!("sillage-schedule-{id}-{name}"));
        fs::create_dir(&dir).unwrap();
        task(&dir);
        fs::remove_dir_all(&dir).unwrap();
    }

    fn sample() -> Value {
        json!({"seed": "https://exemple.test/", "limit": 20, "javascript": false,
            "cadence": "weekly", "start": NOW + 60_000})
    }
    fn add(path: &Path, plan: &Value) -> Result<()> {
        update(path, &json!({"action": "add", "plan": plan}), NOW)
    }

    #[test]
    fn the_window_counts_a_list_that_the_engine_reads() {
        temp("list", |dir| {
            let path = dir.join("plans.sqlite");
            let mut plan = sample();
            plan["scope"] = json!({"list": ["/a", "/b"]});
            // Ni l’un ni l’autre ne se planifie. Un mot de passe ne doit jamais atteindre le disque.
            plan["server"] = json!("http://localhost:3000");
            plan["login"] = json!("essai:passe-fictif");
            add(&path, &plan).unwrap();
            let shown = &list(&path).unwrap()[0];
            assert_eq!(shown["scope"], json!({"list": 2}));
            let claimed = claim(&path, 1, true, NOW).unwrap();
            let options = json!({"javascript": false, "scope": {"list": ["/a", "/b"]}});
            assert_eq!(
                args(&claimed),
                json!(["https://exemple.test/", 20, options])
            );
            let bytes = fs::read(&path).unwrap();
            for secret in ["passe-fictif", "localhost"] {
                assert!(!bytes
                    .windows(secret.len())
                    .any(|part| part == secret.as_bytes()));
            }
        });
    }

    #[test]
    fn an_import_pauses_each_plan_and_copies_it_once() {
        temp("import", |dir| {
            let [source, path] = ["classique.sqlite", "native.sqlite"].map(|name| dir.join(name));
            assert_eq!(import(&source, &path), Ok(0));
            let mut other = sample();
            other["mobile"] = true.into();
            for plan in [&sample(), &other] {
                add(&source, plan).unwrap();
            }
            claim(&source, 1, true, NOW).unwrap();
            let found = json!({"text": "Erreur HTTP 4xx (1 page)", "pair": {"a": 41, "b": 42}});
            let visit = json!({"message": "3 URL", "auditId": 42, "alert": found});
            finish(&source, 1, &visit, NOW).unwrap();
            add(&path, &other).unwrap();
            let original = fs::read(&source).unwrap();
            assert_eq!([(); 2].map(|()| import(&source, &path)), [Ok(1), Ok(0)]);
            assert_eq!(fs::read(&source).unwrap(), original);
            let plans = list(&path).unwrap();
            assert_eq!(plans.len(), 2);
            let copy = &plans[1];
            assert_eq!(copy["id"], 2);
            assert_eq!(
                [&copy["enabled"], &copy["state"]],
                [&json!(false), &json!("waiting")]
            );
            // Ces audits portent d’autres numéros dans l’historique de Native.
            for key in ["auditId", "alert", "last"] {
                assert!(copy[key].is_null(), "{key}");
            }
            assert_eq!(due(&path, NOW + YEAR).unwrap().unwrap()["id"], 1);
            update(&path, &json!({"action": "enable", "id": 2}), NOW + YEAR).unwrap();
            let next = list(&path).unwrap()[1]["next"].as_i64().unwrap();
            assert!((NOW + YEAR..NOW + YEAR + 8 * 86_400_000).contains(&next));
        });
    }

    #[test]
    fn a_visit_paused_or_made_just_before_its_start_does_not_leave() {
        temp("late", |dir| {
            let path = dir.join("plans.sqlite");
            add(&path, &sample()).unwrap();
            let late = NOW + 120_000;
            let act = |action| update(&path, &json!({"action": action, "id": 1}), NOW).unwrap();
            assert_eq!(claim(&path, 1, false, NOW), Err(BUSY.into()));
            act("pause");
            assert_eq!(claim(&path, 1, false, late), Err(BUSY.into()));
            act("enable");
            claim(&path, 1, true, late).unwrap();
            finish(&path, 1, &json!({"message": "3 URL", "auditId": 1}), late).unwrap();
            assert_eq!(claim(&path, 1, false, late), Err(BUSY.into()));
            // Une semaine plus tard, elle part. Son résultat se perd, mais pas la visite suivante.
            let week = late + 7 * 86_400_000;
            claim(&path, 1, false, week).unwrap();
            recover(&path, LOST).unwrap();
            let shown = &list(&path).unwrap()[0];
            assert_eq!([&shown["state"], &shown["message"]], ["failed", LOST]);
            assert!(due(&path, week + 7 * 86_400_000).unwrap().is_some());
        });
    }

    #[test]
    fn an_unknown_plan_is_reported_instead_of_ignored() {
        temp("future", |dir| {
            let path = dir.join("plans.sqlite");
            add(&path, &sample()).unwrap();
            let db = open(&path).unwrap();
            for data in [
                "{}",
                "[]",
                "{",
                r#"{"cadence":"monthly","next":1,"start":1}"#,
            ] {
                insert(&db, &json!(null)).unwrap();
                db.execute("UPDATE jobs SET data=? WHERE id=2", [data])
                    .unwrap();
                assert_eq!(list(&path), Err(UNREADABLE.into()), "{data}");
                assert_eq!(due(&path, NOW + YEAR), Err(UNREADABLE.into()));
                db.execute("DELETE FROM jobs WHERE id=2", []).unwrap();
                db.execute("DELETE FROM sqlite_sequence", []).unwrap();
            }
            assert_eq!(list(&path).unwrap().len(), 1);
        });
    }
}
