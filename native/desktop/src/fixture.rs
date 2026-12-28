//! WKWebView test builds only. Without SILLAGE_TEST_LIVE, no DNS or socket can be opened here.
use crate::{Job, Result};
use serde_json::Value;
use sillage_core::{
    crawl,
    http::{Error, Reply},
};
use std::path::Path;
use std::time::Duration;
use tauri::Manager;

/// Fenêtre pilotée par .claude/skills/verify. Ses visites passent par le vrai moteur. La variable
/// contient le script à lancer avant la page.
fn live() -> Option<String> {
    std::env::var("SILLAGE_TEST_LIVE").ok()
}

pub fn script() -> String {
    live().unwrap_or_else(|| include_str!("../../../tooling/native-web-test.js").into())
}

/// Chaque ligne reçue est un script, écrit comme une chaîne JSON. Il répond par la commande reply.
pub fn listen(window: tauri::WebviewWindow) {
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

pub fn scan(program: &Path, path: &Path, args: Option<&Value>, job: &Job) -> Result<Value> {
    if live().is_some() {
        let progress = &mut |n: usize, url: &str| job.update(n, url);
        return crawl::scan(program, path, args, &|| job.cancelled(), progress);
    }
    crawl::simulate(
        program,
        Some(path),
        args,
        &|| job.cancelled(),
        &mut |n, url| job.update(n, url),
        &mut |url, _| {
            if url.host_str() == Some("pause.test") && url.path() == "/second" {
                for _ in 0..60 {
                    if job.cancelled() {
                        return Err(Error::Cancelled);
                    }
                    std::thread::sleep(Duration::from_millis(25))
                }
            }
            let mut reply = Reply {
                status: 404,
                ..Default::default()
            };
            if !matches!(url.path(), "/robots.txt" | "/missing" | "/photo.jpg") {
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
                        r#"<a href="/second"></a><a href="/missing"></a><img src="/photo.jpg" alt="">"#,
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
