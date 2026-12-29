//! Test driver, never embedded in the desktop app. The database is a test fixture.
use serde_json::{json, Value};
use sillage_core::{frontier::Frontier, history, insights, schedule, triage};
use std::io::{self, BufRead};
use std::path::Path;
use std::time::Instant;

use sillage_core::{
    crawl,
    http::{Error, Kind, Reply},
};
use std::cell::Cell;

/// Programme de rendu, donné quand la visite demande le JavaScript.
fn program(r: &Value) -> &Path {
    Path::new(r["program"].as_str().unwrap_or_default())
}

fn offline(path: &Path, r: &Value) -> Result<Value, String> {
    let checkpoint = path.with_extension("pending.sqlite");
    let store = r["checkpoint"]
        .as_bool()
        .unwrap_or(false)
        .then_some(checkpoint.as_path());
    let cutoff = r["pause"].as_u64().unwrap_or_default() as usize;
    let paused = Cell::new(false);
    let result = crawl::simulate(
        program(r),
        store,
        r.get("args"),
        r["login"].as_str(),
        &|| paused.get(),
        // Un fichier contrôlé signale aussi sa page, donc zéro pendant la première.
        &mut |n, _| paused.set(cutoff > 0 && n == cutoff),
        &mut |url, kind| {
            let mut reply = Reply {
                status: 200,
                ..Default::default()
            };
            if let Some(site) = r.get("site") {
                let item = &site[url.as_str()];
                if item["error"] == "dns" {
                    return Err(Error::Dns);
                }
                reply.status = item["status"].as_u64().ok_or(Error::Fetch)? as u16;
                if let Some(headers) = item["headers"].as_object() {
                    for (key, value) in headers {
                        reply.headers.insert(
                            key.to_ascii_lowercase(),
                            value.as_str().ok_or(Error::Fetch)?.into(),
                        );
                    }
                }
                reply.body = item["body"]
                    .as_str()
                    .unwrap_or_default()
                    .as_bytes()
                    .to_vec();
            } else if url.path() == "/robots.txt" {
                reply.status = 404;
            } else {
                // Same binary tree and markup as transport() in tooling/native-parity.mjs.
                let i = if url.path() == "/" {
                    1
                } else {
                    url.path()[1..].parse::<usize>().map_err(|_| Error::Fetch)?
                };
                let mut body = format!(
                    r#"<title>Page {i}</title><h1>Article {i}</h1><a href="/">Accueil</a>"#
                );
                for n in [2 * i, 2 * i + 1] {
                    if n <= 10000 {
                        body.push_str(&format!(r#"<a href="/{n}">Suite</a>"#))
                    }
                }
                reply.body = body.into_bytes();
            }
            // Comme dans Node, une page simulée sans type est du HTML. Un fichier garde un type vide.
            if kind != Kind::File {
                reply
                    .headers
                    .entry("content-type".into())
                    .or_insert_with(|| "text/html".into());
            }
            Ok(reply)
        },
    );
    if paused.get() && result.as_ref().err().map(String::as_str) == Some("Crawl suspendu.") {
        crawl::pending(&checkpoint)
    } else {
        result
    }
}

/// Visites planifiées, avec l’heure que donne le banc.
fn plans(path: &Path, r: &Value) -> Result<Value, String> {
    let id = r["id"].as_i64().unwrap_or_default();
    let now = r["now"].as_i64().unwrap_or_default();
    match r["op"].as_str() {
        Some("nextRuns") => {
            let times = r["times"].as_array().into_iter().flatten();
            let times = times.filter_map(Value::as_i64);
            let found = times.map(|now| schedule::next_run(r, now));
            return found.collect::<Result<Vec<_>, _>>().map(Value::from);
        }
        Some("reopenPlans") => schedule::recover(path, schedule::CLOSED)?,
        Some("updatePlans") => schedule::update(path, &r["input"], now)?,
        Some("claimPlan") => return schedule::claim(path, id, true, now),
        Some("finishPlan") => return schedule::finish(path, id, &r["visit"], now),
        Some("duePlan") => return Ok(schedule::due(path, now)?.unwrap_or_default()),
        _ => {}
    }
    schedule::list(path).map(Value::from)
}

/// Tri des sites, à côté de la base de test.
fn sorted(path: &Path, r: &Value) -> Result<Value, String> {
    let path = path.with_file_name("tri.json");
    let seed = r["seed"].as_str().unwrap_or_default();
    match r["op"].as_str() {
        Some("writeTriage") => triage::write(&path, seed, &r["triage"]).map(|()| Value::Null),
        Some("importTriage") => {
            let source = Path::new(r["source"].as_str().unwrap_or_default());
            triage::import(source, &path).map(Value::from)
        }
        _ => triage::read(&path, seed),
    }
}

fn run(path: &Path, frontier: &mut Frontier, r: &mut Value) -> Result<Value, String> {
    let id = r["id"].as_i64().unwrap_or_default();
    match r["op"].as_str() {
        Some(op) if op.contains("Plan") || op == "nextRuns" => plans(path, r),
        Some(op) if op.ends_with("Triage") => sorted(path, r),
        Some("scan") => offline(path, r),
        // Seule commande qui ouvre des sockets. Voir .claude/skills/verify/moteurs.mjs.
        Some("visit") => {
            let checkpoint = path.with_extension("visit.sqlite");
            let progress = &mut |_, _: &str| {};
            let (args, login) = (r.get("args"), r["login"].as_str());
            crawl::scan(program(r), &checkpoint, args, login, &|| false, progress)
        }
        Some("insights") => insights::insights(&r["data"]),
        Some("frontier") => frontier.handle(r["data"].take()),
        Some("archive") => Ok(json!(history::archive(path, &r["data"])?)),
        Some("read") => history::read(path, id),
        Some("list") => history::list(path),
        Some("importList") => history::import_list(path),
        Some("importRead") => history::import_read(path, id),
        Some("remove") => history::remove(path, id).map(|_| Value::Null),
        Some("modes") => history::modes(path, r["seed"].as_str().unwrap_or_default()),
        Some("baseline") => {
            let series = history::Series {
                seed: r["seed"].as_str().unwrap_or_default().into(),
                mode: history::Mode::of(r),
                server: r["server"].as_str().map(String::from),
                total: r["total"].as_i64().unwrap_or_default(),
            };
            let before = r["before"].as_i64().unwrap_or(i64::MAX);
            Ok(json!(history::baseline(path, &series, before)?))
        }
        _ => Err("Commande inconnue.".into()),
    }
}

// Exclure la lecture de la requête, le décodage du protocole et l’envoi de
// la réponse. Les conversions propres au stockage SQLite restent mesurées.
fn reply(path: &Path, frontier: &mut Frontier, line: &str) -> Result<Value, String> {
    let mut request = serde_json::from_str(line).map_err(|_| "Requête invalide.")?;
    let start = Instant::now();
    let result = run(path, frontier, &mut request)?;
    let nanos = start.elapsed().as_nanos();
    let mut response = json!({"nanos": nanos});
    response["ok"] = result;
    Ok(response)
}

fn main() {
    let path = std::env::args_os()
        .nth(1)
        .expect("Chemin de la base de test");
    let mut frontier = Frontier::default();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let data = reply(Path::new(&path), &mut frontier, &line)
            .unwrap_or_else(|error| json!({"error": error}));
        println!("{data}");
    }
}
