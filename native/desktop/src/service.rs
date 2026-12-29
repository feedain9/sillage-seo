//! A single request owns its Node subprocess. No HTTP listener, shell or user-supplied path.
use crate::awake::Awake;
use crate::Result;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub const FAILED: &str = "Le service local de Sillage ne répond pas.";
const MAX_LINE: u64 = 160 * 1024 * 1024;

#[derive(Default)]
pub struct Job {
    input: Mutex<Option<ChildStdin>>,
    progress: Mutex<Value>,
    cancelled: std::sync::atomic::AtomicBool,
}
impl Job {
    pub fn cancelled(&self) -> bool {
        self.cancelled.load(std::sync::atomic::Ordering::Acquire)
    }
    fn send(&self, value: &Value) -> Result<()> {
        let mut pipe = self.input.lock().map_err(|_| FAILED)?;
        write_line(pipe.as_mut().ok_or(FAILED)?, value)
    }
    pub fn cancel(&self) {
        self.cancelled
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = self.send(&json!({"cancel":true}));
    }
    pub fn update(&self, total: usize, url: &str) {
        if let Ok(mut progress) = self.progress.lock() {
            *progress = json!({"total":total,"url":url});
        }
    }
}

fn write_line(pipe: &mut ChildStdin, value: &Value) -> Result<()> {
    let mut line = serde_json::to_vec(value).map_err(|_| FAILED)?;
    line.push(b'\n');
    pipe.write_all(&line).map_err(|_| FAILED.to_owned())
}

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// Crawl lancé dans la fenêtre.
    Crawl,
    /// Visite planifiée. Elle peut durer une heure, et laisse utiliser le reste de Sillage.
    Planned,
    /// Question, import ou suppression.
    Other,
}

/// Travail en cours. Un seul crawl à la fois, et une seule demande de la fenêtre.
#[derive(Default)]
pub struct Tasks(Mutex<Vec<(Kind, Arc<Job>)>>);

impl Tasks {
    fn active(&self) -> MutexGuard<'_, Vec<(Kind, Arc<Job>)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
    pub fn progress(&self, kind: Kind) -> Value {
        let active = self.active();
        let job = active.iter().find(|(other, _)| *other == kind);
        job.and_then(|(_, job)| job.progress.lock().ok().map(|progress| progress.clone()))
            .unwrap_or_default()
    }
    pub fn cancel(&self, kinds: &[Kind]) {
        let active = self.active();
        let asked = active.iter().filter(|(kind, _)| kinds.contains(kind));
        let jobs: Vec<_> = asked.map(|(_, job)| job.clone()).collect();
        // Le service peut tarder à lire son arrêt. Personne ne l’attend.
        drop(active);
        jobs.iter().for_each(|job| job.cancel());
    }
    pub fn run(&self, kind: Kind, f: impl FnOnce(&Job) -> Result<Value>) -> Result<Value> {
        let job = Arc::new(Job::default());
        {
            let mut active = self.active();
            let apart = |other: Kind| {
                matches!(
                    (kind, other),
                    (Kind::Planned, Kind::Other) | (Kind::Other, Kind::Planned)
                )
            };
            match active.iter().find(|(other, _)| !apart(*other)) {
                Some((Kind::Planned, _)) => {
                    return Err("Une visite planifiée est en cours. Attends sa fin, ou arrête-la dans Outils → Planification.".into())
                }
                Some(_) => return Err("Une opération est déjà en cours.".into()),
                None => active.push((kind, job.clone())),
            }
        }
        // Libère la place même si le travail s’interrompt par une erreur du programme.
        let _place = Place(self, kind);
        let _awake = (kind != Kind::Other).then(Awake::new);
        f(&job)
    }
}

struct Place<'a>(&'a Tasks, Kind);
impl Drop for Place<'_> {
    fn drop(&mut self) {
        self.0.active().retain(|(kind, _)| *kind != self.1);
    }
}

/// Confier une demande au service. `answer` répond à ce qu’il demande en chemin.
pub fn call(
    resources: &Path,
    job: &Job,
    request: Value,
    answer: &dyn Fn(&str, Value) -> Result<Value>,
) -> Result<Value> {
    let mut command = Command::new(resources.join("node"));
    #[cfg(feature = "test-webview")]
    command.args(crate::fixture::preload(resources));
    command
        .arg(resources.join("service.cjs"))
        .current_dir(resources)
        .env_clear()
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in ["HOME", "USER", "TMPDIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR"] {
        if let Some(val) = std::env::var_os(key) {
            command.env(key, val);
        }
    }
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .ok_or(FAILED)?;
    let mut search = vec![
        ".local/bin",
        ".npm-global/bin",
        ".volta/bin",
        ".bun/bin",
        ".nvm/current/bin",
        ".local/share/fnm/aliases/default/bin",
    ]
    .into_iter()
    .map(|s| home.join(s))
    .collect::<Vec<_>>();
    search.extend(
        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(std::path::PathBuf::from),
    );
    // Une fenêtre d’essai ne trouve ni Codex ni Claude Code. Leurs comptes n’y servent pas.
    #[cfg(feature = "test-webview")]
    let search = ["/usr/bin"];
    command.env("PATH", std::env::join_paths(search).map_err(|_| FAILED)?);
    let mut child = command.spawn().map_err(|_| FAILED)?;
    let result = (|| -> Result<Value> {
        let mut input = child.stdin.take().ok_or(FAILED)?;
        let mut output = BufReader::new(child.stdout.take().ok_or(FAILED)?);
        let mut buffer = Vec::new();
        // La demande part avant que le tube soit partagé. Un arrêt ne peut donc pas la précéder.
        write_line(&mut input, &request)?;
        drop(request);
        *job.input.lock().map_err(|_| FAILED)? = Some(input);
        if job.cancelled() {
            job.cancel()
        }
        loop {
            buffer.clear();
            let len = (&mut output)
                .take(MAX_LINE)
                .read_until(b'\n', &mut buffer)
                .map_err(|_| FAILED)?;
            if len == 0 || buffer.last() != Some(&b'\n') {
                return Err(FAILED.into());
            }
            let mut msg: Value = serde_json::from_slice(&buffer).map_err(|_| FAILED)?;
            let value = msg["value"].take();
            match msg["event"].as_str() {
                Some("result") => return Ok(value),
                Some("error") => return Err(value.as_str().unwrap_or(FAILED).to_owned()),
                // Une demande arrêtée n’ouvre plus de boîte de dialogue. Le service rend son résultat.
                Some(_) if job.cancelled() => {}
                Some(event) => {
                    let sent = job.send(&json!({ "value": answer(event, value)? }));
                    // Arrêté pendant la boîte de dialogue, il l’a déjà rendu et n’écoute plus.
                    if !job.cancelled() {
                        sent?
                    }
                }
                None => return Err(FAILED.into()),
            }
        }
    })();
    if let Ok(mut input) = job.input.lock() {
        input.take();
    }
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait();
    if result.is_ok() && !status.is_ok_and(|s| s.success()) {
        return Err(FAILED.into());
    }
    result
}
