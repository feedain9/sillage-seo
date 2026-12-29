//! Accès et mesures Google de l’audit ouvert dans Outils. Ils ne quittent pas la mémoire de ce
//! processus et du service lancé pour chaque demande. Le déroulement est dans src/google-session.ts.
use crate::service::Job;
use crate::{Result, INVALID};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

struct Session {
    id: i64,
    audit: Value,
    /// Compte de service, jeton et clé. Jamais rendus à la fenêtre.
    access: Value,
    state: Value,
    job: Option<Arc<Job>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        if let Some(job) = &self.job {
            job.cancel()
        }
    }
}

/// Ce que ces mesures lisent d’un audit, soit GoogleAudit dans src/google-types.ts.
fn outline(data: &Value) -> Result<Value> {
    let page = |page: &Value| {
        json!({
            "url": page["url"],
            "status": page["status"],
            "error": page["error"],
            "contentType": page["contentType"],
            "title": page["title"],
            "h1": page["h1"],
            "noindex": page["noindex"],
            "canonical": page["canonical"],
            "redirect": page["redirect"]
        })
    };
    let pages = data["pages"].as_array().ok_or(INVALID)?;
    let mut audit = json!({
        "seed": data["seed"],
        "server": data["server"],
        "truncated": data["truncated"],
        "pages": pages.iter().map(page).collect::<Vec<_>>()
    });
    // Une visite de tout le site n’en a pas.
    if let Some(scope) = data.get("scope") {
        audit["scope"] = scope.clone();
    }
    Ok(audit)
}

fn request(id: i64, command: &Value, audit: &Value, session: Value) -> Value {
    json!({ "op": "google", "args": [id, command], "data": audit, "session": session })
}

/// Une session au plus, pour un seul audit.
#[derive(Default)]
pub struct Google(Mutex<Option<Session>>);
impl Google {
    fn lock(&self) -> MutexGuard<'_, Option<Session>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Arrêter et oublier la session de cet audit, ou celle en cours quel que soit son audit.
    pub fn forget(&self, id: Option<i64>) {
        self.lock().take_if(|s| id.is_none_or(|id| s.id == id));
    }

    /// Mesures de cet audit, pour le chat et les liens à ajouter. Vides tant que le panneau n’a pas servi.
    pub fn report(&self, id: i64) -> Value {
        let slot = self.lock();
        let session = slot.as_ref().filter(|s| s.id == id);
        session.map_or(Value::Null, |s| s.state["report"].clone())
    }

    /// `load` lit l’audit, `serve` confie une demande au service.
    pub fn run(
        &self,
        id: i64,
        command: &Value,
        load: impl FnOnce() -> Result<Value>,
        serve: impl Fn(&Job, Value) -> Result<Value>,
    ) -> Result<Value> {
        let action = command["action"].as_str().unwrap_or_default();
        let mut slot = self.lock();
        if action == "cancel" {
            let session = slot.as_ref().filter(|s| s.id == id);
            let session = session.ok_or("Aucune opération Google pour cet audit.")?;
            if let Some(job) = &session.job {
                job.cancel()
            }
            return Ok(session.state.clone());
        }
        // Ouvrir un autre audit arrête et oublie celui d’avant.
        slot.take_if(|s| s.id != id);
        let session = match &mut *slot {
            Some(session) => session,
            empty => {
                let audit = outline(&load()?)?;
                let status = json!({ "action": "status" });
                let start = request(id, &status, &audit, Value::Null);
                let mut value = serve(&Job::default(), start)?;
                empty.insert(Session {
                    id,
                    audit,
                    access: value["access"].take(),
                    state: value["state"].take(),
                    job: None,
                })
            }
        };
        if action == "status" {
            return Ok(session.state.clone());
        }
        if session.job.is_some() {
            return Err("Une opération Google est déjà en cours.".into());
        }
        let job = Arc::new(Job::default());
        session.job = Some(job.clone());
        let kept = json!({ "access": session.access, "report": session.state["report"] });
        let start = request(id, command, &session.audit, kept);
        // Pendant la demande, la fenêtre doit pouvoir l’arrêter et le chat lire les mesures.
        drop(slot);
        let result = serve(&job, start);
        let mut slot = self.lock();
        let ours = |s: &&mut Session| s.job.as_ref().is_some_and(|other| Arc::ptr_eq(other, &job));
        let session = slot.as_mut().filter(ours);
        let Some(session) = session else {
            // Un autre audit a pris la place. Le résultat ne lui appartient pas.
            return Err("Analyse interrompue.".into());
        };
        session.job = None;
        let mut value = result?;
        let state = value["state"].take();
        session.access = value["access"].take();
        session.state = state.clone();
        // Ce message répond à la demande. Rouvrir le panneau ne doit pas le répéter.
        session.state["message"] = Value::Null;
        Ok(state)
    }
}
