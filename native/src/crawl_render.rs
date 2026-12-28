//! Rendu JavaScript facultatif. Un programme à part, native/render/main.swift, exécute la page dans
//! WebKit, une ligne JSON à la fois. Il reçoit le HTML déjà lu et demande ses scripts au moteur, seul
//! à parler au site. Mêmes règles que rendered() dans src/crawler.ts.
use super::{charset, Robots, Transport, INVALID, PAUSED};
use crate::http::{web_address, Kind, Network, MAX_BYTES};
use crate::server::home;
use encoding_rs::UTF_8;
use serde::{de::IgnoredAny, Deserialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, DirBuilder};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{self, Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};
use url::Url;

const UNAVAILABLE: &str = "Le rendu JavaScript ne démarre pas sur ce Mac. Relance la visite, ou décoche-le dans les options du crawl.";
/// Démarrage de WebKit et page d’essai. Un Mac très chargé peut prendre plusieurs secondes.
const START: Duration = Duration::from_secs(30);
/// Le programme s’arrête de lui-même à la fin du temps prévu. Au-delà, il est abandonné.
const GRACE: Duration = Duration::from_secs(6);
/// Une page de 2 Mio dont chaque caractère serait écrit sous sa forme JSON la plus longue.
const MAX_LINE: u64 = 6 * MAX_BYTES as u64 + 1024;

/// Avec ces en-têtes, une page annonce qu’elle attend un morceau de page ou des données. Mêmes noms que
/// relay() dans src/crawler.ts. Rien d’autre ne part, ni cookie ni jeton.
const RELAYED: [&str; 6] = [
    "accept",
    "x-requested-with",
    "hx-request",
    "hx-target",
    "turbo-frame",
    "x-pjax",
];

type Stopped<'a> = dyn Fn() -> bool + 'a;

/// Ce que les scripts d’une page peuvent demander, et le temps qu’ils ont pour finir.
struct Budget {
    requests: usize,
    bytes: usize,
    ms: u64,
}

impl Budget {
    // Un serveur de développement livre chaque module à part, sans le réduire.
    fn of(network: Network) -> Self {
        let (requests, mebi, ms) = match network {
            Network::Public => (12, 8, 24_000),
            _ => (2000, 128, 60_000),
        };
        Self {
            requests,
            bytes: mebi * 1024 * 1024,
            ms,
        }
    }
}

/// Script ou données demandés par la page, avec les en-têtes de son navigateur.
#[derive(Deserialize)]
struct Ask {
    url: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

impl Ask {
    fn relayed(&self) -> Vec<(String, String)> {
        let plain = |value: &str| {
            (1..=200).contains(&value.len()) && value.bytes().all(|b| (b' '..=b'~').contains(&b))
        };
        self.headers
            .iter()
            .map(|(name, value)| (name.to_ascii_lowercase(), value.clone()))
            .filter(|(name, value)| RELAYED.contains(&name.as_str()) && plain(value))
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Message {
    Ready(bool),
    Ask(Ask),
    Html(String),
    /// La page n’a pas pu finir. Le programme attend la suivante.
    Failed(IgnoredAny),
}

/// Un programme en marche. Le fermer arrête aussi WebKit.
struct Process {
    child: Child,
    input: ChildStdin,
    output: Receiver<Message>,
}

impl Process {
    fn start(program: &Path, folder: &Path) -> Option<Self> {
        let mut child = Command::new(program)
            .env_clear()
            .env("LANG", "fr_FR.UTF-8")
            // WebKit range ses fichiers dans le dossier personnel.
            .envs(["HOME", "CFFIXED_USER_HOME", "TMPDIR"].map(|name| (name, folder)))
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let input = child.stdin.take()?;
        let mut lines = BufReader::new(child.stdout.take()?);
        let (send, output) = channel();
        // Une lecture ne s’interrompt pas. À part, elle laisse la personne suspendre la visite.
        thread::spawn(move || {
            let mut line = Vec::new();
            while let Ok(1..) = (&mut lines).take(MAX_LINE).read_until(b'\n', &mut line) {
                let Ok(message) = serde_json::from_slice(&line) else {
                    break;
                };
                if send.send(message).is_err() {
                    break;
                }
                line.clear();
            }
        });
        Some(Self {
            child,
            input,
            output,
        })
    }

    fn send(&mut self, order: &Value) -> Option<()> {
        let line = format!("{order}\n");
        self.input.write_all(line.as_bytes()).ok()
    }

    /// Prochain message, absent si le programme s’est arrêté ou si personne ne l’attend plus.
    fn next(&self, stopped: &Stopped) -> Option<Message> {
        while !stopped() {
            match self.output.recv_timeout(Duration::from_millis(25)) {
                Ok(message) => return Some(message),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        None
    }

    /// Html ou Failed. Rien si le programme ne peut plus servir.
    fn page(
        &mut self,
        page: &Value,
        stopped: &Stopped,
        load: &mut dyn FnMut(&Ask) -> Option<Value>,
    ) -> Option<Message> {
        self.send(&json!({ "page": page }))?;
        loop {
            match self.next(stopped)? {
                Message::Ask(ask) => {
                    let resource = load(&ask).unwrap_or_else(|| json!({}));
                    self.send(&json!({ "resource": resource }))?;
                }
                Message::Ready(_) => return None,
                done => return Some(done),
            }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Un seul programme sert toute la visite. Une page qui l’occupe trop longtemps le fait remplacer.
pub(super) struct Renderer {
    program: PathBuf,
    /// Dossier personnel du programme. Il disparaît avec lui.
    folder: PathBuf,
    process: Option<Process>,
}

impl Renderer {
    /// Démarrer avant la visite. Sans WebKit, aucune de ses pages ne serait lue.
    pub(super) fn start(program: &Path, cancelled: &Stopped) -> Result<Self, String> {
        // Un arrêt brutal a pu laisser derrière lui un dossier du même nom.
        let id = process::id();
        let folder = (0..100)
            .map(|n| std::env::temp_dir().join(format!("sillage-rendu-{id}-{n}")))
            .find(|path| DirBuilder::new().mode(0o700).create(path).is_ok());
        let mut renderer = Self {
            program: program.into(),
            folder: folder.ok_or(UNAVAILABLE)?,
            process: None,
        };
        renderer.process = Some(renderer.ready(cancelled)?);
        Ok(renderer)
    }

    fn ready(&self, cancelled: &Stopped) -> Result<Process, String> {
        let end = Instant::now() + START;
        let stopped = || cancelled() || Instant::now() >= end;
        let process = Process::start(&self.program, &self.folder);
        match process.as_ref().and_then(|process| process.next(&stopped)) {
            Some(Message::Ready(true)) => process.ok_or(UNAVAILABLE.into()),
            _ if cancelled() => Err(PAUSED.into()),
            _ => Err(UNAVAILABLE.into()),
        }
    }

    /// HTML de la page une fois ses scripts exécutés, absent si elle n’a pas pu finir. Chaque script
    /// passe par le même client que les pages, avec les mêmes règles.
    pub(super) fn render(
        &mut self,
        url: &Url,
        html: &str,
        robots: &Robots,
        client: &mut Transport,
    ) -> Result<Option<String>, String> {
        let (links, cancelled) = (client.links, client.cancelled);
        // L’adresse du serveur, comme dans le navigateur de la personne.
        let address = match links {
            Some(links) => links.address(url).ok_or(INVALID)?,
            None => url.clone(),
        };
        let mut process = match self.process.take() {
            Some(process) => process,
            None => self.ready(cancelled)?,
        };
        let budget = Budget::of(client.network);
        let end = Instant::now() + Duration::from_millis(budget.ms) + GRACE;
        let stopped = || cancelled() || Instant::now() >= end;
        let (mut requests, mut bytes) = (0, 0);
        let load = &mut |ask: &Ask| {
            requests += 1;
            let target = home(links, web_address(&ask.url)?);
            if requests > budget.requests || stopped() || !robots.evaluate(&target).allowed {
                return None;
            }
            let reply = client.get(&target, Kind::Script(&ask.relayed())).ok()?;
            let mime = reply.headers.get("content-type").map_or("", |s| s);
            // Un nom inconnu empêche de lire une page, pas un fichier de la page.
            let encoding = charset(mime).unwrap_or(UTF_8);
            let (body, _) = encoding.decode_with_bom_removal(&reply.body);
            bytes += body.len();
            (bytes <= budget.bytes)
                .then(|| json!({ "status": reply.status, "type": mime, "body": body }))
        };
        let page = json!({
            "url": address.as_str(), "html": html,
            "requests": budget.requests, "bytes": budget.bytes, "ms": budget.ms
        });
        let done = process.page(&page, &stopped, load);
        if cancelled() {
            return Err(PAUSED.into());
        }
        // Un programme arrêté ou bloqué ne sert plus. La page suivante en démarre un neuf.
        if done.is_some() {
            self.process = Some(process);
        }
        Ok(match done {
            Some(Message::Html(html)) if html.len() <= MAX_BYTES => Some(html),
            _ => None,
        })
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        self.process = None;
        // Les autres programmes de WebKit s’arrêtent juste après le leur.
        for _ in 0..20 {
            if fs::remove_dir_all(&self.folder).is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{reply, temp, SEED};
    use super::super::{pending, simulate, Fetch};
    use super::*;
    use crate::http::Reply;
    use std::cell::RefCell;
    use std::os::unix::fs::PermissionsExt;

    const READY: &str = r#"echo '{"ready":true}'"#;
    const DONE: &str = r#"echo '{"html":"<h1>Rendu</h1>"}'"#;

    /// Dossier d’un programme de rendu fictif. Il note son dossier personnel et ce qu’il reçoit.
    struct Fake<'a>(&'a Path);

    impl Fake<'_> {
        /// Commandes jouées au démarrage, puis pour chaque page.
        fn write(&self, start: &str, page: &str) {
            let journal = self.0.join("journal");
            let _ = fs::remove_file(&journal);
            let note = format!("printf '%s\\n' \"$1\" >> '{}'", journal.display());
            let script = format!(
                "#!/bin/sh\nnote() {{ {note}; }}\nask() {{ echo '{{\"ask\":{{\"url\":\"'$1'\"}}}}'; read -r answer; }}\nnote \"$HOME\"\n{start}\nwhile read -r page; do\n{page}\ndone\n"
            );
            fs::write(self.path(), script).unwrap();
            let mode = fs::Permissions::from_mode(0o700);
            fs::set_permissions(self.path(), mode).unwrap();
        }

        fn path(&self) -> PathBuf {
            self.0.join("rendu")
        }

        /// Nombre de démarrages, puis lignes notées. Aucun dossier personnel ne reste.
        fn journal(&self) -> (usize, Vec<Value>) {
            let text = fs::read_to_string(self.0.join("journal")).unwrap_or_default();
            let (homes, notes): (Vec<_>, Vec<_>) = text.lines().partition(|l| l.starts_with('/'));
            assert!(homes.iter().all(|home| !Path::new(home).exists()));
            let notes = notes.iter().map(|line| serde_json::from_str(line).unwrap());
            (homes.len(), notes.collect())
        }

        /// Une visite, et les chemins demandés au site.
        fn visit(
            &self,
            args: &Value,
            answer: &dyn Fn(&Url) -> Reply,
        ) -> (Result<Value, String>, Vec<String>) {
            let paths = RefCell::new(Vec::new());
            let read = &mut |url: &Url, _: Kind| {
                paths.borrow_mut().push(url.path().to_owned());
                Ok(answer(url))
            };
            let program = self.path();
            let result = simulate(&program, None, Some(args), &|| false, &mut |_, _| {}, read);
            (result, paths.into_inner())
        }
    }

    fn fake(task: impl FnOnce(&Path, Fake)) {
        temp(|path| {
            task(path, Fake(path.parent().unwrap()));
            for name in ["rendu", "journal"] {
                let _ = fs::remove_file(path.with_file_name(name));
            }
        });
    }

    fn script(body: &str) -> Reply {
        let mime = "text/javascript; charset=utf-8";
        Reply {
            headers: [("content-type".into(), mime.into())].into(),
            ..reply(200, body)
        }
    }

    #[test]
    fn a_rendered_page_replaces_its_html_and_gets_its_scripts_from_the_crawler() {
        let site = |url: &Url| match url.path() {
            "/robots.txt" => reply(200, "User-agent: *\nDisallow: /interdit.js"),
            "/" => reply(200, "<title>Avant</title>"),
            "/app.js" => script("\u{feff}const titre = 'Été'"),
            "/relais" => reply(203, "<title>Relais</title>"),
            "/absente" => reply(404, "<title>Absente</title>"),
            path => panic!("{path}"),
        };
        let (own, online) = (
            json!([2000, 128 * 1024 * 1024, 60_000]),
            json!([12, 8 * 1024 * 1024, 24_000]),
        );
        for (origin, network, budget) in [
            ("https://site.test", None, &online),
            ("http://10.0.0.5", Some("private"), &own),
            ("https://preprod.test", Some("public"), &online),
        ] {
            fake(|_, fake| {
                // Seul le premier fichier vient du site et reste permis par robots.txt.
                let asked = ["/app.js", "/interdit.js"].map(|path| format!("{origin}{path}"));
                let asked = asked.into_iter().chain(["https://autre.test/x.js".into()]);
                let asks = asked.map(|url| format!("ask {url}; note \"$answer\"\n"));
                let html = "<h1>Rendu</h1><a href=/relais></a><a href=/absente></a>";
                let done = format!(r#"echo '{{"html":"{html}"}}'"#);
                let page = format!("note \"$page\"\n{}{done}", asks.collect::<String>());
                fake.write(READY, &page);
                let server = network.map(|network| json!({"origin": origin, "network": network}));
                let args = json!([SEED, 20, {"javascript": true, "server": server}]);
                let (data, paths) = fake.visit(&args, &site);
                let data = data.unwrap();
                let expected = ["/robots.txt", "/", "/app.js", "/relais", "/absente"];
                assert_eq!(paths, expected);
                assert_eq!(data["javascript"], true);
                assert_eq!(data["reasons"], json!([]));
                let home = &data["pages"][0];
                assert_eq!(json!([home["title"], home["h1"]]), json!(["", ["Rendu"]]));
                assert_eq!(home["http"]["bytes"], 20);
                // Seule une page en 200 est rendue.
                assert_eq!(data["pages"][1]["title"], "Relais");
                assert_eq!(data["pages"][2]["status"], 404);
                let (starts, notes) = fake.journal();
                assert_eq!((starts, notes.len()), (1, 4));
                let sent = &notes[0]["page"];
                assert_eq!(sent["url"], format!("{origin}/"));
                assert_eq!(sent["html"], "<title>Avant</title>");
                assert_eq!(
                    &json!([sent["requests"], sent["bytes"], sent["ms"]]),
                    budget
                );
                let mime = "text/javascript; charset=utf-8";
                let body = "const titre = 'Été'";
                let read = json!({"status": 200, "type": mime, "body": body});
                assert_eq!(notes[1]["resource"], read);
                assert_eq!(
                    notes[2..],
                    [json!({"resource": {}}), json!({"resource": {}})]
                );
            });
        }
    }

    #[test]
    fn a_page_tells_the_site_what_it_expects_and_nothing_else() {
        let ask: Ask = serde_json::from_value(json!({"url": "https://site.test/", "headers": {
            "Accept": "text/html", "HX-Request": "true", "hx-target": "liste",
            "Authorization": "Bearer a", "Cookie": "a=b", "Host": "autre.test", "Range": "bytes=0-1",
            "Turbo-Frame": "a\r\nHost: autre.test", "X-PJAX": "é", "X-Requested-With": "a".repeat(201)
        }}))
        .unwrap();
        let sent = ask.relayed();
        let sent: Vec<_> = sent.iter().map(|(name, value)| [name, value]).collect();
        assert_eq!(
            json!(sent),
            json!([
                ["accept", "text/html"],
                ["hx-request", "true"],
                ["hx-target", "liste"]
            ])
        );
    }

    #[test]
    fn a_fragment_keeps_the_encoding_of_its_answer() {
        fake(|_, fake| {
            fake.write(
                READY,
                &format!("ask https://site.test/morceau; note \"$answer\"\n{DONE}"),
            );
            let latin = b"<h1>\xc9t\xe9</h1>".to_vec();
            let modern = "<h1>Été</h1>".as_bytes().to_vec();
            for (mime, body) in [
                ("text/html; charset=ISO-8859-1", latin),
                ("text/html", modern.clone()),
                // Un navigateur ignore un nom inconnu.
                ("text/javascript; charset=inconnu", modern),
            ] {
                let site = |url: &Url| match url.path() {
                    "/morceau" => Reply {
                        headers: [("content-type".into(), mime.into())].into(),
                        body: body.clone(),
                        ..reply(200, "")
                    },
                    "/" => reply(200, "<title>Avant</title>"),
                    _ => reply(404, ""),
                };
                let args = json!([SEED, 1, {"javascript": true}]);
                assert_eq!(fake.visit(&args, &site).0.unwrap()["reasons"], json!([]));
                let (_, notes) = fake.journal();
                assert_eq!(notes.last().unwrap()["resource"]["body"], "<h1>Été</h1>");
            }
        });
    }

    #[test]
    fn a_page_that_cannot_be_rendered_fails_alone() {
        fake(|_, fake| {
            let pages = ["refusee", "plantee", "illisible", "gourmande", "suite"];
            let home = pages.map(|path| format!("<a href=/{path}></a>")).concat();
            let page = format!(
                r#"case "$page" in
                *'test/refusee"'*) echo '{{"failed":"navigation"}}';;
                *'test/plantee"'*) exit 1;;
                *'test/illisible"'*) echo 'bruit';;
                *'test/gourmande"'*)
                    i=0; while [ $i -lt 13 ]; do i=$((i+1)); ask https://site.test/$i.js; done
                    note "$answer"; echo '{{"failed":"ressource"}}';;
                *'test/suite"'*) {DONE};;
                *) echo '{{"html":"{home}"}}';;
                esac"#
            );
            fake.write(READY, &page);
            let (data, paths) =
                fake.visit(
                    &json!([SEED, 20, {"javascript": true}]),
                    &|url| match url.path() {
                        "/robots.txt" => reply(404, ""),
                        path if path.ends_with(".js") => script(""),
                        _ => reply(200, "<h1>Avant</h1>"),
                    },
                );
            let data = data.unwrap();
            let read: Vec<_> = data["pages"].as_array().unwrap().iter().collect();
            let errors: Vec<_> = read.iter().map(|page| &page["error"]).collect();
            assert_eq!(errors, ["", "render", "render", "render", "render", ""]);
            // Sans rendu complet, le HTML du serveur ne passe pas pour la page affichée.
            assert!(read[1..5]
                .iter()
                .all(|p| p["status"] == 200 && p["h1"] == json!([])));
            assert_eq!(read[5]["h1"], json!(["Rendu"]));
            assert_eq!(data["reasons"], json!(["render"]));
            assert_eq!(
                paths.iter().filter(|path| path.ends_with(".js")).count(),
                12
            );
            // Un programme neuf a remplacé celui qui s’est arrêté, puis celui qui divaguait.
            assert_eq!(fake.journal(), (3, vec![json!({"resource": {}})]));

            // La première page aussi est conservée. Le serveur a répondu.
            fake.write(READY, r#"echo '{"failed":"navigation"}'"#);
            let args = json!([SEED, 20, {"javascript": true}]);
            let (data, _) = fake.visit(&args, &|_| reply(200, ""));
            let data = data.unwrap();
            assert_eq!(data["pages"].as_array().unwrap().len(), 1);
            assert_eq!(data["pages"][0]["error"], "render");
        });
    }

    #[test]
    fn nothing_is_asked_to_the_site_without_a_renderer() {
        fake(|pending, fake| {
            let args = json!([SEED, 20, {"javascript": true}]);
            let refused = |starts| {
                let error = simulate(
                    &fake.path(),
                    Some(pending),
                    Some(&args),
                    &|| false,
                    &mut |_, _| panic!(),
                    &mut |url, _| panic!("{url}"),
                );
                assert_eq!(error.unwrap_err(), UNAVAILABLE);
                assert!(!pending.exists());
                assert_eq!(fake.journal().0, starts);
            };
            refused(0);
            for start in [r#"echo '{"ready":false}'"#, "exit 1", "echo bruit", DONE] {
                fake.write(start, "");
                refused(1);
            }
        });
    }

    #[test]
    fn suspending_does_not_wait_for_the_page_and_resuming_renders_it() {
        fake(|path, fake| {
            fake.write(READY, "note \"$page\"; exec /bin/sleep 60");
            let args = json!([SEED, 20, {"javascript": true}]);
            let site = &mut |url: &Url, _: Kind| {
                Ok(reply(if url.path() == "/" { 200 } else { 404 }, "Avant"))
            };
            // La personne suspend dès que le programme a reçu la page.
            let journal = fake.0.join("journal");
            let cancelled =
                || fs::read_to_string(&journal).is_ok_and(|text| text.contains("Avant"));
            let start = Instant::now();
            let progress = &mut |_, _: &str| {};
            let program = fake.path();
            let paused = simulate(
                &program,
                Some(path),
                Some(&args),
                &cancelled,
                progress,
                site,
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            assert!(start.elapsed() < Duration::from_secs(30));
            assert_eq!(fake.journal().0, 1);
            let saved = pending(path).unwrap();
            assert_eq!(
                (&saved["javascript"], &saved["total"]),
                (&json!(true), &json!(0))
            );
            // Sans programme, la reprise est refusée avant toute demande. La visite reste en pause.
            fs::remove_file(&program).unwrap();
            let silent = &mut |url: &Url, _: Kind| panic!("{url}");
            let mut resume =
                |read: &mut Fetch| simulate(&program, Some(path), None, &|| false, progress, read);
            assert_eq!(resume(silent).unwrap_err(), UNAVAILABLE);
            assert_eq!(pending(path).unwrap(), saved);
            fake.write(READY, DONE);
            let data = resume(site).unwrap();
            assert_eq!(data["javascript"], true);
            assert_eq!(data["pages"][0]["h1"], json!(["Rendu"]));
            // Une visite finie dont l’archivage a échoué n’a plus besoin du programme.
            fs::remove_file(&program).unwrap();
            assert_eq!(resume(silent).unwrap(), data);
            fs::remove_file(path).unwrap();
        });
    }
}
