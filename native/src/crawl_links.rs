//! Liens vers d’autres sites. Chacun est demandé une seule fois par crawl, juste après la première page
//! qui l’affiche. Seul le statut de sa destination est lu, jamais son contenu. Même contrat que
//! src/link-check.ts.
use super::{decode, location, redirect, Fetch, Pace, Transport, INVALID, PAUSED};
use crate::html::technical::MAX_RESOURCES;
use crate::http::{Error, Kind, Network, Reply, Web};
use crate::robots::Rules;
use crate::server::unowned;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::Duration;
use url::{Origin, Url};

/// Sites contactés en même temps. Chacun ne reçoit qu’une requête à la fois.
const PARALLEL: usize = 6;
const MAX_HOPS: usize = 5;
const LONGEST_DELAY: u64 = 30_000;

/// robots, dns, tls ou fetch. Ce qui empêche de connaître la destination d’un lien.
type Cause = &'static str;

fn cause(error: Error) -> Cause {
    match error {
        Error::Dns => "dns",
        Error::Tls => "tls",
        _ => "fetch",
    }
}

/// Rythme d’un site, et la panne qui empêche de le redemander.
struct Line {
    pace: Pace,
    closed: Option<Cause>,
}

struct Site {
    line: Mutex<Line>,
    rules: OnceLock<Result<Rules, Cause>>,
}

impl Site {
    fn line(&self) -> MutexGuard<'_, Line> {
        lock(&self.line)
    }
}

type Sites = Mutex<HashMap<Origin, Arc<Site>>>;

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Une page ne choisit pas un port. Un nom de réseau local ou une adresse IP ne sont jamais demandés.
fn reachable(url: &Url) -> bool {
    url.port().is_none() && !unowned(url)
}

/// Demandes d’un fil, une à la fois. Les sites sont communs à tous les fils.
struct Worker<'a> {
    sites: &'a Sites,
    doubt: &'a AtomicBool,
    read: &'a mut Fetch<'a>,
    stopped: &'a dyn Fn() -> bool,
    live: bool,
}

impl Worker<'_> {
    fn site(&self, url: &Url) -> Arc<Site> {
        let mut sites = lock(self.sites);
        let site = sites.entry(url.origin()).or_insert_with(|| {
            Arc::new(Site {
                line: Mutex::new(Line {
                    pace: Pace::on(Network::Public),
                    closed: None,
                }),
                rules: OnceLock::new(),
            })
        });
        site.clone()
    }

    /// Une fois muet ou surchargé, un site n’est plus demandé.
    fn ask(&mut self, url: &Url, kind: Kind) -> Result<Reply, Cause> {
        let site = self.site(url);
        let mut line = site.line();
        if let Some(cause) = line.closed {
            return Err(cause);
        }
        if self.live {
            line.pace.wait(self.stopped).map_err(cause)?;
        }
        // Un robots.txt trop lourd une fois lu vaut une panne.
        let reply = (self.read)(url, kind).and_then(|reply| {
            decode(&reply.body, "")?;
            Ok(reply)
        });
        line.closed = match &reply {
            Ok(reply) if matches!(reply.status, 429 | 503) => Some("fetch"),
            Ok(_) => None,
            Err(error) => Some(cause(*error)),
        };
        if line.closed == Some("dns") {
            self.doubt.store(true, Relaxed);
        }
        reply.map_err(cause)
    }

    /// Une panne de robots.txt ferme le site. Son absence l’ouvre, comme pour Google.
    fn rules(&mut self, page: &Url) -> Result<Rules, Cause> {
        let robots = page.join("/robots.txt").map_err(|_| "fetch")?;
        let mut url = robots.clone();
        for _ in 0..=MAX_HOPS {
            if !reachable(&url) {
                return Err("robots");
            }
            let own = url.origin() == robots.origin();
            let reply = self.ask(&url, Kind::Resource);
            let reply = reply.map_err(|cause| if own { cause } else { "robots" })?;
            if reply.status == 429 || reply.status >= 500 {
                return Err("robots");
            }
            if let Some(next) = location(&url, &reply).filter(|_| redirect(reply.status)) {
                url = next;
                continue;
            }
            let found = (200..300).contains(&reply.status);
            let text = found.then(|| decode(&reply.body, "").unwrap_or_default());
            let rules = Rules::parse(&robots, &text.unwrap_or_default());
            let delay = rules.delay_ms();
            if delay > LONGEST_DELAY {
                return Err("robots");
            }
            self.site(&robots).line().pace.slow(delay);
            return Ok(rules);
        }
        Ok(Rules::parse(&robots, ""))
    }

    fn follow(&mut self, first: &Url) -> Result<u16, Cause> {
        let mut url = first.clone();
        for _ in 0..=MAX_HOPS {
            if !reachable(&url) {
                break;
            }
            let site = self.site(&url);
            let rules = site.rules.get_or_init(|| self.rules(&url));
            if !rules
                .as_ref()
                .map_err(|cause| *cause)?
                .allowed(url.as_str())
            {
                return Err("robots");
            }
            let reply = self.ask(&url, Kind::Link)?;
            match location(&url, &reply).filter(|_| redirect(reply.status)) {
                Some(next) => url = next,
                None => return Ok(reply.status),
            }
        }
        Err("fetch")
    }

    fn check(&mut self, url: &Url) -> Value {
        let found = self.follow(url);
        json!({"url": url.as_str(), "status": found.ok(), "error": found.err().unwrap_or_default()})
    }
}

pub(super) struct Outbound {
    /// Position de chaque lien dans l’ordre des contrôles.
    known: HashMap<String, usize>,
    sites: Sites,
    /// Un domaine vient de manquer. Sans connexion, ils manqueraient tous.
    doubt: AtomicBool,
    /// Une connexion par fil. Une simulation n’en ouvre aucune.
    webs: Vec<Web>,
}

impl Outbound {
    /// Une reprise retrouve les liens des pages déjà lues, dans le même ordre.
    pub(super) fn restore(pages: &[Value], live: bool) -> Result<Self, String> {
        let mut known = HashMap::new();
        for page in pages {
            let checked = page["outbound"]["checked"].as_array();
            for link in checked.into_iter().flatten() {
                let url = link["url"].as_str().unwrap_or_default();
                known.insert(url.to_owned(), known.len());
            }
        }
        let threads = if live { PARALLEL } else { 0 };
        Ok(Self {
            known,
            sites: Sites::default(),
            doubt: AtomicBool::default(),
            webs: (0..threads).map(|_| Web::new()).collect::<Result<_, _>>()?,
        })
    }

    /// Réponse de chaque lien. Ceux d’un même site se suivent. Les autres n’attendent pas.
    fn answers(
        &self,
        links: &[&Url],
        client: &mut Transport,
        visiting: &mut dyn FnMut(&str),
    ) -> Vec<Option<Value>> {
        let mut groups: Vec<Vec<usize>> = Vec::new();
        let mut places = HashMap::new();
        for (i, url) in links.iter().enumerate() {
            let place = *places.entry(url.origin()).or_insert(groups.len());
            if place == groups.len() {
                groups.push(Vec::new());
            }
            groups[place].push(i);
        }
        let mut found = vec![None; links.len()];
        let (sites, doubt, cancelled) = (&self.sites, &self.doubt, client.cancelled);
        if !client.live {
            let mut worker = Worker {
                sites,
                doubt,
                read: &mut |url, kind| (client.read)(url, kind),
                stopped: cancelled,
                live: false,
            };
            for i in groups.into_iter().flatten().take_while(|_| !cancelled()) {
                visiting(links[i].as_str());
                found[i] = Some(worker.check(links[i]));
            }
            return found;
        }
        let (next, stop) = (AtomicUsize::new(0), AtomicBool::new(false));
        let (send, events) = channel();
        thread::scope(|scope| {
            for web in self.webs.iter().take(groups.len()) {
                let send = send.clone();
                let (groups, next, stop) = (&groups, &next, &stop);
                scope.spawn(move || {
                    let stopped = || stop.load(Relaxed);
                    let mut worker = Worker {
                        sites,
                        doubt,
                        read: &mut |url, kind| web.get(url, kind, &stopped),
                        stopped: &stopped,
                        live: true,
                    };
                    while let Some(group) = groups.get(next.fetch_add(1, Relaxed)) {
                        for &i in group.iter().take_while(|_| !stopped()) {
                            // Le premier message annonce la demande, le second donne sa réponse.
                            let _ = send.send((i, None));
                            let _ = send.send((i, Some(worker.check(links[i]))));
                        }
                    }
                });
            }
            drop(send);
            loop {
                match events.recv_timeout(Duration::from_millis(25)) {
                    Ok((i, None)) => visiting(links[i].as_str()),
                    Ok((i, answer)) => found[i] = answer,
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if cancelled() {
                    stop.store(true, Relaxed);
                }
            }
        });
        found
    }

    /// Faux quand le site exploré ne répond plus. Un serveur local ou privé répond même sans Internet.
    fn online(start: &Url, client: &mut Transport) -> Result<bool, String> {
        if client.network != Network::Public {
            return Ok(true);
        }
        let robots = start.join("/robots.txt").map_err(|_| INVALID)?;
        match client.get(&robots, Kind::Link) {
            Ok(_) => Ok(true),
            Err(Error::Cancelled) => Err(PAUSED.into()),
            Err(_) => Ok(false),
        }
    }

    /// start est la page de départ du site exploré.
    pub(super) fn check(
        &mut self,
        page: &mut Value,
        outbound: &[Url],
        start: &Url,
        client: &mut Transport,
        visiting: &mut dyn FnMut(&str),
    ) -> Result<(), String> {
        let room = MAX_RESOURCES.saturating_sub(self.known.len());
        let room = if client.stop.is_some() { 0 } else { room };
        let fresh: Vec<_> = outbound
            .iter()
            .filter(|url| !self.known.contains_key(url.as_str()) && reachable(url))
            .take(room)
            .collect();
        let mut answers = self.answers(&fresh, client, visiting);
        if (client.cancelled)() {
            return Err(PAUSED.into());
        }
        // La connexion est perdue. Ces sites existent peut-être, et une autre page peut les redemander.
        if self.doubt.swap(false, Relaxed) && !Self::online(start, client)? {
            lock(&self.sites).retain(|_, site| site.line().closed != Some("dns"));
            for answer in answers.iter_mut().flatten() {
                if answer["error"] == "dns" {
                    answer["error"] = "fetch".into();
                }
            }
        }
        for url in fresh {
            self.known.insert(url.as_str().to_owned(), self.known.len());
        }
        let positions = outbound
            .iter()
            .filter_map(|url| self.known.get(url.as_str()));
        let mut used: Vec<_> = positions.copied().collect();
        used.sort_unstable();
        page["outbound"] = json!({
            "checked": answers, "used": used, "unchecked": outbound.len() - used.len()
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{reply, temp, SEED};
    use super::super::{pending, simulate};
    use super::*;
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::path::Path;
    use std::time::Instant;

    type Answer = Result<Reply, Error>;

    fn links(urls: &[&str]) -> Answer {
        let html = urls.iter().map(|url| format!("<a href='{url}'>Lien</a>"));
        Ok(reply(200, &html.collect::<String>()))
    }
    fn status(status: u16) -> Answer {
        Ok(reply(status, ""))
    }
    fn moved(to: &str) -> Answer {
        let mut reply = reply(302, "");
        reply.headers.insert("location".into(), to.into());
        Ok(reply)
    }

    /// Un site absent des adresses n’existe pas. Une adresse absente d’un site connu répond 404.
    struct Net {
        routes: Vec<(Url, Answer)>,
        calls: RefCell<Vec<String>>,
    }

    impl Net {
        fn new<const N: usize>(routes: [(&str, Answer); N]) -> Self {
            let site = Url::parse(SEED).unwrap();
            let routes = routes.map(|(url, answer)| (site.join(url).unwrap(), answer));
            Self {
                routes: routes.into(),
                calls: RefCell::default(),
            }
        }

        fn answer(&self, url: &Url, kind: Kind) -> Answer {
            self.calls.borrow_mut().push(url.to_string());
            let mut site = self
                .routes
                .iter()
                .filter(|(route, _)| route.origin() == url.origin())
                .peekable();
            site.peek().ok_or(Error::Dns)?;
            let found = site.find(|(route, _)| route == url);
            let mut answer = found.map_or(status(404), |(_, answer)| answer.clone())?;
            if kind == Kind::Link {
                answer.body.clear();
            }
            Ok(answer)
        }

        fn run(
            &self,
            path: Option<&Path>,
            args: Option<&Value>,
            cancelled: &dyn Fn() -> bool,
        ) -> Result<Value, String> {
            let read = &mut |url: &Url, kind: Kind| self.answer(url, kind);
            let program = Path::new("/absent");
            simulate(program, path, args, None, cancelled, &mut |_, _| {}, read)
        }

        fn visit(&self) -> Value {
            self.run(None, Some(&args(true)), &|| false).unwrap()
        }

        fn elsewhere(&self) -> Vec<String> {
            let calls = self.calls.take().into_iter();
            calls.filter(|url| !url.starts_with(SEED)).collect()
        }
    }

    fn args(external: bool) -> Value {
        json!([SEED, 30, {"javascript": false, "external": external}])
    }

    fn found(page: &Value) -> Vec<Value> {
        let checked = page["outbound"]["checked"].as_array().unwrap().iter();
        checked
            .map(|link| match &link["status"] {
                Value::Null => link["error"].clone(),
                status => status.clone(),
            })
            .collect()
    }

    #[test]
    fn each_link_is_asked_once_after_the_robots_file_of_its_site() {
        let robots = reply(200, "User-agent: SillageBot\nDisallow: /prive");
        let net = Net::new([
            (
                "/",
                links(&[
                    "/b",
                    "https://a.example/ok",
                    "https://a.example/perdu#x",
                    "https://b.example/prive",
                ]),
            ),
            (
                "/b",
                links(&[
                    "https://a.example/perdu",
                    "https://c.example/vieux",
                    "https://a.example/ok",
                ]),
            ),
            ("https://a.example/ok", status(200)),
            ("https://b.example/robots.txt", Ok(robots)),
            ("https://c.example/vieux", moved("https://a.example/ok")),
        ]);
        let crawl = net.visit();
        assert_eq!(
            net.elsewhere(),
            [
                "https://a.example/robots.txt",
                "https://a.example/ok",
                "https://a.example/perdu",
                "https://b.example/robots.txt",
                "https://c.example/robots.txt",
                "https://c.example/vieux",
                "https://a.example/ok",
            ]
        );
        assert_eq!(
            crawl["pages"][0]["outbound"],
            json!({
                "checked": [
                    {"url": "https://a.example/ok", "status": 200, "error": ""},
                    {"url": "https://a.example/perdu", "status": 404, "error": ""},
                    {"url": "https://b.example/prive", "status": null, "error": "robots"},
                ],
                "used": [0, 1, 2],
                "unchecked": 0,
            })
        );
        assert_eq!(
            crawl["pages"][1]["outbound"],
            json!({
                "checked": [{"url": "https://c.example/vieux", "status": 200, "error": ""}],
                "used": [0, 1, 3],
                "unchecked": 0,
            })
        );
        // Aucune page d’un autre site n’entre dans l’audit.
        assert_eq!(crawl["pages"].as_array().unwrap().len(), 2);
        assert_eq!(crawl["reasons"], json!([]));
        let silent = net.run(None, Some(&args(false)), &|| false).unwrap();
        assert!(net.elsewhere().is_empty() && silent["pages"][0].get("outbound").is_none());
    }

    #[test]
    fn a_private_name_another_port_or_a_sharing_button_is_never_asked() {
        let net = Net::new([
            (
                "/",
                links(&[
                    "https://reseau.example/partage?u=https%3A%2F%2Fsite.test%2Fpage",
                    "https://reseau.example/?text=Lire+https://site.test/+maintenant",
                    "http://localhost:3000/",
                    "http://192.168.1.1/",
                    "http://intranet/",
                    "https://a.example:8443/",
                    "https://a.example/?ref=site.test",
                    "mailto:nom@a.example",
                    "https://nom:mdp@a.example/",
                ]),
            ),
            ("https://a.example/?ref=site.test", status(200)),
        ]);
        let crawl = net.visit();
        assert_eq!(
            net.elsewhere(),
            [
                "https://a.example/robots.txt",
                "https://a.example/?ref=site.test"
            ]
        );
        assert_eq!(crawl["pages"][0]["outbound"]["unchecked"], 1);

        let net = Net::new([
            (
                "/",
                links(&[
                    "https://a.example/1",
                    "https://a.example/2",
                    "https://a.example/3",
                    "https://a.example/4",
                ]),
            ),
            (
                "https://a.example/1",
                moved("http://169.254.169.254/latest"),
            ),
            ("https://a.example/2", moved("http://localhost/")),
            ("https://a.example/3", moved("https://a.example:22/")),
            ("https://a.example/4", moved("/4")),
        ]);
        let crawl = net.visit();
        let asked = net.elsewhere();
        let own = |url: &String| url.starts_with("https://a.example/");
        assert!(asked.iter().all(own), "{asked:?}");
        assert_eq!(found(&crawl["pages"][0]), ["fetch"; 4]);
    }

    #[test]
    fn a_silent_or_overloaded_site_is_left_alone() {
        let net = Net::new([
            (
                "/",
                links(&[
                    "https://muet.example/1",
                    "https://muet.example/2",
                    "https://plein.example/1",
                    "https://plein.example/2",
                    "https://panne.example/1",
                    "https://perdu.example/",
                ]),
            ),
            ("https://muet.example/1", Err(Error::Fetch)),
            ("https://muet.example/2", status(200)),
            ("https://plein.example/1", status(429)),
            ("https://plein.example/2", status(200)),
            ("https://panne.example/robots.txt", status(503)),
            ("https://panne.example/1", status(200)),
        ]);
        let crawl = net.visit();
        assert_eq!(
            json!(found(&crawl["pages"][0])),
            json!(["fetch", "fetch", 429, "fetch", "robots", "dns"])
        );
        let asked = net.elsewhere();
        let pages = asked.iter().filter(|url| url.ends_with(['1', '2']));
        assert_eq!(pages.count(), 2, "{asked:?}");
        // La panne d’un autre site n’arrête pas la visite et ne rend pas l’audit partiel.
        assert_eq!(crawl["truncated"], false);
    }

    #[test]
    fn a_lost_connection_does_not_make_every_domain_missing() {
        // Le site exploré répond juste après. La connexion marche donc, et ce domaine manque vraiment.
        let robots = format!("{SEED}robots.txt");
        let net = Net::new([
            ("/", links(&["/b", "https://perdu.example/"])),
            ("/b", links(&["https://perdu.example/2"])),
        ]);
        let crawl = net.visit();
        assert_eq!(found(&crawl["pages"][0]), ["dns"]);
        assert_eq!(found(&crawl["pages"][1]), ["dns"]);
        let second = format!("{SEED}b");
        let missing = "https://perdu.example/robots.txt";
        // Un site qui manque n’est demandé, et sa disparition confirmée, qu’une fois.
        assert_eq!(
            net.calls.take(),
            [&robots, SEED, missing, &robots, &second].map(String::from)
        );

        // La connexion tombe après la première page et revient pour la seconde.
        let net = Net::new([
            (
                "/",
                links(&["/b", "https://a.example/1", "https://perdu.example/"]),
            ),
            (
                "/b",
                links(&["https://a.example/2", "https://perdu.example/2"]),
            ),
            ("https://a.example/2", status(200)),
        ]);
        let read = &mut |url: &Url, kind: Kind| {
            let asked = |page: &str| net.calls.borrow().iter().any(|url| url == page);
            if asked(SEED) && !asked(&second) && url.as_str() != second {
                return Err(Error::Dns);
            }
            net.answer(url, kind)
        };
        let (args, never, progress) = (args(true), || false, &mut |_: usize, _: &str| {});
        let program = Path::new("/absent");
        let crawl = simulate(program, None, Some(&args), None, &never, progress, read).unwrap();
        let answers = [0, 1].map(|i| found(&crawl["pages"][i]));
        assert_eq!(json!(answers), json!([["fetch", "fetch"], [200, "dns"]]));
    }

    #[test]
    fn robots_rules_are_read_where_the_site_redirects_them() {
        let rules = reply(200, "User-agent: *\nDisallow: /ferme");
        let net = Net::new([
            (
                "/",
                links(&["http://a.example/x", "http://a.example/ferme"]),
            ),
            (
                "http://a.example/robots.txt",
                moved("https://a.example/robots.txt"),
            ),
            ("https://a.example/robots.txt", Ok(rules)),
            ("http://a.example/x", moved("https://a.example/x")),
            ("https://a.example/x", status(410)),
        ]);
        let crawl = net.visit();
        assert_eq!(json!(found(&crawl["pages"][0])), json!([410, "robots"]));
        let closed = "http://a.example/ferme".to_owned();
        assert!(!net.elsewhere().contains(&closed));
    }

    #[test]
    fn a_pause_keeps_the_answers_already_received() {
        temp(|path| {
            let net = Net::new([
                (
                    "/",
                    links(&["/b", "https://a.example/1", "https://a.example/2"]),
                ),
                ("/b", links(&["https://a.example/2", "https://a.example/3"])),
                ("https://a.example/robots.txt", status(200)),
            ]);
            let paused = || net.calls.borrow().iter().any(|url| url.ends_with("/b"));
            let first = net.run(Some(path), Some(&args(true)), &paused);
            assert_eq!(first.unwrap_err(), PAUSED);
            assert_eq!(pending(path).unwrap()["external"], true);
            net.elsewhere();
            let crawl = net.run(Some(path), None, &|| false).unwrap();
            assert_eq!(
                net.elsewhere(),
                ["https://a.example/robots.txt", "https://a.example/3"]
            );
            assert_eq!(crawl["pages"][1]["outbound"]["used"], json!([1, 2]));
        });
    }

    #[test]
    fn a_crawl_checks_500_links_and_counts_the_others() {
        let urls: Vec<_> = (0..510).map(|i| format!("https://a.example/{i}")).collect();
        let mut home = vec!["/b"];
        home.extend(urls.iter().map(String::as_str));
        let net = Net::new([
            ("/", links(&home)),
            ("/b", links(&[&urls[0], &urls[509]])),
            ("https://a.example/robots.txt", status(404)),
        ]);
        let crawl = net.visit();
        assert_eq!(found(&crawl["pages"][0]).len(), 500);
        assert_eq!(crawl["pages"][0]["outbound"]["unchecked"], 10);
        assert_eq!(
            crawl["pages"][1]["outbound"],
            json!({"checked": [], "used": [0], "unchecked": 1})
        );
    }

    /// Un serveur local qui note l’heure de chaque demande et répond après une attente.
    fn slow(wait: Duration) -> (std::net::SocketAddr, Arc<Mutex<Vec<(Instant, String)>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let asked = Arc::<Mutex<Vec<_>>>::default();
        let noted = asked.clone();
        // Ce fil attend encore une connexion quand l’essai se termine. Il s’arrête avec lui.
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let lines = BufReader::new(&stream).lines().map_while(Result::ok);
                let head: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                lock(&noted).push((Instant::now(), head.join("\n")));
                thread::sleep(wait);
                let answer = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        (address, asked)
    }

    #[test]
    fn six_sites_answer_together_and_each_gets_one_request_at_a_time() {
        const WAIT: Duration = Duration::from_millis(150);
        let names: Vec<_> = (0..8).map(|i| format!("site{i}.example")).collect();
        let servers: Vec<_> = names.iter().map(|_| slow(WAIT)).collect();
        let known: Vec<_> = names
            .iter()
            .zip(&servers)
            .map(|(name, (address, _))| (name.as_str(), *address))
            .collect();
        let mut outbound = Outbound::restore(&[], true).unwrap();
        assert_eq!(outbound.webs.len(), PARALLEL);
        for web in &mut outbound.webs {
            *web = Web::resolved(&known);
        }
        // Deux liens par site, mélangés dans la page.
        let urls: Vec<_> = ["a", "b"]
            .iter()
            .flat_map(|path| {
                names
                    .iter()
                    .map(move |name| format!("http://{name}/{path}"))
            })
            .map(|url| Url::parse(&url).unwrap())
            .collect();
        let mut read = |_: &Url, _: Kind| panic!("le site exploré n’est pas demandé");
        let never = || false;
        let mut client = Transport::new(&mut read, &never, true, Network::Public);
        let mut page = json!({});
        let mut seen = Vec::new();
        let start = Instant::now();
        outbound
            .check(&mut page, &urls, &urls[0], &mut client, &mut |url| {
                seen.push(url.to_owned())
            })
            .unwrap();
        let taken = start.elapsed();
        assert_eq!(found(&page), [200; 16]);
        assert_eq!(page["outbound"]["used"], json!((0..16).collect::<Vec<_>>()));
        assert_eq!(seen.len(), 16);
        for (_, asked) in &servers {
            let asked = lock(asked);
            let paths: Vec<_> = asked
                .iter()
                .map(|(_, head)| &head[..head.find(" HTTP").unwrap()])
                .collect();
            assert_eq!(paths, ["GET /robots.txt", "GET /a", "GET /b"]);
            // Un site en ligne reçoit deux requêtes par seconde au plus.
            for pair in asked.windows(2) {
                let gap = pair[1].0 - pair[0].0;
                assert!(gap >= Duration::from_millis(480), "{gap:?}");
            }
            for (_, head) in asked.iter() {
                let head = head.to_ascii_lowercase();
                assert!(head.contains("user-agent: sillagebot/0.5"), "{head}");
                assert!(
                    !head.contains("authorization") && !head.contains("referer"),
                    "{head}"
                );
            }
        }
        // Huit sites l’un après l’autre prendraient plus de 9 s. Six ensemble, puis deux, moins de 3.
        assert!(taken < Duration::from_secs(5), "{taken:?}");

        // Suspendre n’attend pas la fin des demandes.
        let (address, _) = slow(Duration::from_secs(60));
        outbound.webs = vec![Web::resolved(&[("lent.example", address)])];
        let start = Instant::now();
        let stop = || start.elapsed() > Duration::from_millis(200);
        let mut client = Transport::new(&mut read, &stop, true, Network::Public);
        let lent = [Url::parse("http://lent.example/").unwrap()];
        let paused = outbound.check(&mut json!({}), &lent, &lent[0], &mut client, &mut |_| {});
        assert_eq!(paused.unwrap_err(), PAUSED);
        assert!(start.elapsed() < Duration::from_secs(2));
    }
}
