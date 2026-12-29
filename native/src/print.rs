//! Rapport PDF. Le programme de native/render imprime le document de l’export HTML, sans script ni réseau.
use crate::webkit::Home;
use std::fs;
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

const FAILED: &str = "Le PDF n’a pas pu être créé. Réessaie, ou exporte le rapport en HTML.";
/// 500 URL prennent moins d’une seconde. Un Mac très chargé peut en demander beaucoup plus.
const LIMIT: Duration = Duration::from_secs(60);

pub fn pdf(program: &Path, html: &str) -> Result<Vec<u8>, String> {
    create(program, html, LIMIT).ok_or_else(|| FAILED.into())
}

fn create(program: &Path, html: &str, limit: Duration) -> Option<Vec<u8>> {
    let home = Home::new()?;
    fs::write(home.file("rapport.html"), html).ok()?;
    let mut program = home.start(program, &["pdf"])?;
    let end = Instant::now() + limit;
    let status = loop {
        match program.0.try_wait().ok()? {
            Some(status) => break status,
            None if Instant::now() < end => sleep(Duration::from_millis(20)),
            None => return None,
        }
    };
    let contents = fs::read(home.file("rapport.pdf")).ok()?;
    (status.success() && contents.starts_with(b"%PDF-")).then_some(contents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::Permissions;
    use std::os::unix::fs::PermissionsExt;

    /// Un programme fictif écrit son dossier dans un journal, puis joue ces commandes.
    fn printed(commands: &str) -> (Option<Vec<u8>>, String) {
        let folder = Home::new().unwrap();
        let [program, journal] = ["programme", "journal"].map(|name| folder.file(name));
        let note = format!("echo \"$1 $PWD $HOME\" > '{}'", journal.display());
        fs::write(&program, format!("#!/bin/sh\n{note}\n{commands}\n")).unwrap();
        fs::set_permissions(&program, Permissions::from_mode(0o700)).unwrap();
        let contents = create(&program, "<p>Été</p>", Duration::from_secs(2));
        (contents, fs::read_to_string(journal).unwrap())
    }

    #[test]
    fn a_report_is_printed_in_a_private_folder_that_disappears() {
        let (contents, journal) = printed("{ printf %%PDF-; cat rapport.html; } > rapport.pdf");
        assert_eq!(contents.unwrap(), "%PDF-<p>Été</p>".as_bytes());
        let [mode, folder, home] = journal.split_whitespace().collect::<Vec<_>>()[..] else {
            panic!("{journal}");
        };
        assert_eq!(mode, "pdf");
        assert!(folder.ends_with(home) && home.contains("/sillage-rendu-"));
        assert!(!Path::new(home).exists());
    }

    #[test]
    fn a_missing_broken_or_endless_document_is_refused() {
        let start = Instant::now();
        for commands in [
            "exit 0",
            "echo bruit > rapport.pdf",
            // Un document commencé puis abandonné.
            "printf %%PDF- > rapport.pdf; exit 1",
            "printf %%PDF- > rapport.pdf; exec /bin/sleep 60",
        ] {
            let (contents, journal) = printed(commands);
            assert_eq!(contents, None, "{commands}");
            assert!(!Path::new(journal.split_whitespace().last().unwrap()).exists());
        }
        assert!(start.elapsed() < Duration::from_secs(30));
        assert_eq!(pdf(Path::new("/absent"), "").unwrap_err(), FAILED);
    }
}
