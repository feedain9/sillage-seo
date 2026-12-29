//! WKWebView test builds only. Without SILLAGE_TEST_LIVE, no DNS or socket can be opened here.
use crate::{Job, Result, INVALID};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use serde_json::{json, Value};
use sillage_core::{
    crawl,
    http::{Error, Reply},
};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{LogicalSize, Manager, WebviewWindow};

/// Fenêtre pilotée par .claude/skills/verify. Ses visites passent par le vrai moteur. La variable
/// contient le script à lancer avant la page.
fn live() -> Option<String> {
    std::env::var("SILLAGE_TEST_LIVE").ok()
}

/// Personne ne voit cette fenêtre. Sa page doit se croire regardée, sinon elle ne relit plus rien.
const SHOWN: &str = "Object.defineProperty(document, 'hidden', { get: () => false });";

pub fn script() -> String {
    let steps = live();
    SHOWN.to_owned()
        + steps
            .as_deref()
            .unwrap_or(include_str!("../../../tooling/native-web-test.js"))
}

/// Chaque ligne reçue est un script, écrit comme une chaîne JSON. Il répond par la commande reply.
pub fn listen(window: WebviewWindow) {
    if live().is_none() {
        return;
    }
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(std::io::Result::ok) {
            let script: String = serde_json::from_str(&line).expect("Script illisible");
            window.eval(script).expect("Page indisponible");
        }
        // Le pilote est parti. Sa fenêtre ne lui survit pas.
        window.app_handle().exit(0);
    });
}

/// Réponses préparées pour les prochaines boîtes de dialogue. Sans réponse, la personne renonce.
struct Dialogs {
    answer: Option<String>,
    file: Option<String>,
    events: Vec<Value>,
}
static DIALOGS: Mutex<Dialogs> = Mutex::new(Dialogs {
    answer: None,
    file: None,
    events: Vec::new(),
});
fn prepared() -> MutexGuard<'static, Dialogs> {
    DIALOGS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Commande du pilote. Préparer une réponse, relire ce que les boîtes ont montré, photographier.
pub fn pilot(window: &WebviewWindow, args: &Value) -> Result<Value> {
    let text = args[1].as_str();
    let side = |i: usize| args[i].as_f64().ok_or(INVALID);
    let mut dialogs = prepared();
    let slot = match args[0].as_str() {
        Some("photo") => return photo(window, text.ok_or(INVALID)?, side(2)?, side(3)?),
        Some("size") => {
            let size = LogicalSize::new(side(1)?, side(2)?);
            let set = window.set_size(size).map(|()| Value::Null);
            return set.map_err(|error| error.to_string());
        }
        Some("events") => return Ok(std::mem::take(&mut dialogs.events).into()),
        Some("unused") => return Ok(json!(dialogs.answer.as_ref().or(dialogs.file.as_ref()))),
        Some("answer") => &mut dialogs.answer,
        Some("file") => &mut dialogs.file,
        _ => return Err(INVALID.into()),
    };
    if let Some(old) = slot {
        return Err(format!("« {old} » n’a pas servi."));
    }
    *slot = text.map(String::from);
    Ok(Value::Null)
}

/// La page telle que WebKit la dessine, un pixel par point, sans afficher la fenêtre.
fn photo(window: &WebviewWindow, path: &str, width: f64, height: f64) -> Result<Value> {
    let (done, wait) = channel();
    let path = path.to_owned();
    let scale = window.scale_factor().unwrap_or(1.0);
    let taken = window.with_webview(move |webview| unsafe {
        let save = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
            let Some(image) = image.as_ref() else { return };
            let tiff: Retained<AnyObject> = msg_send![image, TIFFRepresentation];
            let bitmap: Retained<AnyObject> =
                msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff];
            let options: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
            // 4 vaut NSBitmapImageFileTypePNG.
            let png: Retained<AnyObject> =
                msg_send![&bitmap, representationUsingType: 4usize, properties: &*options];
            let path = NSString::from_str(&path);
            let written: bool = msg_send![&png, writeToFile: &*path, atomically: true];
            let _ = done.send(written);
        });
        let shot: Retained<AnyObject> = msg_send![class!(WKSnapshotConfiguration), new];
        let page = NSRect::new(NSPoint::ZERO, NSSize::new(width, height));
        let _: () = msg_send![&shot, setRect: page];
        let points: Retained<AnyObject> =
            msg_send![class!(NSNumber), numberWithDouble: width / scale];
        let _: () = msg_send![&shot, setSnapshotWidth: &*points];
        let view = &*webview.inner().cast::<AnyObject>();
        let _: () =
            msg_send![view, takeSnapshotWithConfiguration: &*shot, completionHandler: &*save];
    });
    let written = wait.recv_timeout(Duration::from_secs(4));
    if taken.is_err() || written != Ok(true) {
        return Err("Photo impossible.".into());
    }
    Ok(Value::Null)
}

pub fn confirm(_window: &WebviewWindow, question: &str, detail: &str, action: &str) -> bool {
    let mut dialogs = prepared();
    let button = dialogs.answer.take().unwrap_or_else(|| "Annuler".into());
    if button != action && button != "Annuler" {
        eprintln!("Essai · bouton « {button} » absent de « {question} »");
    }
    let agreed = button == action;
    let event = json!({ "question": question, "detail": detail, "button": button });
    dialogs.events.push(event);
    agreed
}

pub fn open(title: &str, _extensions: &[&str]) -> Option<PathBuf> {
    let mut dialogs = prepared();
    let file = dialogs.file.take();
    let event = json!({ "title": title, "opened": file });
    dialogs.events.push(event);
    file.map(PathBuf::from)
}

pub fn save(name: &str, extension: &str) -> Option<PathBuf> {
    let folder = std::env::var_os("SILLAGE_TEST_SAVE").unwrap_or_default();
    let path = PathBuf::from(folder).join(format!("{name}.{extension}"));
    prepared().events.push(json!({ "saved": path }));
    Some(path)
}

pub fn allow_notifications() {}
pub fn notify(title: &str, text: &str) {
    prepared()
        .events
        .push(json!({ "notified": title, "text": text }));
}

/// Google simulé, s’il est à côté du service. Node remplace alors ses propres demandes.
pub fn preload(resources: &Path) -> Vec<PathBuf> {
    let fake = resources.join("google-fake.cjs");
    if fake.exists() {
        vec!["-r".into(), fake]
    } else {
        Vec::new()
    }
}

pub fn scan(
    program: &Path,
    path: &Path,
    args: Option<&Value>,
    login: Option<&str>,
    job: &Job,
) -> Result<Value> {
    let (cancelled, progress) = (|| job.cancelled(), &mut |n: usize, url: &str| {
        job.update(n, url)
    });
    if live().is_some() {
        return crawl::scan(program, path, args, login, &cancelled, progress);
    }
    simulate(program, path, args, login, &cancelled, progress)
}

/// Une visite planifiée porte sur un site en ligne. Celle d’un essai passe donc toujours par le site
/// simulé, même dans une fenêtre pilotée.
pub fn visit(
    program: &Path,
    path: &Path,
    args: &Value,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value> {
    simulate(program, path, Some(args), None, cancelled, progress)
}

/// Le réseau de reveil.test revient après quelques vérifications, comme à la sortie de veille.
static SILENT: AtomicUsize = AtomicUsize::new(0);
pub fn online() -> bool {
    true
}
pub fn resolves(seed: &str) -> bool {
    !seed.contains("//reveil.test/") || SILENT.fetch_add(1, Ordering::Relaxed) > 2
}

/// Visites de casse.test. Sa seconde page disparaît dès la deuxième, de quoi faire naître une alerte.
static BROKEN: AtomicUsize = AtomicUsize::new(0);
/// pause.test retient sa seconde page jusqu’à l’arrêt de la visite, 20 s au plus. Redemandée ensuite, elle
/// répond.
static STOPPED: AtomicBool = AtomicBool::new(false);

fn simulate(
    program: &Path,
    path: &Path,
    args: Option<&Value>,
    login: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value> {
    crawl::simulate(
        program,
        Some(path),
        args,
        login,
        cancelled,
        progress,
        &mut |url, _| {
            if url.host_str() == Some("erreur.test") {
                panic!("Erreur du programme, simulée");
            }
            // Ce site-là ne répond jamais. Sa visite échoue.
            if url.host_str() == Some("muet.test") {
                return Err(Error::Fetch);
            }
            let slow = url.host_str() == Some("pause.test") && url.path() == "/second";
            if slow && !STOPPED.swap(false, Ordering::Relaxed) {
                for _ in 0..800 {
                    if cancelled() {
                        STOPPED.store(true, Ordering::Relaxed);
                        return Err(Error::Cancelled);
                    }
                    std::thread::sleep(Duration::from_millis(25))
                }
            }
            let mut lost = false;
            if url.host_str() == Some("casse.test") {
                let visits = match url.path() {
                    "/robots.txt" => BROKEN.fetch_add(1, Ordering::Relaxed) + 1,
                    _ => BROKEN.load(Ordering::Relaxed),
                };
                lost = visits > 1 && url.path() == "/second";
            }
            let mut reply = Reply {
                status: 404,
                ..Default::default()
            };
            if !lost && !matches!(url.path(), "/robots.txt" | "/missing" | "/photo.jpg") {
                reply.status = 200;
                reply
                    .headers
                    .insert("content-type".into(), "text/html".into());
                let mut html = "<title>Page</title><p>Même article</p>".to_owned();
                if url.host_str() == Some("localhost") {
                    let path = url.path();
                    html.push_str(&format!(
                        r#"<link rel="canonical" href="https://sillage.test{path}">"#
                    ));
                }
                if url.host_str() == Some("rendu.test") {
                    html.push_str("<script src=/app.js></script>");
                }
                if url.path() == "/" {
                    html.push_str(
                        r#"<a href="/second"></a><a href="/missing"></a><img src="/photo.jpg" alt=""><a href="https://ailleurs.example/missing"></a>"#,
                    );
                }
                reply.body = html.into_bytes();
            }
            if url.path() == "/app.js" {
                let mime = "text/javascript".into();
                reply.headers.insert("content-type".into(), mime);
                reply.body = b"document.title = 'Titre du script'".to_vec();
            }
            Ok(reply)
        },
    )
}
