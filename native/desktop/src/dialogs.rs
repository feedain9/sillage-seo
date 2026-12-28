//! Boîtes de dialogue de macOS. La fenêtre d’essai répond à leur place, voir fixture.rs.
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSModalResponse, NSWindow};
use objc2_foundation::NSString;
use rfd::FileDialog;
use std::path::PathBuf;
use std::sync::mpsc::channel;
use tauri::WebviewWindow;

/// Une question posée sur la fenêtre. Échap refuse, et aucune touche ne confirme.
pub fn confirm(window: &WebviewWindow, question: &str, detail: &str, action: &str) -> bool {
    let (answer, response) = channel();
    let parent = window.clone();
    let texts = [question, detail, action].map(String::from);
    let shown = window.run_on_main_thread(move || {
        let (Some(main), Ok(parent)) = (MainThreadMarker::new(), parent.ns_window()) else {
            return;
        };
        // La fenêtre AppKit de Tauri, toujours ouverte tant que ce fil lui appartient.
        let parent = unsafe { &*parent.cast::<NSWindow>() };
        let [question, detail, action] = texts.map(|text| NSString::from_str(&text));
        let alert = NSAlert::new(main);
        alert.setMessageText(&question);
        alert.setInformativeText(&detail);
        let cancel = alert.addButtonWithTitle(&NSString::from_str("Annuler"));
        cancel.setKeyEquivalent(&NSString::from_str("\u{1b}"));
        alert.addButtonWithTitle(&action);
        let done = RcBlock::new(move |button: NSModalResponse| {
            let _ = answer.send(button == NSAlertSecondButtonReturn);
        });
        alert.beginSheetModalForWindow_completionHandler(parent, Some(&done));
    });
    // Une fenêtre fermée avant la réponse n’a rien confirmé.
    shown.is_ok() && response.recv().unwrap_or(false)
}

pub fn open(title: &str, extensions: &[&str]) -> Option<PathBuf> {
    FileDialog::new()
        .set_title(title)
        .add_filter(title, extensions)
        .pick_file()
}

pub fn save(name: &str, extension: &str) -> Option<PathBuf> {
    FileDialog::new()
        .set_file_name(format!("{name}.{extension}"))
        .add_filter(extension, &[extension])
        .save_file()
}
