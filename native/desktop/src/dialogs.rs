//! Boîtes de dialogue et notifications de macOS. La fenêtre d’essai les remplace, voir fixture.rs.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSModalResponse, NSWindow};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
    UNUserNotificationCenter,
};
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

/// Notifications de Sillage. Hors d’une application empaquetée, macOS arrêterait le programme.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    NSBundle::mainBundle().bundleIdentifier()?;
    Some(UNUserNotificationCenter::currentNotificationCenter())
}

/// macOS pose la question la première fois, puis se souvient de la réponse.
fn authorized(then: impl Fn(&UNUserNotificationCenter) + 'static) {
    let Some(center) = center() else { return };
    let known = center.clone();
    let answered = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        if granted.as_bool() {
            then(&known);
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert,
        &answered,
    );
}

pub fn allow_notifications() {
    authorized(|_| {});
}

/// Rien ne quitte ce Mac. Un clic sur la notification ramène Sillage au premier plan.
pub fn notify(title: &str, text: &str) {
    let [title, text] = [title, text].map(NSString::from_str);
    authorized(move |center| {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&title);
        content.setBody(&text);
        // Deux notifications du même nom n’en font qu’une. La plus récente d’un site remplace l’autre.
        let request =
            UNNotificationRequest::requestWithIdentifier_content_trigger(&title, &content, None);
        center.addNotificationRequest_withCompletionHandler(&request, None);
    });
}
