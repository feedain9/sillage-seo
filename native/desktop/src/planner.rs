//! Visites planifiées, tant que la fenêtre reste ouverte. Leurs règles sont dans
//! native/src/schedule.rs.
use crate::service::{call, Job, Kind, FAILED};
use crate::{host, Paths, Result, State};
use serde_json::{json, Value};
use sillage_core::{crawl, history, schedule, triage};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Url;

/// Ce qui touche au réseau. La fenêtre d’essai n’y touche jamais.
#[cfg(not(feature = "test-webview"))]
mod network {
    pub use sillage_core::crawl::planned as visit;
    pub use sillage_core::http::{online, resolves};
}
#[cfg(feature = "test-webview")]
use crate::fixture as network;

/// Temps entre deux vérifications. Un essai n’attend pas une demi-minute.
const PERIOD: Duration = if cfg!(feature = "test-webview") {
    Duration::from_millis(300)
} else {
    Duration::from_secs(30)
};
/// À la sortie de veille, les noms des sites mettent quelques secondes à répondre. Au-delà, le nom est
/// sans doute faux, et la visite doit le dire.
const PATIENCE: Duration = Duration::from_secs(120);
const CRASHED: &str = "Une erreur de Sillage a interrompu la visite.";

fn now() -> i64 {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH);
    elapsed.map_or(0, |time| time.as_millis() as i64)
}

/// Vérifier les échéances peu après l’ouverture, puis régulièrement.
pub fn watch(state: Arc<State>) {
    std::thread::spawn(move || {
        let mut silent = None;
        std::thread::sleep(PERIOD.min(Duration::from_secs(2)));
        while !state.closing() {
            settle(&state);
            check(&state, &mut silent);
            std::thread::sleep(PERIOD);
        }
    });
}

/// Une visite reste « en cours » si son résultat n’a pas pu s’écrire, par exemple sur un disque plein. Sa
/// place, libre, prouve que personne ne la fait.
fn settle(state: &State) {
    let plans = &state.paths.plans;
    let running = |visits: Vec<Value>| visits.iter().any(|visit| visit["state"] == "running");
    if schedule::list(plans).is_ok_and(running) {
        let _ = state.tasks.run(Kind::Planned, |_| {
            schedule::recover(plans, schedule::LOST).map(|()| Value::Null)
        });
    }
}

/// silent retient la visite dont le nom ne répond pas, et depuis quand.
fn check(state: &State, silent: &mut Option<(i64, Instant)>) {
    let due = schedule::due(&state.paths.plans, now()).ok().flatten();
    let due = due.and_then(|job| Some((job["id"].as_i64()?, job["seed"].as_str()?.to_owned())));
    let Some((id, seed)) = due else {
        *silent = None;
        return;
    };
    // Sans réseau, l’échéance attend. Elle ne se perd pas dans un échec.
    if !network::online() {
        *silent = None;
        return;
    }
    if !network::resolves(&seed) {
        let since = silent.filter(|(known, _)| *known == id);
        let (_, since) = *silent.insert(since.unwrap_or((id, Instant::now())));
        if since.elapsed() < PATIENCE {
            return;
        }
    }
    *silent = None;
    // Refusée pendant un crawl lancé à la main, elle repassera.
    let _ = visit(state, id, false, || {});
}

/// Demande de la fenêtre. Elle reçoit toujours l’état des visites.
pub fn command(state: &Arc<State>, input: &Value) -> Result<Value> {
    let plans = &state.paths.plans;
    let id = input["id"].as_i64().unwrap_or_default();
    match input["action"].as_str() {
        None => {}
        Some("run") => run(state, id)?,
        Some("stop") => {
            // La fenêtre a pu tarder à voir finir cette visite. Une autre a peut-être commencé.
            let mut visits = schedule::list(plans)?.into_iter();
            if visits.any(|visit| visit["id"] == id && visit["state"] == "running") {
                state.tasks.cancel(&[Kind::Planned]);
            }
        }
        Some(action) => {
            schedule::update(plans, input, now())?;
            // La personne sait pourquoi macOS le lui demande. Refusé, l’alerte reste dans la fenêtre.
            if action == "add" {
                host::allow_notifications();
            }
        }
    }
    let mut visits = schedule::list(plans)?;
    let read = state.tasks.progress(Kind::Planned);
    for visit in visits
        .iter_mut()
        .filter(|visit| visit["state"] == "running")
    {
        visit["read"] = read["total"].as_i64().unwrap_or_default().into();
    }
    Ok(visits.into())
}

/// Faire cette visite maintenant. La réponse part dès qu’elle est prise en charge.
fn run(state: &Arc<State>, id: i64) -> Result<()> {
    let (answer, answered) = channel();
    let state = state.clone();
    std::thread::spawn(move || {
        let taken = answer.clone();
        let result = visit(&state, id, true, || drop(taken.send(Ok(()))));
        // Un refus arrive avant la prise en charge. Après elle, plus personne n’attend.
        let _ = answer.send(result);
    });
    answered.recv().map_err(|_| FAILED)?
}

/// asked dit que la personne la demande. taken est appelé quand la visite commence.
fn visit(state: &State, id: i64, asked: bool, taken: impl FnOnce()) -> Result<()> {
    let State { paths, tasks, .. } = state;
    let visited = tasks.run(Kind::Planned, |job| {
        let plan = schedule::claim(&paths.plans, id, asked, now())?;
        taken();
        // Une erreur du programme se dit aussi. Les visites suivantes auront lieu.
        let explore = || explore(paths, &plan, job);
        let result = catch_unwind(AssertUnwindSafe(explore)).unwrap_or(Err(CRASHED.into()));
        let cleared = crawl::clear(&paths.automatic);
        // Elle reste « en cours ». La prochaine ouverture dira que la fermeture l’a interrompue.
        if state.closing() {
            return Ok(Value::Null);
        }
        let result = result.unwrap_or_else(|message| match job.cancelled() {
            true => json!({"message": "Visite arrêtée."}),
            false => json!({"message": message, "alert": {"text": message}}),
        });
        let done = schedule::finish(&paths.plans, id, &result, now())?;
        tell(&plan, &done);
        cleared.map(|()| Value::Null)
    });
    visited.map(drop)
}

/// Prévenir la personne. Un même problème ne se répète pas chaque jour. Quand elle regarde déjà Sillage,
/// macOS ne montre rien.
fn tell(plan: &Value, done: &Value) {
    let alert = &done["alert"];
    let site = done["seed"].as_str().and_then(|seed| Url::parse(seed).ok());
    let (Some(text), Some(site)) = (alert["text"].as_str(), site) else {
        return;
    };
    if alert["text"] == plan["alert"]["text"] {
        return;
    }
    // Les mêmes titres que alertTitle dans src/outcome.ts.
    let title = match alert["pair"].is_null() {
        true => "Visite en échec sur ",
        false => "Nouveau sur ",
    };
    host::notify(
        &(title.to_owned() + site.host_str().unwrap_or_default()),
        text,
    );
}

/// Audit auquel comparer cette visite. Un problème pas encore vu doit rester nouveau. La comparaison
/// repart alors de l’audit d’avant lui, s’il existe toujours.
fn reference(paths: &Paths, plan: &Value, audit: i64, data: &Value) -> Result<Value> {
    if let Some(kept) = plan["alert"]["pair"]["a"].as_i64() {
        if let Ok(data) = paths.data(kept) {
            let mut known = json!({"id": kept});
            known["data"] = data;
            return Ok(known);
        }
    }
    paths.previous(audit, &history::Series::of(data)?)
}

/// Faire la visite, l’enregistrer, puis la comparer. Rend de quoi écrire son résultat.
fn explore(paths: &Paths, plan: &Value, job: &Job) -> Result<Value> {
    crawl::clear(&paths.automatic)?;
    let data = network::visit(
        &paths.renderer(),
        &paths.automatic,
        &schedule::args(plan),
        &|| job.cancelled(),
        &mut |n, url| job.update(n, url),
    )?;
    if job.cancelled() {
        return Err(FAILED.into());
    }
    let audit = history::archive(&paths.db, &data)?;
    // L’audit est enregistré. Une comparaison impossible ne le perd plus.
    let read = data["pages"].as_array().map_or(0, Vec::len);
    let compared = reference(paths, plan, audit, &data).and_then(|mut known| {
        let seed = data["seed"].as_str().unwrap_or_default();
        // Le service refuse cette valeur, et le résultat dit alors que le tri est illisible.
        let triage = triage::read(&paths.triage, seed).unwrap_or(Value::Bool(false));
        let mut request = json!({"op":"outcome","args":[triage]});
        request["previous"] = known["data"].take();
        request["data"] = data;
        let answer = call(&paths.resources, job, request, &|_, _| Err(FAILED.into()))?;
        let mut result = json!({"message": answer["message"], "auditId": audit});
        // Comparé à un autre audit, celui-ci ne dit rien du problème déjà signalé.
        let wanted = &plan["alert"]["pair"]["a"];
        let elsewhere = !wanted.is_null() && *wanted != known["id"];
        result["uncertain"] = (answer["uncertain"] == true || elsewhere).into();
        if let Some(text) = answer["alert"].as_str() {
            result["alert"] = json!({"text": text, "pair": {"a": known["id"], "b": audit}});
        }
        Ok(result)
    });
    Ok(compared.unwrap_or_else(|_| {
        let message = format!("{read} URL · Comparaison indisponible");
        json!({"message": message, "auditId": audit, "uncertain": true})
    }))
}
