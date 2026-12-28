#[cfg(feature = "test-webview")]
mod fixture;
mod service;
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult};
use serde_json::{json, Value};
use service::{call, Job, Tasks};
use sillage_core::{crawl, history, insights, private_file};
use std::fs::{self, OpenOptions};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::Arc;
#[cfg(feature = "test-webview")]
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Paramètres invalides.";
struct Paths {
    resources: PathBuf,
    db: PathBuf,
    legacy: PathBuf,
    checkpoint: PathBuf,
}

fn confirm(message: &str, action: &str) -> bool {
    // Put Cancel first. A default Return must never confirm deletion.
    let result = MessageDialog::new()
        .set_title("Sillage Native")
        .set_description(message)
        .set_buttons(MessageButtons::OkCancelCustom(
            "Annuler".into(),
            action.into(),
        ))
        .show();
    result == MessageDialogResult::Custom(action.into())
}
fn id(value: &Value) -> Result<i64> {
    value
        .as_i64()
        .filter(|n| (0..=9_007_199_254_740_991).contains(n))
        .ok_or_else(|| "Audit invalide.".to_string())
}
fn save(text: &str, name: &str, extension: &str) -> Result<Value> {
    let Some(path) = FileDialog::new()
        .set_file_name(format!("{name}.{extension}"))
        .add_filter(extension, [extension].as_slice())
        .save_file()
    else {
        return Ok(Value::Bool(false));
    };
    if path.is_symlink() || path.extension().and_then(|v| v.to_str()) != Some(extension) {
        return Err("Choisis un fichier du format proposé.".into());
    }
    private_file::write(&path, text.as_bytes())
        .map_err(|_| "Écriture impossible. Choisis un autre nom ou un autre dossier.")?;
    Ok(Value::Bool(true))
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
    fn clear(&self) -> Result<()> {
        for suffix in ["-wal", "-shm", "-journal", ""] {
            let path = self
                .checkpoint
                .with_file_name(format!("en-cours.sqlite{suffix}"));
            match fs::remove_file(path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("Suppression de la progression impossible.".into()),
            }
        }
        Ok(())
    }
    fn snapshot(&self, id: i64, data: Value) -> Result<Value> {
        let mut snapshot = json!({"id":id});
        snapshot["report"] = insights::insights(&data)?;
        snapshot["data"] = data;
        Ok(snapshot)
    }
    fn import(&self) -> Result<Value> {
        let message = concat!(
            "Copier les audits enregistrés dans Sillage classique ? Les originaux resteront intacts. ",
            "Les réglages, les comptes et les tâches planifiées ne seront pas copiés."
        );
        if !confirm(message, "Importer") {
            return Ok(Value::Null);
        }
        let items = history::import_list(&self.legacy)?;
        let prior = history::list(&self.db)?;
        let size = prior.as_array().ok_or(INVALID)?.len();
        for item in items.as_array().ok_or(INVALID)?.iter().rev() {
            let data = history::import_read(&self.legacy, id(&item["id"])?)?;
            history::archive(&self.db, &data)?;
        }
        let now = history::list(&self.db)?;
        Ok(json!(now
            .as_array()
            .ok_or(INVALID)?
            .len()
            .saturating_sub(size)))
    }

    fn run(&self, tasks: &Tasks, op: &str, args: Value) -> Result<Value> {
        if !args.is_array() || args.to_string().len() > 128 * 1024 {
            return Err(INVALID.into());
        }
        let simple = |action: &str, params: Value| {
            call(
                self,
                &Job::default(),
                action,
                params,
                Value::Null,
                Value::Null,
            )
        };
        match op {
            "progress" => Ok(tasks.progress()),
            "stop" => {
                if let Some(job) = tasks.active() {
                    job.cancel()
                }
                Ok(Value::Null)
            }
            "list" => history::list(&self.db),
            "open" => {
                let n = id(&args[0])?;
                self.snapshot(n, self.data(n)?)
            }
            "importHistory" => tasks.exclusive(|_| self.import()),
            "pending" => crawl::pending(&self.checkpoint),
            "providers" | "modelCatalog" | "ollamaModels" => simple(op, args),
            "mcpPaths" => Ok(json!({
                "node": self.resources.join("node"),
                "server": self.resources.join("sillage-mcp.cjs"),
                "history": self.db
            })),
            "discard" => tasks.exclusive(|_| {
                let prompt = "Supprimer la progression du crawl en pause ? Les audits archivés seront conservés.";
                if !confirm(prompt, "Supprimer") {
                    return Ok(Value::Bool(false));
                }
                self.clear()?;
                Ok(Value::Bool(true))
            }),
            "remove" => tasks.exclusive(|_| {
                let n = id(&args[0])?;
                let prompt = "Supprimer cet audit de Sillage Native ? Cette action est définitive et ne modifie aucun audit de Sillage classique.";
                if n > 0 && confirm(prompt, "Supprimer") {
                    history::remove(&self.db, n)?;
                }
                history::list(&self.db)
            }),
            "scan" | "resume" => tasks.exclusive(|job| {
                let input = (op == "scan").then_some(&args);
                #[cfg(feature="test-webview")]
                let data = fixture::scan(&self.renderer(), &self.checkpoint, input, job)?;
                #[cfg(not(feature="test-webview"))]
                let data = crawl::scan(
                    &self.renderer(),
                    &self.checkpoint,
                    input,
                    &|| job.cancelled(),
                    &mut |n, url| job.update(n, url),
                )?;
                if job.cancelled() {
                    return Err("Crawl suspendu.".into());
                }
                let n = history::archive(&self.db, &data)?;
                self.clear()?;
                self.snapshot(n, data)
            }),
            "ask" => tasks.exclusive(|job| {
                let data = self.data(id(&args[0])?)?;
                match call(self, job, op, args, data, Value::Null) {
                    Err(_) if job.cancelled() => Ok(json!({
                        "failure": { "kind": "cancelled", "message": "Demande arrêtée." }
                    })),
                    response => response,
                }
            }),
            "export" => {
                let data = self.data(id(&args[0])?)?;
                let text = serde_json::to_string_pretty(&data).map_err(|_| INVALID)?;
                save(&text, "sillage-audit", "json")
            }
            "saveReportFile" => {
                if args[2] != "html" {
                    return Err("Le PDF est disponible dans Sillage classique.".into());
                }
                let data = self.data(id(&args[0])?)?;
                let text = call(self, &Job::default(), op, args, data, Value::Null)?;
                save(text.as_str().ok_or(INVALID)?, "sillage-rapport", "html")
            }
            "loadRule" => {
                let selection = FileDialog::new().add_filter("JSON", &["json"]).pick_file();
                let Some(path) = selection else { return Ok(Value::Null) };
                if !path.is_file() || path.metadata().map_or(true, |m| m.len() > 65536) {
                    return Err("Sélectionne un fichier JSON de 64 Kio maximum.".into());
                }
                let text = fs::read_to_string(path).map_err(|_| INVALID)?;
                simple(op, json!([text]))
            }
            "saveRule" => {
                let text = simple(op, args)?;
                save(text.as_str().ok_or(INVALID)?, "sillage-regle", "json")
            }
            "differences" | "saveReport" => {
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
                let report = call(self, &Job::default(), op, args, current, old)?;
                if op == "differences" {
                    Ok(report)
                } else {
                    save(report.as_str().ok_or(INVALID)?, "sillage-comparaison", ext)
                }
            }
            #[cfg(feature = "test-webview")]
            "reply" => {
                println!("{args}");
                Ok(Value::Null)
            }
            _ => Err("Commande inconnue.".into()),
        }
    }
}

struct State {
    paths: Paths,
    tasks: Tasks,
    _lock: fs::File,
}

#[tauri::command]
async fn sillage(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<State>>,
    op: String,
    args: Value,
) -> Result<Value> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local(url.as_str())) {
        return Err("Origine non autorisée.".into());
    }
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || shared.paths.run(&shared.tasks, &op, args))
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
                app.path().data_dir()?.join("Sillage/sillage.sqlite"),
            );
            #[cfg(feature = "test-webview")]
            let (store, resources, legacy) = {
                // La personne travaille peut-être sur ce Mac. Elle ne voit pas la fenêtre d’essai.
                app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
                let temp = std::env::current_dir()?;
                (temp.join("db"), temp.clone(), temp.join("legacy.sqlite"))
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
                checkpoint: store.join("en-cours.sqlite"),
                legacy,
                resources,
            };
            app.manage(Arc::new(State {
                paths,
                tasks: Tasks::default(),
                _lock: guard,
            }));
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
                if let Some(job) = window.state::<Arc<State>>().tasks.active() {
                    job.cancel()
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Démarrage de Sillage Native impossible");
}
