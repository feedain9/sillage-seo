//! Tri de chaque site, dans un fichier à côté de l’historique. Même contrat que src/triage-store.ts,
//! qui sait seul ce que veut dire chaque décision.
use crate::private_file;
use serde_json::{Map, Value};
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use url::Url;

type Result<T> = std::result::Result<T, String>;
type Sites = Map<String, Value>;

/// Taille du fichier, tous sites compris.
const MAX_BYTES: usize = 32 * 1024 * 1024;
const UNREADABLE: &str = "Le fichier tri.json, à côté de l’historique de Sillage, est illisible. Renomme-le pour repartir d’un tri vide.";
/// La fenêtre peut envoyer deux demandes à la fois. Chacune relit le fichier avant de le remplacer.
static WRITING: Mutex<()> = Mutex::new(());

/// Sites triés, par origine. Un fichier abîmé se dit, il ne passe jamais pour un premier tri.
fn load(path: &Path) -> Result<Sites> {
    match private_file::read(path, MAX_BYTES as u64) {
        Ok(text) => serde_json::from_str(&text).map_err(|_| UNREADABLE.into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Sites::new()),
        Err(_) => Err(UNREADABLE.into()),
    }
}

fn origin(seed: &str) -> Result<String> {
    Url::parse(seed)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(|url| url.origin().ascii_serialization())
        .ok_or_else(|| "Adresse du site invalide.".into())
}

/// Tri du site de cette adresse, ou null si la personne n’y a encore rien décidé.
pub fn read(path: &Path, seed: &str) -> Result<Value> {
    let key = origin(seed)?;
    Ok(load(path)?.remove(&key).unwrap_or_default())
}

fn change<T>(path: &Path, task: impl FnOnce(&mut Sites) -> Result<T>) -> Result<T> {
    let _turn = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut sites = load(path)?;
    let done = task(&mut sites)?;
    let mut text = Value::from(sites).to_string();
    text.push('\n');
    if text.len() > MAX_BYTES {
        return Err("Le tri de tes sites est trop gros.".into());
    }
    private_file::replace(path, text.as_bytes())
        .map_err(|_| "Le tri n’a pas pu s’enregistrer. Vérifie la place libre sur le disque.")?;
    Ok(done)
}

/// Remplacer le tri d’un site. Celui des autres reste tel quel.
pub fn write(path: &Path, seed: &str, triage: &Value) -> Result<()> {
    let key = origin(seed)?;
    if !["ignored", "done", "rules"]
        .iter()
        .all(|part| triage[part].is_array())
    {
        return Err("Le tri de ce site est illisible.".into());
    }
    change(path, |sites| {
        sites.insert(key, triage.clone());
        Ok(())
    })
}

/// Copier le tri de Sillage classique. Un site déjà trié ici garde le sien. Rend le nombre de sites copiés.
pub fn import(source: &Path, path: &Path) -> Result<usize> {
    let found = load(source)
        .map_err(|_| "Le tri de Sillage classique est illisible. Le reste est copié.")?;
    let known = load(path)?;
    let missing: Vec<_> = found
        .into_iter()
        .filter(|(site, _)| !known.contains_key(site))
        .collect();
    if missing.is_empty() {
        return Ok(0);
    }
    change(path, |sites| {
        let before = sites.len();
        for (site, triage) in missing {
            sites.entry(site).or_insert(triage);
        }
        Ok(sites.len() - before)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};

    const SITE: &str = "https://exemple.test/";

    fn temp(name: &str, task: impl FnOnce(&Path)) {
        let id = std::process::id();
        let dir = std::env::temp_dir().join(format!("sillage-tri-{id}-{name}"));
        fs::create_dir(&dir).unwrap();
        task(&dir);
        fs::remove_dir_all(&dir).unwrap();
    }
    fn sample(code: &str) -> Value {
        json!({"ignored": [{"code": code}], "done": [], "rules": []})
    }

    #[test]
    fn each_site_keeps_its_own_triage_in_a_private_file() {
        temp("sites", |dir| {
            let path = dir.join("tri.json");
            assert_eq!(read(&path, SITE).unwrap(), Value::Null);
            assert!(!path.exists());
            write(&path, SITE, &sample("broken_link")).unwrap();
            write(
                &path,
                "https://autre.test/fr/?a=1",
                &sample("title_missing"),
            )
            .unwrap();
            // Une autre page du même site a le même tri. Un autre protocole ou un autre port, non.
            let guide = read(&path, "https://exemple.test/guide").unwrap();
            assert_eq!(guide, sample("broken_link"));
            for elsewhere in ["http://exemple.test/", "https://exemple.test:8443/"] {
                assert_eq!(read(&path, elsewhere).unwrap(), Value::Null);
            }
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            // Aucun brouillon ne reste à côté.
            assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
            for seed in ["", "exemple.test", "file:///tmp"] {
                assert!(read(&path, seed).is_err(), "{seed}");
            }
            assert!(write(&path, SITE, &json!({"ignored": []})).is_err());
            assert_eq!(read(&path, SITE).unwrap(), sample("broken_link"));
        });
    }

    #[test]
    fn a_damaged_file_is_told_and_never_replaced() {
        temp("abime", |dir| {
            let path = dir.join("tri.json");
            for text in ["", "[]", "{\"https://exemple.test\"", "null"] {
                fs::write(&path, text).unwrap();
                assert_eq!(read(&path, SITE).unwrap_err(), UNREADABLE, "{text}");
                assert!(write(&path, SITE, &sample("noindex")).is_err());
                assert_eq!(fs::read_to_string(&path).unwrap(), text);
            }
            fs::remove_file(&path).unwrap();
            symlink(dir.join("ailleurs.json"), &path).unwrap();
            assert!(write(&path, SITE, &sample("noindex")).is_err());
            assert!(!dir.join("ailleurs.json").exists());
        });
    }

    #[test]
    fn two_windows_requests_do_not_lose_a_site() {
        temp("files", |dir| {
            let path = dir.join("tri.json");
            std::thread::scope(|scope| {
                for i in 0..8 {
                    let path = &path;
                    scope.spawn(move || {
                        let site = format!("https://site-{i}.test/");
                        write(path, &site, &sample("noindex")).unwrap();
                    });
                }
            });
            assert_eq!(load(&path).unwrap().len(), 8);
        });
    }

    #[test]
    fn importing_never_replaces_a_site_already_sorted_here() {
        temp("import", |dir| {
            let (classic, path) = (dir.join("classique.json"), dir.join("tri.json"));
            assert_eq!(import(&classic, &path).unwrap(), 0);
            assert!(!path.exists());
            write(&classic, SITE, &sample("broken_link")).unwrap();
            write(&classic, "https://autre.test/", &sample("noindex")).unwrap();
            write(&path, SITE, &sample("title_missing")).unwrap();
            let before = fs::read(&classic).unwrap();
            assert_eq!(import(&classic, &path).unwrap(), 1);
            assert_eq!(import(&classic, &path).unwrap(), 0);
            assert_eq!(read(&path, SITE).unwrap(), sample("title_missing"));
            let copied = read(&path, "https://autre.test/").unwrap();
            assert_eq!(copied, sample("noindex"));
            assert_eq!(fs::read(&classic).unwrap(), before);
            fs::write(&classic, "abîmé").unwrap();
            assert!(import(&classic, &path).unwrap_err().contains("classique"));
        });
    }
}
