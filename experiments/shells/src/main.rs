use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "bench", WebviewUrl::App("index.html".into()))
                .title("Sillage · Banc d’essai")
                .inner_size(1370.0, 865.0)
                .incognito(true)
                .disable_drag_drop_handler()
                .focused(false)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_navigation(|url| {
                    matches!(
                        url.as_str(),
                        "tauri://localhost" | "tauri://localhost/" | "tauri://localhost/index.html"
                    )
                })
                .on_document_title_changed(|window, title| {
                    if title == "SILLAGE_BENCH_READY" {
                        println!("SILLAGE_BENCH_READY");
                        window.app_handle().exit(0);
                    }
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Impossible de lancer le banc d’essai");
}
