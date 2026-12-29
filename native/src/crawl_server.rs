//! Préparer la visite d’un serveur de développement ou d’une préproduction, à partir des adresses
//! saisies. Les pages prennent l’adresse publique du site dès qu’elle est connue, pour que l’audit
//! se compare à celui du site en ligne. Même contrat que src/server.ts.
use super::{fill, location, receive, redirect, Fetch, Transport, INVALID, PAUSED};
use crate::http::{start_url, web_address, Error, Kind, INVALID as ADDRESS};
use crate::scope::Cleaner;
use crate::server::{self, check_login, served, Links, Server};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::net::SocketAddr;
use url::{Position, Url};

/// Vérifier que le serveur répond. La canonique de sa page de départ annonce souvent le site.
fn public_origin(
    server: &Server,
    links: &Links,
    mut url: Url,
    client: &mut Transport,
) -> Result<Option<String>, String> {
    let origin = &server.origin;
    for _ in 0..=5 {
        let reply = match client.get(&url, Kind::Html) {
            Ok(reply) => reply,
            Err(Error::Cancelled) => return Err(PAUSED.into()),
            Err(error @ (Error::Fetch | Error::Tls)) => return Err(server.silence(error)),
            // Trop lourde ou mal encodée, la page vient quand même d’un serveur qui répond.
            Err(_) => return Ok(None),
        };
        let status = reply.status;
        if status == 401 {
            return Err(client.refusal(&url));
        }
        if status == 403 {
            return Err(format!(
                "{origin} refuse l’accès à la page de départ (HTTP 403)."
            ));
        }
        if redirect(status) {
            let Some(target) = location(&url, &reply) else {
                return Ok(None);
            };
            let next = links.home(&target);
            let Some(next) = next.filter(|_| target.scheme() == links.server.scheme()) else {
                let target = target.origin().ascii_serialization();
                return Err(format!("{origin} redirige vers {target}. Indique cette adresse, ou corrige la configuration du serveur."));
            };
            url = next;
            continue;
        }
        let mut page = json!({});
        let html = receive(&mut page, &url, &reply);
        let reasons = &mut BTreeSet::new();
        let read =
            html.and_then(|html| fill(&mut page, &url, html, reasons, None, &Cleaner::default()));
        if status != 200 || read.is_err() {
            return Ok(None);
        }
        let path = |url: &Url| {
            let path = url.path();
            path.strip_suffix('/').unwrap_or(path).to_owned()
        };
        return Ok(page["canonical"]
            .as_str()
            .and_then(|canonical| start_url(canonical).ok())
            .filter(|canonical| links.home(canonical).is_none() && path(canonical) == path(&url))
            .map(|canonical| canonical.origin().ascii_serialization()));
    }
    Ok(None)
}

/// Dernière étape avant la visite. Un serveur local ou privé reçoit ici sa première requête.
pub fn open(
    mut server: Server,
    url: &str,
    login: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    read: &mut Fetch,
) -> Result<(String, Server), String> {
    if let Some(login) = login {
        check_login(login, &server.origin, server.network)?;
    }
    let (_, links) = served(&server.origin, &server)?;
    let start = web_address(url).ok_or(ADDRESS)?;
    let alone = links.home(&start);
    if alone.is_none() {
        start_url(start.as_str())?;
    } else if !server.own() {
        return Err(
            "Le serveur et le site ont la même adresse. Garde seulement celle du site.".into(),
        );
    }
    // Sur Internet, seul robots.txt autorise une lecture. La visite commence par lui.
    let site = if server.own() {
        let asked = links.address(&start).ok_or(ADDRESS)?;
        let mut client = Transport::new(read, cancelled, true, server.network);
        client.login = login.is_some();
        public_origin(&server, &links, asked, &mut client)?
    } else {
        None
    };
    let Some(alone) = alone else {
        return Ok((start.into(), server));
    };
    let Some(site) = site else {
        return Ok((alone.into(), server));
    };
    server.declared = true;
    Ok((format!("{site}{}", &alone[Position::BeforePath..]), server))
}

/// Origine seule, sans chemin. Le site et son serveur gardent les mêmes chemins.
fn server_origin(raw: &str) -> Result<String, String> {
    web_address(raw)
        .filter(|url| &url[Position::BeforePath..] == "/")
        .map(|url| url.origin().ascii_serialization())
        .ok_or_else(|| {
            "Indique l’adresse du serveur sans chemin, par exemple http://localhost:3000.".into()
        })
}

type Lookup<'a> = dyn Fn(&str) -> Result<Vec<SocketAddr>, Error> + 'a;

/// Serveur désigné par les adresses saisies. None pour un site en ligne.
fn find(url: &str, address: Option<&str>, lookup: &Lookup) -> Result<Option<Server>, String> {
    if let Some(raw) = address {
        return server::locate(&server_origin(raw)?, lookup).map(Some);
    }
    match server::locate(url, lookup) {
        Ok(server) => Ok(Some(server).filter(Server::own)),
        // Un site public injoignable garde son diagnostic habituel, établi pendant la visite.
        Err(_) if start_url(url).is_ok() => Ok(None),
        Err(error) => Err(error),
    }
}

/// Paramètres saisis dans la fenêtre. Le serveur y est une simple adresse. La visite demande aussi
/// son réseau, et l’adresse publique de ses pages.
pub(super) fn prepare(
    args: &Value,
    lookup: &Lookup,
    open: impl FnOnce(Server, &str) -> Result<(String, Server), String>,
) -> Result<Value, String> {
    let url = args[0].as_str().ok_or(INVALID)?;
    let address = match args[2].get("server") {
        None | Some(Value::Null) => None,
        Some(address) => Some(address.as_str().ok_or(INVALID)?),
    };
    let mut args = args.clone();
    if let Some(server) = find(url, address, lookup)? {
        let (seed, server) = open(server, url)?;
        args[0] = seed.into();
        args[2]["server"] = json!(server);
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::super::{pending, tests::simulate, MAX_BODY};
    use super::*;
    use crate::http::{Network, Reply};
    use std::cell::{Cell, RefCell};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    const SITE: &str = "https://exemple.test/";

    /// Une visite réelle, sans rendu JavaScript ni mot de passe.
    fn scan(
        path: &Path,
        args: Option<&Value>,
        cancelled: &dyn Fn() -> bool,
        progress: &mut dyn FnMut(usize, &str),
    ) -> Result<Value, String> {
        super::super::scan(Path::new("/absent"), path, args, None, cancelled, progress)
    }

    fn server(origin: &str, network: Network) -> Server {
        Server {
            origin: origin.into(),
            network,
            declared: false,
        }
    }

    fn reply(status: u16, body: &str) -> Reply {
        Reply {
            status,
            body: body.as_bytes().to_vec(),
            headers: [("content-type".into(), "text/html".into())].into(),
            ..Default::default()
        }
    }

    fn moved(to: &str) -> Reply {
        let mut reply = reply(302, "");
        reply.headers.insert("location".into(), to.into());
        reply
    }

    fn temp(name: &str, task: impl FnOnce(&Path)) {
        let id = std::process::id();
        let dir = std::env::temp_dir().join(format!("sillage-server-{id}-{name}"));
        std::fs::create_dir(&dir).unwrap();
        task(&dir.join("pending.sqlite"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Valeur d’un en-tête de la requête, vide s’il manque.
    fn header<'a>(lines: &'a [String], name: &str) -> &'a str {
        let mut fields = lines.iter().filter_map(|line| line.split_once(": "));
        fields
            .find(|(field, _)| field.eq_ignore_ascii_case(name))
            .map_or("", |(_, value)| value)
    }

    /// Vrai serveur HTTP sur cet ordinateur, une requête par connexion.
    fn serve<T>(
        answer: impl Fn(&str, &[String]) -> (&'static str, String) + Sync,
        visit: impl FnOnce(&str) -> T,
    ) -> (T, Vec<String>) {
        let listener = TcpListener::bind("[::1]:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin = format!("http://localhost:{}", listener.local_addr().unwrap().port());
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let requests = scope.spawn(|| {
                let mut paths = Vec::new();
                while !done.load(Ordering::Acquire) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        std::thread::sleep(Duration::from_millis(2));
                        continue;
                    };
                    stream.set_nonblocking(false).unwrap();
                    let lines: Vec<_> = BufReader::new(&stream)
                        .lines()
                        .map_while(Result::ok)
                        .take_while(|line| !line.is_empty())
                        .collect();
                    let path = lines[0].split(' ').nth(1).unwrap().to_owned();
                    let (head, body) = answer(&path, &lines);
                    let size = body.len();
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {head}\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n{body}"
                    );
                    paths.push(path);
                }
                paths
            });
            let result = visit(&origin);
            done.store(true, Ordering::Release);
            (result, requests.join().unwrap())
        })
    }

    fn addresses(data: &Value) -> Vec<&str> {
        let pages = data["pages"].as_array().unwrap();
        pages.iter().map(|p| p["url"].as_str().unwrap()).collect()
    }

    #[test]
    fn the_window_explores_a_real_local_server_under_its_public_address() {
        const HTML: &str = "200 OK\r\nContent-Type: text/html";
        let answer = |path: &str, lines: &[String]| {
            let host = header(lines, "host");
            match path {
            "/robots.txt" => ("200 OK", "User-agent: *\nCrawl-delay: 20".into()),
            "/" => (
                HTML,
                format!("<link rel=canonical href='https://www.exemple.test'><a href='http://{host}/a'>Suite</a>"),
            ),
            _ => (HTML, "<title>Suite</title>".into()),
        }
        };
        let started = Instant::now();
        temp("direct", |path| {
            let (data, requests) = serve(answer, |origin| {
                let args = json!([origin, 10, {"javascript": false, "server": null}]);
                let progress = &mut |_, url: &str| assert!(url.starts_with(origin), "{url}");
                let data = scan(path, Some(&args), &|| false, progress).unwrap();
                let expected = json!({"origin": origin, "network": "local", "declared": true});
                assert_eq!(data["server"], expected);
                data
            });
            // La page de départ est lue une première fois pour connaître l’adresse du site.
            assert_eq!(requests, ["/", "/robots.txt", "/", "/a"]);
            let site = "https://www.exemple.test/";
            assert_eq!(data["seed"], site);
            assert_eq!(addresses(&data), [site, &format!("{site}a")]);
            assert_eq!(data["pages"][0]["technical"]["localUrls"], 1);
        });
        temp("alias", |path| {
            let (data, _) = serve(answer, |origin| {
                let options = json!({"javascript": false, "server": origin});
                let args = json!([format!("{SITE}a#haut"), 10, options]);
                let data = scan(path, Some(&args), &|| false, &mut |_, _| {}).unwrap();
                assert_eq!(
                    data["server"],
                    json!({"origin": origin, "network": "local"})
                );
                data
            });
            assert_eq!(addresses(&data), [format!("{SITE}a")]);
        });
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "aucun délai de politesse"
        );
        temp("invalid", |path| {
            for (url, server, message) in [
                (SITE, "http://localhost:3000/fr", "sans chemin"),
                (
                    "http://localhost:4000",
                    "http://localhost:3000",
                    "publiques",
                ),
                ("http://169.254.169.254/", "", "ne peut pas être explorée"),
                ("http://localhost:1/", "", "Démarre le serveur"),
            ] {
                let server = Some(server).filter(|s| !s.is_empty());
                let args = json!([url, 10, {"javascript": false, "server": server}]);
                let error = scan(path, Some(&args), &|| false, &mut |_, _| panic!()).unwrap_err();
                assert!(error.contains(message), "{error}");
            }
            assert!(!path.exists());
        });
    }

    #[test]
    fn a_password_and_the_name_of_a_phone_accompany_every_request() {
        const LOGIN: &str = "été:mot de:passe";
        // Le même en-tête que celui de src/transport.ts.
        const EXPECTED: &str = "Basic w6l0w6k6bW90IGRlOnBhc3Nl";
        let answer = |path: &str, lines: &[String]| {
            let agent = header(lines, "user-agent");
            let phone = agent.starts_with("Mozilla/5.0 (Linux; Android ");
            match path {
                "/robots.txt" => ("404 Not Found", String::new()),
                _ if header(lines, "authorization") != EXPECTED => {
                    ("401 Unauthorized", String::new())
                }
                // Le premier contact trouve l’adresse du site. La visite suit, avec le téléphone.
                _ if !phone => ("200 OK\r\nContent-Type: text/html", "Ordinateur".into()),
                "/style.css" => ("200 OK\r\nContent-Type: text/css", "a{}".into()),
                "/p" => (
                    "302 Found\r\nLocation: http://127.0.0.1:1/ailleurs",
                    String::new(),
                ),
                _ => (
                    "200 OK\r\nContent-Type: text/html",
                    "<title>Mobile</title><link rel=stylesheet href='/style.css'><a href='/p'>P</a>"
                        .into(),
                ),
            }
        };
        temp("login", |path| {
            let (data, requests) = serve(answer, |origin| {
                let options = json!({"javascript": false, "mobile": true, "resources": true});
                let args = json!([origin, 10, options]);
                let visit = |args: Option<&Value>, login, cancelled: &dyn Fn() -> bool| {
                    let program = Path::new("/absent");
                    super::super::scan(program, path, args, login, cancelled, &mut |_, _| {})
                };
                let never = &|| false;
                let locked = format!("{origin} demande un mot de passe (HTTP 401)");
                let error = visit(Some(&args), None, never).unwrap_err();
                assert!(error.starts_with(&locked), "{error}");
                let error = visit(Some(&args), Some("a:b"), never).unwrap_err();
                assert!(error.contains("refuse cet identifiant"), "{error}");
                assert!(!path.exists());
                let half = || path.exists() && pending(path).unwrap()["total"] == 1;
                let paused = visit(Some(&args), Some(LOGIN), &half);
                assert_eq!(paused.unwrap_err(), PAUSED);
                visit(None, Some(LOGIN), never).unwrap()
            });
            let statuses = [&data["pages"][0]["status"], &data["pages"][1]["status"]];
            assert_eq!(
                (statuses, data["mobile"].clone()),
                ([&json!(200), &json!(302)], json!(true))
            );
            assert_eq!(data["pages"][0]["title"], "Mobile");
            assert_eq!(data["pages"][0]["resources"]["checked"][0]["status"], 200);
            assert!(!data.to_string().contains("passe"));
            assert_eq!(requests.last().unwrap(), "/p");
        });
    }

    #[test]
    fn the_start_page_names_the_site_or_explains_why_the_server_is_unusable() {
        const LOCAL: &str = "http://localhost:3000";
        let local = || server(LOCAL, Network::Local);
        let try_open =
            |server: Server, url: &str, answer: &dyn Fn(&Url) -> Result<Reply, Error>| {
                open(server, url, None, &|| false, &mut |url, _| answer(url))
                    .map(|(seed, server)| (seed, server.declared))
            };
        for (canonical, seed) in [
            (
                "https://www.exemple.test/fr",
                "https://www.exemple.test/fr/?a=1",
            ),
            (
                "https://www.exemple.test/autre",
                "http://localhost:3000/fr/?a=1",
            ),
            ("http://192.168.1.4/fr/", "http://localhost:3000/fr/?a=1"),
            ("http://boutique.local/fr/", "http://localhost:3000/fr/?a=1"),
            ("/fr/", "http://localhost:3000/fr/?a=1"),
        ] {
            let page = format!("<link rel=canonical href='{canonical}'>");
            let found = try_open(local(), "http://127.0.0.1:3000/fr/?a=1", &|_| {
                Ok(reply(200, &page))
            });
            let declared = seed.starts_with("https://www");
            assert_eq!(found.unwrap(), (seed.into(), declared), "{canonical}");
        }
        let hops = Cell::new(0);
        let found = try_open(local(), LOCAL, &|url| {
            hops.set(hops.get() + 1);
            Ok(match url.path() {
                "/" => moved("/fr/"),
                _ => reply(200, "<link rel=canonical href='https://exemple.test/fr/'>"),
            })
        });
        assert_eq!((found.unwrap(), hops.get()), ((SITE.into(), true), 2));
        for (answer, message) in [
            (Ok(reply(401, "")), "HTTP 401"),
            (
                Ok(moved("https://localhost:3000/")),
                "redirige vers https://localhost:3000.",
            ),
            (Ok(moved(SITE)), "redirige vers https://exemple.test."),
            (Err(Error::Fetch), "ne répond pas. Démarre le serveur"),
            (Err(Error::Cancelled), PAUSED),
        ] {
            let error = try_open(local(), LOCAL, &|_| answer.clone()).unwrap_err();
            assert!(error.contains(message), "{error}");
        }
        // Une page illisible n’annonce aucune adresse. La visite dira pourquoi.
        for answer in [Err(Error::Size), Ok(reply(500, "")), Ok(moved("/"))] {
            let found = try_open(local(), SITE, &|_| answer.clone());
            assert_eq!(found.unwrap(), (SITE.into(), false));
        }
        let private = server("https://10.0.0.5", Network::Private);
        let error = try_open(private, "https://10.0.0.5", &|_| Err(Error::Tls)).unwrap_err();
        assert_eq!(
            error,
            "Le certificat HTTPS de https://10.0.0.5 n’est pas vérifiable."
        );
        // Sur Internet, seul robots.txt autorise une lecture.
        let preview = || server("https://preprod.exemple.test", Network::Public);
        let found = try_open(preview(), SITE, &|_| panic!());
        assert_eq!(found.unwrap(), (SITE.into(), false));
        let same = try_open(preview(), "http://preprod.exemple.test/", &|_| panic!());
        assert!(same.unwrap_err().contains("même adresse"));
    }

    fn visit(server: &Server, answer: impl Fn(&str) -> Reply) -> Result<Value, String> {
        let args = json!([SITE, 20, {"javascript": false, "server": server}]);
        simulate(
            None,
            Some(&args),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                assert_eq!(url.origin().ascii_serialization(), server.origin);
                Ok(answer(url.path()))
            },
        )
    }

    #[test]
    fn a_closed_or_broken_robots_file_only_stops_a_public_preview() {
        let local = server("http://localhost:3000", Network::Local);
        let private = server("http://10.0.0.5", Network::Private);
        let preview = server("https://preprod.exemple.test", Network::Public);
        let site = |robots: Reply| {
            move |path: &str| match path {
                "/robots.txt" => robots.clone(),
                "/" => reply(200, "<a href='/a'>Suite</a>"),
                _ => reply(200, "<title>A</title>"),
            }
        };
        let closed = reply(200, "User-agent: *\nDisallow: /");
        for own in [&local, &private] {
            let data = visit(own, site(closed.clone())).unwrap();
            assert_eq!(addresses(&data), [SITE, &format!("{SITE}a")]);
            let page = &data["pages"][0];
            let report = json!({"robots": 200, "invalid": 0, "sitemaps": 0, "closed": true});
            assert_eq!(
                (&page["site"], &page["geo"]["bots"]["GPTBot"]),
                (&report, &Value::Null)
            );
            assert!(page.get("searchBlocked").is_none());
            assert_eq!(data["server"], json!(own));
        }
        let refused = visit(&preview, site(closed)).unwrap();
        assert_eq!(refused["pages"][0]["error"], "robots");
        let opened = "User-agent: *\nDisallow: /\nUser-agent: SillageBot\nAllow: /";
        let data = visit(&preview, site(reply(200, opened))).unwrap();
        assert_eq!(addresses(&data).len(), 2);
        assert_eq!(data["pages"][1]["geo"]["bots"]["GPTBot"], Value::Null);
        for broken in [
            reply(503, ""),
            reply(429, ""),
            reply(200, &"#".repeat(MAX_BODY + 1)),
            moved("https://ailleurs.test/"),
        ] {
            let data = visit(&local, site(broken.clone())).unwrap();
            assert_eq!((addresses(&data).len(), &data["reasons"]), (2, &json!([])));
            assert!(data["pages"][0].get("site").is_none());
            let error = visit(&preview, site(broken)).unwrap_err();
            assert!(
                error.starts_with("https://preprod.exemple.test ne répond pas, ou son robots.txt")
            );
        }
        let down = visit(&local, |_| reply(503, "")).unwrap();
        assert_eq!(down["pages"][0]["status"], 503);
        assert_eq!(down["reasons"], json!(["unavailable"]));
        // Vers HTTPS ou vers le site en ligne, la redirection revient à la même page.
        let error = visit(&preview, |path| match path {
            "/robots.txt" => reply(404, ""),
            _ => moved(SITE),
        });
        assert!(error.unwrap_err().contains("Indique son adresse finale"));
    }

    #[test]
    fn a_server_that_disappears_stops_the_visit_without_blaming_the_remaining_pages() {
        for (lost, total) in [("/a", 1), ("/site.css", 1), ("/b", 2), ("/plan.xml", 3)] {
            temp(&format!("lost{}", total + lost.len()), |path| {
                let local = server("http://localhost:3000", Network::Local);
                let options = json!({"javascript": false, "resources": true, "server": local, "sitemap": format!("{SITE}plan.xml")});
                let args = json!([SITE, 20, options]);
                let down = Cell::new(true);
                let calls = RefCell::new(Vec::new());
                let read = &mut |url: &Url, _: Kind| {
                    calls.borrow_mut().push(url.path().to_owned());
                    if down.get() && url.path() == lost {
                        return Err(Error::Gone);
                    }
                    Ok(match url.path() {
                        "/robots.txt" => reply(404, ""),
                        "/" => reply(200, "<a href='/a'>A</a><a href='/b'>B</a>"),
                        "/a" => reply(200, "<link rel=stylesheet href='/site.css'>"),
                        "/plan.xml" => reply(
                            200,
                            "<urlset><url><loc>https://exemple.test/c</loc></url></urlset>",
                        ),
                        _ => reply(200, "<title>Suite</title>"),
                    })
                };
                let run = simulate(Some(path), Some(&args), &|| false, &mut |_, _| {}, read);
                assert_eq!(run.unwrap_err(), format!("http://localhost:3000 ne répond plus depuis {lost}. Redémarre le serveur, puis reprends ou relance le crawl."));
                // Aucune requête ne suit celle qui a perdu le serveur.
                assert_eq!(calls.borrow().last().unwrap(), lost);
                assert_eq!(pending(path).unwrap()["total"], total);
                down.set(false);
                let data = simulate(Some(path), None, &|| false, &mut |_, _| {}, read).unwrap();
                let expected = ["", "a", "b", "c"].map(|page| format!("{SITE}{page}"));
                assert_eq!(addresses(&data), expected);
                assert_eq!(data["reasons"], json!([]));
                assert_eq!(data["pages"][1]["resources"]["checked"][0]["status"], 200);
            });
        }
    }

    /// Résoudre un en-tête vide donnerait l’adresse de la page, donc une boucle inventée.
    #[test]
    fn an_empty_location_header_leads_nowhere() {
        let local = server("http://localhost:3000", Network::Local);
        let data = visit(&local, |path| match path {
            "/robots.txt" => reply(404, ""),
            "/" => reply(200, "<a href='/vide'>Vide</a>"),
            _ => moved(""),
        });
        let data = data.unwrap();
        assert_eq!(data["pages"][1]["status"], 302);
        assert_eq!(data["pages"][1]["redirect"], "");
    }

    #[test]
    fn a_paused_visit_resumes_on_the_same_server() {
        temp("resume", |path| {
            let local = Server {
                declared: true,
                ..server("http://localhost:3000", Network::Local)
            };
            let options = json!({"javascript": false, "server": local, "sitemap": "http://127.0.0.1:3000/plan.xml"});
            let args = json!([SITE, 20, options]);
            let calls = RefCell::new(Vec::new());
            let read = &mut |url: &Url, _: Kind| {
                calls.borrow_mut().push(url.to_string());
                Ok(match url.path() {
                    "/robots.txt" => reply(404, ""),
                    "/" => reply(200, "<a href='/a'>Suite</a>"),
                    "/plan.xml" => reply(200, "<urlset><url><loc>http://localhost:3000/seule</loc></url><url><loc>https://exemple.test/a</loc></url></urlset>"),
                    _ => reply(200, "<title>A</title>"),
                })
            };
            let stop = Cell::new(false);
            let paused = simulate(
                Some(path),
                Some(&args),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                read,
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            let saved = pending(path).unwrap();
            assert_eq!(
                (&saved["server"], &saved["total"]),
                (&json!(local), &json!(1))
            );
            assert_eq!(saved["sitemap"], format!("{SITE}plan.xml"));
            calls.borrow_mut().clear();
            let data = simulate(Some(path), None, &|| false, &mut |_, _| {}, read).unwrap();
            assert_eq!(
                addresses(&data),
                [SITE, &format!("{SITE}a"), &format!("{SITE}seule")]
            );
            assert_eq!(data["server"], json!(local));
            let paths = ["robots.txt", "a", "plan.xml", "seule"];
            let expected = paths.map(|path| format!("http://localhost:3000/{path}"));
            assert_eq!(*calls.borrow(), expected);
        });
    }
}
