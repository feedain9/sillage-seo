//! A single request owns its Node subprocess. No HTTP listener, shell or user-supplied path.
use crate::{Paths, Result, INVALID};
use serde_json::{json, Value};
use sillage_core::frontier::Frontier;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

const FAILED: &str = "Le service local de Sillage ne répond pas.";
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
        let writer = pipe.as_mut().ok_or(FAILED)?;
        let line = serde_json::to_vec(value).map_err(|_| FAILED)?;
        writer
            .write_all(&line)
            .and_then(|_| writer.write_all(b"\n"))
            .map_err(|_| FAILED.to_owned())
    }
    pub fn cancel(&self) {
        self.cancelled
            .store(true, std::sync::atomic::Ordering::Release);
        let _ = self.send(&json!({"cancel":true}));
    }
    fn check(&self, scan: bool) -> Result<()> {
        if self.cancelled.load(std::sync::atomic::Ordering::Acquire) {
            return Err(if scan {
                "Crawl suspendu."
            } else {
                "Demande arrêtée."
            }
            .into());
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Tasks(Mutex<Option<Arc<Job>>>);
impl Tasks {
    pub fn active(&self) -> Option<Arc<Job>> {
        self.0.lock().ok()?.clone()
    }
    pub fn progress(&self) -> Value {
        self.active()
            .and_then(|job| job.progress.lock().ok().map(|p| p.clone()))
            .unwrap_or_default()
    }
    pub fn exclusive(&self, f: impl FnOnce(&Job) -> Result<Value>) -> Result<Value> {
        let job = Arc::new(Job::default());
        {
            let mut active = self.0.lock().map_err(|_| FAILED)?;
            if active.is_some() {
                return Err("Une opération est déjà en cours.".into());
            }
            *active = Some(job.clone());
        }
        let result = f(&job);
        self.0.lock().map_err(|_| FAILED)?.take();
        result
    }
}

pub fn call(
    paths: &Paths,
    job: &Job,
    op: &str,
    args: Value,
    data: Value,
    previous: Value,
) -> Result<Value> {
    let scan = matches!(op, "scan" | "resume");
    job.check(scan)?;
    let mut request = json!({"op":op,"checkpoint":paths.checkpoint});
    request["args"] = args;
    request["previous"] = previous;
    if op == "ask" {
        request["report"] = sillage_core::insights::insights(&data)?;
    }
    request["data"] = data;
    let mut command = Command::new(paths.resources.join("node"));
    command
        .arg(paths.resources.join("service.cjs"))
        .current_dir(&paths.resources)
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
    command.env("PATH", std::env::join_paths(search).map_err(|_| FAILED)?);
    let mut child = command.spawn().map_err(|_| FAILED)?;
    let result = (|| -> Result<Value> {
        *job.input.lock().map_err(|_| FAILED)? = child.stdin.take();
        let mut output = BufReader::new(child.stdout.take().ok_or(FAILED)?);
        let mut frontier = Frontier::default();
        let mut buffer = Vec::new();
        job.check(scan)?;
        job.send(&request)?;
        let id = request["args"][0].as_i64();
        let baseline = if op == "ask" {
            Some((
                request["data"]["seed"].as_str().ok_or(INVALID)?.to_string(),
                request["data"]["javascript"].as_bool().unwrap_or(false),
            ))
        } else {
            None
        };
        drop(request);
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
                Some("progress") if scan => {
                    *job.progress.lock().map_err(|_| FAILED)? = value;
                }
                Some("frontier") if scan => {
                    if !job.cancelled.load(std::sync::atomic::Ordering::Acquire) {
                        let response = frontier.handle(value)?;
                        job.send(&json!({"value":response}))?;
                    }
                }
                Some("previous") if op == "ask" => {
                    let (seed, js) = baseline.as_ref().ok_or(INVALID)?;
                    let previous = paths.previous(id.ok_or(INVALID)?, seed, *js)?;
                    job.send(&json!({"value":previous}))?;
                }
                Some("error") => {
                    job.check(scan)?;
                    return Err(value.as_str().unwrap_or(FAILED).to_owned());
                }
                Some("result") => {
                    job.check(scan)?;
                    return Ok(value);
                }
                _ => return Err(FAILED.into()),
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
