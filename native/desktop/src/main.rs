mod awake;
#[cfg_attr(feature = "test-webview", allow(dead_code))]
mod dialogs;
#[cfg(feature = "test-webview")]
mod fixture;
mod google;
mod planner;
mod service;
#[cfg(not(feature = "test-webview"))]
use dialogs as host;
#[cfg(feature = "test-webview")]
use fixture as host;
use google::Google;
use serde_json::{json, Value};
use service::{call, Job, Kind, Tasks, FAILED};
use sillage_core::{crawl, history, insights, print, private_file, schedule, triage};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
#[cfg(feature = "test-webview")]
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Paramètres invalides.";
/// Une liste compte jusqu’à 9 999 adresses, et le tri d’un site 2 000 décisions.
const MAX_ARGS: usize = 16 * 1024 * 1024;
struct Paths {
    resources: PathBuf,
    db: PathBuf,
    plans: PathBuf,
    /// Tri de chaque site.
    triage: PathBuf,
    /// Dossier de Sillage classique, lu seulement pendant l’import.
    legacy: PathBuf,
    checkpoint: PathBuf,
    /// Progression d’une visite planifiée. Elle ne se reprend pas.
    automatic: PathBuf,
}

fn id(value: &Value) -> Result<i64> {
    value
        .as_i64()
        .filter(|n| (0..=9_007_199_254_740_991).contains(n))
        .ok_or_else(|| "Audit invalide.".to_string())
}
/// Fichier choisi par la personne, puis rempli. Elle répond avant que le contenu soit créé.
fn save_with(
    name: &str,
    extension: &str,
    contents: impl FnOnce() -> Result<Vec<u8>>,
) -> Result<Value> {
    let Some(path) = host::save(name, extension) else {
        return Ok(Value::Bool(false));
    };
    if path.is_symlink() || path.extension().and_then(|v| v.to_str()) != Some(extension) {
        return Err("Choisis un fichier du format proposé.".into());
    }
    private_file::write(&path, &contents()?)
        .map_err(|_| "Écriture impossible. Choisis un autre nom ou un autre dossier.")?;
    Ok(Value::Bool(true))
}
fn save(text: &str, name: &str, extension: &str) -> Result<Value> {
    save_with(name, extension, || Ok(text.into()))
}
/// Accès Google choisi par la personne. Son chemin ne va ni à la fenêtre, ni au service.
fn access(key: bool) -> Result<Value> {
    let selection = if key {
        host::open("Clé API PageSpeed · fichier texte", &["txt", "key"])
    } else {
        let title = "Compte de service JSON ou jeton OAuth temporaire";
        host::open(title, &["json", "txt"])
    };
    let Some(path) = selection else {
        return Ok(Value::Null);
    };
    private_file::read(&path, 65536)
        .map(Value::from)
        .map_err(|_| "Choisis un fichier local lisible de 64 Kio maximum.".into())
}

impl Paths {
    /// Programme qui affiche les pages dans WebKit. Voir native/render/main.swift.
    fn renderer(&self) -> PathBuf {
        self.resources.join("sillage-render")
    }
    fn data(&self, id: i64) -> Result<Value> {
        if id > 0 {
            return history::read(&self.db, id);
        }
        let name = if id == 0 {
            "demo.json"
        } else if id == -1 {
            "previous.json"
        } else {
            return Err(INVALID.into());
        };
        fs::read(self.resources.join(name))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(|| "Démonstration indisponible.".into())
    }
    /// Audit de référence de celui-ci, avec son numéro.
    fn previous(&self, id: i64, series: &history::Series) -> Result<Value> {
        let prior = if id == 0 {
            Some(-1)
        } else {
            history::previous(&self.db, series, id)?
        };
        if let Some(n) = prior {
            let mut result = json!({"id":n});
            result["data"] = self.data(n)?;
            Ok(result)
        } else {
            Ok(Value::Null)
        }
    }
    fn snapshot(&self, id: i64, data: Value) -> Result<Value> {
        let mut snapshot = json!({"id":id});
        snapshot["report"] = insights::insights(&data)?;
        snapshot["data"] = data;
        Ok(snapshot)
    }
    fn import(&self, window: &WebviewWindow) -> Result<Value> {
        let question = "Copier les audits, les visites planifiées et le tri de Sillage classique ?";
        let detail = "Les originaux resteront intacts. Les visites planifiées arriveront en pause, pour ne pas explorer deux fois le même site. Un site déjà trié ici garde son tri. Les réglages et les comptes ne seront pas copiés.";
        if !host::confirm(window, question, detail, "Importer") {
            return Ok(Value::Null);
        }
        let ids = |entries: &Value| -> Result<Vec<i64>> {
            let entries = entries.as_array().ok_or(INVALID)?.iter();
            entries.map(|entry| id(&entry["id"])).collect()
        };
        let source = self.legacy.join("sillage.sqlite");
        let known = ids(&history::list(&self.db)?)?;
        let mut copied = HashSet::new();
        for item in ids(&history::import_list(&source)?)?.into_iter().rev() {
            let data = history::import_read(&source, item)?;
            copied.insert(history::archive(&self.db, &data)?);
        }
        copied.retain(|id| !known.contains(id));
        let plans = schedule::import(&self.legacy.join("planification.sqlite"), &self.plans)?;
        let sites = triage::import(&self.legacy.join("tri.json"), &self.triage)?;
        Ok(json!({"audits": copied.len(), "plans": plans, "sites": sites}))
    }

    fn ask(&self, job: &Job, google: &Google, args: Value) -> Result<Value> {
        let n = id(&args[0])?;
        let data = self.data(n)?;
        let series = history::Series::of(&data)?;
        let mut request = json!({"op":"ask"});
        request["args"] = args;
        request["report"] = insights::insights(&data)?;
        request["google"] = google.report(n);
        request["data"] = data;
        let response = call(&self.resources, job, request, &|event, _| match event {
            "previous" => self.previous(n, &series),
            _ => Err(FAILED.into()),
        });
        if job.cancelled() {
            return Ok(json!({
                "failure": { "kind": "cancelled", "message": "Demande arrêtée." }
            }));
        }
        response
    }
    fn google(&self, window: &WebviewWindow, google: &Google, args: Value) -> Result<Value> {
        let n = id(&args[0])?;
        let answer = |event: &str, value: Value| match event {
            "read" => access(value == true),
            "confirm" => {
                let question = "Envoyer ces demandes à Google ?";
                let detail = value.as_str().ok_or(FAILED)?;
                Ok(host::confirm(window, question, detail, "Envoyer à Google").into())
            }
            "save" => {
                let part = |i: usize| value[i].as_str().ok_or(FAILED);
                save(part(0)?, part(1)?, part(2)?)
            }
            _ => Err(FAILED.into()),
        };
        google.run(
            n,
            &args[1],
            || self.data(n),
            |job, request| call(&self.resources, job, request, &answer),
        )
    }

    fn run(
        &self,
        window: &WebviewWindow,
        state: &Arc<State>,
        op: &str,
        args: Value,
    ) -> Result<Value> {
        if !args.is_array() || args.to_string().len() > MAX_ARGS {
            return Err(INVALID.into());
        }
        let State { tasks, google, .. } = &**state;
        let serve = |request: Value| {
            let refuse = |_: &str, _| Err(FAILED.into());
            call(&self.resources, &Job::default(), request, &refuse)
        };
        let simple = |op: &str, args: Value| serve(json!({"op":op,"args":args}));
        match op {
            "progress" => Ok(tasks.progress(Kind::Crawl)),
            // Une visite planifiée ne s’arrête que depuis son écran.
            "stop" => {
                tasks.cancel(&[Kind::Crawl, Kind::Other]);
                Ok(Value::Null)
            }
            "schedule" => planner::command(state, &args[0]),
            "triage" => {
                let seed = args[0].as_str().ok_or(INVALID)?;
                match args.get(1).filter(|next| !next.is_null()) {
                    Some(next) => triage::write(&self.triage, seed, next).map(|()| Value::Null),
                    None => triage::read(&self.triage, seed),
                }
            }
            "list" => history::list(&self.db),
            "modes" => history::modes(&self.db, args[0].as_str().ok_or(INVALID)?),
            "open" => {
                let n = id(&args[0])?;
                self.snapshot(n, self.data(n)?)
            }
            "importHistory" => tasks.run(Kind::Other, |_| self.import(window)),
            "pending" => crawl::pending(&self.checkpoint),
            "providers" | "modelCatalog" | "ollamaModels" => simple(op, args),
            "mcpPaths" => Ok(json!({
                "node": self.resources.join("node"),
                "server": self.resources.join("sillage-mcp.cjs"),
                "history": self.db
            })),
            "discard" => tasks.run(Kind::Other, |_| {
                let question = "Supprimer la progression du crawl en pause ?";
                let detail = "Les audits terminés resteront disponibles.";
                if !host::confirm(window, question, detail, "Supprimer") {
                    return Ok(Value::Bool(false));
                }
                crawl::clear(&self.checkpoint)?;
                Ok(Value::Bool(true))
            }),
            "remove" => tasks.run(Kind::Other, |_| {
                let n = id(&args[0])?;
                let question = "Supprimer cet audit de Sillage Native ?";
                let detail =
                    "Cette action est définitive et ne modifie aucun audit de Sillage classique.";
                if n > 0 && host::confirm(window, question, detail, "Supprimer") {
                    history::remove(&self.db, n)?;
                    google.forget(Some(n));
                }
                history::list(&self.db)
            }),
            "scan" | "resume" => tasks.run(Kind::Crawl, |job| {
                let input = (op == "scan").then_some(&args);
                // Il reste en mémoire. Ni les réglages d’une visite ni son audit ne le gardent.
                let login = input.map_or(&args[0], |args| &args[2]["login"]).as_str();
                #[cfg(feature = "test-webview")]
                let data = fixture::scan(&self.renderer(), &self.checkpoint, input, login, job)?;
                #[cfg(not(feature = "test-webview"))]
                let data = crawl::scan(
                    &self.renderer(),
                    &self.checkpoint,
                    input,
                    login,
                    &|| job.cancelled(),
                    &mut |n, url| job.update(n, url),
                )?;
                if job.cancelled() {
                    return Err("Crawl suspendu.".into());
                }
                let n = history::archive(&self.db, &data)?;
                crawl::clear(&self.checkpoint)?;
                self.snapshot(n, data)
            }),
            "ask" => tasks.run(Kind::Other, |job| self.ask(job, google, args)),
            "google" => self.google(window, google, args),
            "googleReport" => Ok(google.report(id(&args[0])?)),
            "export" => {
                let data = self.data(id(&args[0])?)?;
                let text = serde_json::to_string_pretty(&data).map_err(|_| INVALID)?;
                save(&text, "sillage-audit", "json")
            }
            "saveReportFile" => {
                let pdf = args[2] == "pdf";
                let extension = if pdf { "pdf" } else { "html" };
                let mut request = json!({"op":op});
                request["data"] = self.data(id(&args[0])?)?;
                request["args"] = args;
                save_with("sillage-rapport", extension, || {
                    let html = serve(request)?;
                    let html = html.as_str().ok_or(INVALID)?;
                    if pdf {
                        print::pdf(&self.renderer(), html)
                    } else {
                        Ok(html.into())
                    }
                })
            }
            "loadRule" => {
                let Some(path) = host::open("Charger une règle Sillage", &["json"]) else {
                    return Ok(Value::Null);
                };
                // Une règle peut être un lien vers celle d’un dépôt. Un accès Google, non.
                let text = fs::canonicalize(path)
                    .and_then(|path| private_file::read(&path, 65536))
                    .map_err(|_| "Sélectionne un fichier JSON de 64 Kio maximum.")?;
                simple(op, json!([text]))
            }
            "saveRule" => {
                let text = simple(op, args)?;
                save(text.as_str().ok_or(INVALID)?, "sillage-regle", "json")
            }
            "measures" => {
                let answer = |event: &str, value: Value| match event {
                    // Un audit supprimé entre-temps manque seulement à la courbe.
                    "audit" => Ok(value.as_i64().and_then(|n| self.data(n).ok()).into()),
                    _ => Err(FAILED.into()),
                };
                let request = json!({"op":op,"args":args});
                call(&self.resources, &Job::default(), request, &answer)
            }
            "differences" | "evolution" | "saveReport" => {
                let b = id(&args[0]["b"])?;
                let a = args[0]["a"].as_i64().ok_or(INVALID)?;
                let order = "Choisis deux audits dans l’ordre chronologique.";
                if !(b == 0 && a == -1 || a > 0 && b > 0 && a != b) {
                    return Err(order.into());
                }
                let ext = if args[2] == "csv" { "csv" } else { "json" };
                let (old, current) = (self.data(a)?, self.data(b)?);
                if (old["created"].as_str(), a) >= (current["created"].as_str(), b) {
                    return Err(order.into());
                }
                let mut request = json!({"op":op});
                request["args"] = args;
                request["data"] = current;
                request["previous"] = old;
                let report = serve(request)?;
                if op == "saveReport" {
                    save(report.as_str().ok_or(INVALID)?, "sillage-comparaison", ext)
                } else {
                    Ok(report)
                }
            }
            #[cfg(feature = "test-webview")]
            "reply" => {
                println!("{args}");
                Ok(Value::Null)
            }
            #[cfg(feature = "test-webview")]
            "pilot" => fixture::pilot(window, &args),
            _ => Err("Commande inconnue.".into()),
        }
    }
}

struct State {
    paths: Paths,
    tasks: Tasks,
    google: Google,
    closed: AtomicBool,
    _lock: fs::File,
}
impl State {
    /// La fenêtre s’est fermée. Le programme s’arrête avec elle.
    fn closing(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.google.forget(None);
        self.tasks
            .cancel(&[Kind::Crawl, Kind::Planned, Kind::Other]);
    }
}

#[tauri::command]
async fn sillage(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<State>>,
    op: String,
    args: Value,
) -> Result<Value> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local(url.as_str())) {
        return Err("Origine non autorisée.".into());
    }
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || shared.paths.run(&window, &shared, &op, args))
        .await
        .map_err(|_| "Opération interrompue.")?
}
fn local(url: &str) -> bool {
    matches!(
        url,
        "tauri://localhost" | "tauri://localhost/" | "tauri://localhost/index.html"
    )
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![sillage])
        .setup(|app| {
            #[cfg(not(feature = "test-webview"))]
            let (store, resources, legacy) = (
                app.path().app_data_dir()?,
                app.path().resource_dir()?,
                app.path().data_dir()?.join("Sillage"),
            );
            #[cfg(feature = "test-webview")]
            let (store, resources, legacy) = {
                // La personne travaille peut-être sur ce Mac. Elle ne voit pas la fenêtre d’essai.
                app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
                let temp = std::env::current_dir()?;
                (temp.join("db"), temp.clone(), temp.join("classique"))
            };
            fs::create_dir_all(&store)?;
            let guard = OpenOptions::new()
                .create(true)
                .truncate(false)
                .mode(0o600)
                .write(true)
                .open(store.join("instance.lock"))?;
            if guard.try_lock().is_err() {
                app.handle().exit(0);
                return Ok(());
            }
            let paths = Paths {
                db: store.join("sillage.sqlite"),
                plans: store.join("planification.sqlite"),
                triage: store.join("tri.json"),
                checkpoint: store.join("en-cours.sqlite"),
                automatic: store.join("automatique.sqlite"),
                legacy,
                resources,
            };
            // Des planifications illisibles n’empêchent pas d’ouvrir Sillage. Leur écran le dira.
            let _ = crawl::clear(&paths.automatic);
            let _ = schedule::recover(&paths.plans, schedule::CLOSED);
            let state = Arc::new(State {
                paths,
                tasks: Tasks::default(),
                google: Google::default(),
                closed: AtomicBool::new(false),
                _lock: guard,
            });
            app.manage(state.clone());
            planner::watch(state);
            let builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Sillage Native · Bêta")
                    .inner_size(1370., 865.)
                    .min_inner_size(1080., 680.)
                    .disable_drag_drop_handler()
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_navigation(|url| local(url.as_str()));
            #[cfg(feature = "test-webview")]
            let builder = builder
                .incognito(true)
                .focused(false)
                .visible(false)
                // Sans cela, macOS peut suspendre une page que personne ne voit.
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .initialization_script(fixture::script())
                .on_document_title_changed(|win, title| {
                    if title.starts_with("SILLAGE_TEST_") {
                        println!("{title}");
                        if title != "SILLAGE_TEST_OK" {
                            eprintln!("{title}");
                        }
                        win.app_handle().exit(0);
                    }
                });
            let _window = builder.build()?;
            #[cfg(feature = "test-webview")]
            fixture::listen(_window);
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Arc<State>>().close();
            }
        })
        .run(tauri::generate_context!())
        .expect("Démarrage de Sillage Native impossible");
}
