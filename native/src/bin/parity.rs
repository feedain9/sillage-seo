//! Test driver, never embedded in the desktop app. The database is a test fixture.
use serde_json::{json, Value};
use sillage_core::{frontier::Frontier, history, insights};
use std::io::{self, BufRead};
use std::path::Path;
use std::time::Instant;

fn run(path: &Path, frontier: &mut Frontier, r: &mut Value) -> Result<Value, String> {
    let id = r["id"].as_i64().unwrap_or_default();
    match r["op"].as_str() {
        Some("insights") => insights::insights(&r["data"]),
        Some("frontier") => frontier.handle(r["data"].take()),
        Some("archive") => Ok(json!(history::archive(path, &r["data"])?)),
        Some("read") => history::read(path, id),
        Some("list") => history::list(path),
        Some("importList") => history::import_list(path),
        Some("importRead") => history::import_read(path, id),
        Some("remove") => history::remove(path, id).map(|_| Value::Null),
        Some("baseline") => Ok(json!(history::baseline(
            path,
            r["seed"].as_str().unwrap_or_default(),
            r["javascript"].as_bool().unwrap_or(false),
            r["before"].as_i64().unwrap_or(i64::MAX)
        )?)),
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
