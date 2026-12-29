//! Lancement du programme de native/render, qui confie à WebKit les pages d’une visite et les rapports.
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{self, Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

/// Dossier personnel du programme, où WebKit range ses fichiers. Il disparaît avec lui.
pub(crate) struct Home(PathBuf);

impl Home {
    pub(crate) fn new() -> Option<Self> {
        // Un arrêt brutal a pu laisser derrière lui un dossier du même nom. Le compteur évite aussi
        // de reprendre celui d’un travail voisin.
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let id = process::id();
        (0..100)
            .map(|_| NEXT.fetch_add(1, Ordering::Relaxed))
            .map(|n| std::env::temp_dir().join(format!("sillage-rendu-{id}-{n}")))
            .find(|path| DirBuilder::new().mode(0o700).create(path).is_ok())
            .map(Self)
    }

    pub(crate) fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    pub(crate) fn start(&self, program: &Path, args: &[&str]) -> Option<Program> {
        Command::new(program)
            .args(args)
            .env_clear()
            .env("LANG", "fr_FR.UTF-8")
            .envs(["HOME", "CFFIXED_USER_HOME", "TMPDIR"].map(|name| (name, &self.0)))
            .current_dir(&self.0)
            // Ce tube se ferme avec Sillage. Le programme s’arrête alors et range son dossier.
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map(Program)
            .ok()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        // Les autres programmes de WebKit s’arrêtent juste après le leur.
        for _ in 0..20 {
            if fs::remove_dir_all(&self.0).is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Un programme en marche. Le fermer arrête aussi WebKit.
pub(crate) struct Program(pub(crate) Child);

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
