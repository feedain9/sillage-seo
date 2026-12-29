//! Fichiers que la personne choisit de lire ou d’enregistrer.
use std::fs::{metadata, File, Metadata, OpenOptions, Permissions};
use std::io::{ErrorKind, Read, Result, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

/// Lire un petit fichier de texte. Un lien, un tube, un dossier ou un fichier vide est refusé.
pub fn read(path: &Path, limit: u64) -> Result<String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let mut text = String::new();
    // Un octet de trop suffit à refuser, sans croire la taille annoncée.
    if !file.metadata()?.is_file()
        || file.take(limit + 1).read_to_string(&mut text)? == 0
        || text.len() as u64 > limit
    {
        return Err(ErrorKind::InvalidInput.into());
    }
    Ok(text)
}

/// Écrire un fichier lisible par la personne seule, même s’il en remplace un plus ouvert. Même
/// contrat que src/private-file.ts.
pub fn write(path: &Path, contents: &[u8]) -> Result<()> {
    let created = OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create_new(true)
        .open(path);
    let mut file = match created {
        Err(error) if error.kind() == ErrorKind::AlreadyExists => emptied(path)?,
        other => other?,
    };
    file.write_all(contents)
}

/// Remplacer d’un coup un fichier de Sillage. Une coupure laisse l’ancien intact.
pub fn replace(path: &Path, contents: &[u8]) -> Result<()> {
    let draft = path.with_extension(format!("{}.tmp", std::process::id()));
    let done = OpenOptions::new()
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .write(true)
        .create(true)
        .truncate(true)
        .open(&draft)
        .and_then(|mut file| {
            file.write_all(contents)?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&draft, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&draft);
    }
    done
}

/// Un fichier qui existe garde ses droits. Les réduire avant de le vider : refusé, il reste intact.
fn emptied(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    if let Err(error) = file.set_permissions(Permissions::from_mode(0o600)) {
        // Un disque réseau peut le refuser, même sur un fichier à soi. Continuer dans ce seul cas.
        if !mine(&file) {
            return Err(error);
        }
    }
    file.set_len(0)?;
    Ok(file)
}

/// Le fichier a le même propriétaire que le dossier personnel.
fn mine(file: &File) -> bool {
    let owner = |found: Result<Metadata>| found.ok().map(|m| m.uid());
    let home = std::env::var_os("HOME").and_then(|home| owner(metadata(home)));
    home.is_some() && owner(file.metadata()) == home
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_a_small_regular_file_is_read() {
        let id = std::process::id();
        let folder = std::env::temp_dir().join(format!("sillage-lecture-{id}"));
        fs::create_dir(&folder).unwrap();
        let path = folder.join("acces.txt");
        fs::write(&path, "jeton").unwrap();
        assert_eq!(read(&path, 5).unwrap(), "jeton");
        assert!(read(&path, 4).is_err());
        let link = folder.join("lien");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        // Personne n’écrira dans ce tube. L’ouvrir sans précaution attendrait toujours.
        let pipe = folder.join("tube");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        for refused in [&link, &pipe, &folder, &folder.join("absent")] {
            assert!(read(refused, 5).is_err(), "{refused:?}");
        }
        fs::write(&path, "").unwrap();
        assert!(read(&path, 5).is_err());
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_replaced_file_does_not_keep_its_open_permissions() {
        let id = std::process::id();
        let path = std::env::temp_dir().join(format!("sillage-export-{id}.csv"));
        let mode = || fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        write(&path, b"premier export, plus long").unwrap();
        assert!(mine(&File::open(&path).unwrap()));
        assert_eq!(mode(), 0o600);
        fs::set_permissions(&path, Permissions::from_mode(0o644)).unwrap();
        write(&path, b"second").unwrap();
        assert_eq!(
            (mode(), fs::read(&path).unwrap()),
            (0o600, b"second".to_vec())
        );
        // Un fichier à soi mais illisible, puis un lien dont la cible a disparu.
        fs::set_permissions(&path, Permissions::from_mode(0o200)).unwrap();
        write(&path, b"troisieme").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"troisieme");
        fs::remove_file(&path).unwrap();
        let link = path.with_extension("lien");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        write(&link, b"quatrieme").unwrap();
        assert_eq!(
            (mode(), fs::read(&path).unwrap()),
            (0o600, b"quatrieme".to_vec())
        );
        fs::remove_file(&link).unwrap();
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_file_of_another_account_open_to_all_is_refused() {
        // Ce fichier du système accepte toutes les écritures. Le compte root pourrait le changer.
        let open = Path::new("/dev/null");
        if !mine(&File::open(open).unwrap()) {
            assert!(write(open, b"audit").is_err());
        }
    }
}
