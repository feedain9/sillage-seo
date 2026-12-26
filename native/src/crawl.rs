//! A complete crawl runs on the blocking worker. Only UI progress and the final
//! snapshot leave Rust. Network and simulated responses use the same pipeline.
pub use crate::checkpoint::pending;
use crate::checkpoint::{Checkpoint, Restore, Settings, MAX_BYTES, VERSION};
use crate::frontier::{Job, State};
use crate::http::{inflate, start_url, Error, Http, Kind, Reply, MAX_BYTES as MAX_BODY};
use crate::robots::{self, Rules};
use crate::{html, html::technical::Found, sitemap};
use chrono::{SecondsFormat, Utc};
use encoding_rs::{Encoding, UTF_8};
use regex::Regex;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use url::Url;

#[path = "crawl_resources.rs"]
mod resources;
use resources::Resources;

const PAUSED: &str = "Crawl suspendu.";
const INVALID: &str = "Paramètres de crawl invalides.";
const ROBOTS: &str =
    "robots.txt est inaccessible ou le délai exigé est trop long. Crawl interrompu.";
type Fetch<'a> = dyn FnMut(&Url, Kind) -> Result<Reply, Error> + 'a;

fn config(path: Option<&Path>, args: Option<&Value>) -> Result<(Settings, Url), String> {
    let mut opts = if let Some(args) = args {
        if args[2]["javascript"] != false
            || args[2]
                .get("sitemap")
                .is_some_and(|s| !s.is_null() && !s.is_string())
            || args[2]
                .get("resources")
                .is_some_and(|s| !s.is_null() && !s.is_boolean())
        {
            return Err(INVALID.into());
        }
        Settings {
            seed: args[0].as_str().ok_or(INVALID)?.into(),
            limit: args[1].as_u64().ok_or(INVALID)? as usize,
            javascript: false,
            sitemap: args[2]["sitemap"].as_str().map(String::from),
            resources: args[2]["resources"] == true,
        }
    } else {
        let mut saved = pending(path.ok_or(INVALID)?)?;
        let fields = saved.as_object_mut().ok_or("Aucun crawl à reprendre.")?;
        // La version est contrôlée à l’ouverture du point de reprise.
        for name in ["total", "outdated"] {
            fields.remove(name);
        }
        serde_json::from_value(saved).map_err(|_| INVALID)?
    };
    if !(1..=10_000).contains(&opts.limit) {
        return Err("La limite doit être un entier de 1 à 10 000.".into());
    }
    let start = start_url(&opts.seed)?;
    opts.seed = start.to_string();
    if let Some(raw) = &opts.sitemap {
        let xml = start_url(raw)?;
        if xml.origin() != start.origin() {
            return Err("Le sitemap doit avoir la même origine que le site.".into());
        }
        opts.sitemap = Some(xml.into());
    }
    Ok((opts, start))
}

struct Transport<'a> {
    read: &'a mut Fetch<'a>,
    cancelled: &'a dyn Fn() -> bool,
    last: Option<Instant>,
    delay: Duration,
    live: bool,
    stop: Option<&'static str>,
}

impl Transport<'_> {
    fn get(&mut self, url: &Url, kind: Kind) -> Result<Reply, Error> {
        if self.stop.is_some() {
            return Err(Error::Fetch);
        }
        if self.live {
            if let Some(last) = self.last {
                while let Some(left) = self.delay.checked_sub(last.elapsed()) {
                    if (self.cancelled)() {
                        return Err(Error::Cancelled);
                    }
                    std::thread::sleep(left.min(Duration::from_millis(25)));
                }
            }
            self.last = Some(Instant::now());
        }
        if (self.cancelled)() {
            return Err(Error::Cancelled);
        }
        let reply = (self.read)(url, kind)?;
        // Un fichier en panne ne dit rien du site entier. Resources::check en tient compte.
        self.stop = match reply.status {
            429 if kind != Kind::File => Some("rate-limit"),
            503 if kind != Kind::File => Some("unavailable"),
            _ => None,
        };
        if reply.body.len() > MAX_BODY {
            return Err(Error::Size);
        }
        Ok(reply)
    }

    /// Les règles du site et le relevé de robots.txt conservé avec la page de départ.
    fn rules(&mut self, start: &Url) -> Result<(Rules, Value), String> {
        let mut url = start.join("/robots.txt").map_err(|_| INVALID)?;
        for _ in 0..=5 {
            match self.get(&url, Kind::Resource) {
                Ok(r) if matches!(r.status, 404 | 410) => {
                    return Ok((Rules::parse(start, ""), robots::report(r.status, "")));
                }
                Ok(r) if (200..300).contains(&r.status) => {
                    let text = decode(&r.body, "").map_err(|_| ROBOTS)?;
                    let rules = Rules::parse(start, &text);
                    if rules.delay_ms() > 30_000 {
                        break;
                    }
                    self.delay = self.delay.max(Duration::from_millis(rules.delay_ms()));
                    return Ok((rules, robots::report(r.status, &text)));
                }
                Ok(r) if redirect(r.status) => {
                    let Some(next) = location(&url, &r).filter(|v| v.origin() == start.origin()) else {
                        break;
                    };
                    url = next;
                }
                Err(Error::Cancelled) => return Err(PAUSED.into()),
                Err(Error::Tls) => return Err(
                    "Certificat HTTPS non vérifiable pour robots.txt. Vérifie la chaîne de certificats du site.".into()
                ),
                _ => break,
            }
        }
        Err(ROBOTS.into())
    }
}

fn redirect(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}
fn location(base: &Url, reply: &Reply) -> Option<Url> {
    let raw = reply.headers.get("location")?;
    if raw.trim().is_empty() || raw.encode_utf16().take(4097).count() > 4096 {
        return None;
    }
    let mut url = base.join(raw).ok()?;
    url.set_fragment(None);
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= 4096)
        .then_some(url)
}

fn decode<'a>(bytes: &'a [u8], content_type: &str) -> Result<Cow<'a, str>, Error> {
    static CHARSET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap());
    let enc = match CHARSET.captures(content_type) {
        Some(label) => {
            Encoding::for_label_no_replacement(label[1].as_bytes()).ok_or(Error::Body)?
        }
        None => UTF_8,
    };
    let (text, _) = enc.decode_with_bom_removal(bytes);
    if text.len() > MAX_BODY {
        return Err(Error::Size);
    }
    Ok(text)
}

fn unzipped(reply: &Reply) -> Result<(Cow<'_, [u8]>, bool), Error> {
    let encoding = reply
        .headers
        .get("content-encoding")
        .map_or("", |s| s.trim());
    let gzip = encoding.eq_ignore_ascii_case("gzip");
    if !gzip && !encoding.is_empty() && !encoding.eq_ignore_ascii_case("identity") {
        return Err(Error::Body);
    }
    Ok(if gzip && !reply.body.is_empty() {
        (inflate(&reply.body)?.into(), true)
    } else {
        (reply.body.as_slice().into(), gzip)
    })
}

/// Réglages du serveur utiles à l’audit. La valeur des en-têtes n’est pas conservée.
fn signals(reply: &Reply, bytes: usize, gzip: bool) -> Value {
    // Durée d’une règle HSTS. max-age=0 demande au navigateur de l’oublier.
    static PATTERNS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [
            r#"(?i)charset\s*=\s*["']?[a-z0-9_-]"#,
            r#"(?i)max-age\s*=\s*"?0*[1-9]"#,
            r"(?i)^nosniff\s*(?:,|$)",
            r"(?i)(?:^|[;,])\s*frame-ancestors\s",
        ]
        .map(|pattern| Regex::new(pattern).unwrap())
    });
    let [charset, duration, nosniff, ancestors] = &*PATTERNS;
    let value = |name: &str| reply.headers.get(name).map_or("", |s| s.trim());
    let csp = value("content-security-policy");
    let mut http = json!({
        "bytes": bytes,
        "gzip": gzip,
        "charset": charset.is_match(value("content-type")),
        "nofollow": html::header_directive(value("x-robots-tag"), "nofollow"),
        "hsts": duration.is_match(value("strict-transport-security")),
        "csp": !csp.is_empty(),
        "nosniff": nosniff.is_match(value("x-content-type-options")),
        "frame": !value("x-frame-options").is_empty() || ancestors.is_match(csp),
    });
    if let Some(ms) = reply.ms {
        http["ms"] = ms.into();
    }
    http
}

fn fill(
    page: &mut Value,
    url: &Url,
    r: Reply,
    reasons: &mut BTreeSet<String>,
) -> Result<Option<Found>, Error> {
    let raw = r
        .headers
        .get("content-type")
        .map(String::as_str)
        .unwrap_or_default();
    let mime = raw
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let html = (200..300).contains(&r.status)
        && matches!(mime.as_str(), "text/html" | "application/xhtml+xml");
    let document = html.then(|| unzipped(&r)).transpose()?;
    let body = match &document {
        Some((bytes, _)) => Some(decode(bytes, raw)?),
        None => None,
    };
    page["status"] = r.status.into();
    page["contentType"] = mime.into();
    page["noindex"] = r
        .headers
        .get("x-robots-tag")
        .is_some_and(|v| html::header_directive(v, "noindex"))
        .into();
    if let Some((bytes, gzip)) = &document {
        page["http"] = signals(&r, bytes.len(), *gzip);
    }
    if redirect(r.status) {
        if let Some(target) = location(url, &r) {
            page["redirect"] = target.to_string().into()
        }
        return Ok(None);
    }
    body.map(|text| html::extract_at(page, &text, reasons, url))
        .transpose()
        .map_err(|_| Error::Body)
}

fn visit(
    job: &Job,
    rules: &Rules,
    client: &mut Transport,
    reasons: &mut BTreeSet<String>,
    // Relevé de robots.txt, transmis pour la page de départ seulement.
    site: Option<&Value>,
) -> Result<(Value, Option<Found>), String> {
    let url = Url::parse(&job.url).map_err(|_| INVALID)?;
    let access = rules.evaluate(&url);
    let mut page = json!({
        "url": job.url, "depth": job.depth, "status": null,
        "title": "", "description": "", "h1": [], "canonical": "",
        "noindex": false, "contentType": "", "redirect": "", "error": "",
        "links": [], "geo": {}, "searchBlocked": access.blocked
    });
    page["geo"]["bots"] = access.bots;
    if let Some(site) = site {
        page["site"] = site.clone();
    }
    if !access.allowed {
        page["error"] = "robots".into();
        return Ok((page, None));
    }
    let error = match client
        .get(&url, Kind::Html)
        .and_then(|r| fill(&mut page, &url, r, reasons))
    {
        Ok(found) => return Ok((page, found)),
        Err(Error::Cancelled) => return Err(PAUSED.into()),
        Err(error) => error,
    };
    let (reason, message) = match error {
        Error::Tls => ("tls", "Certificat HTTPS de la page non vérifiable."),
        Error::Size => (
            "size",
            "La première page dépasse 2 Mio, la limite de lecture de Sillage.",
        ),
        _ => (
            "fetch",
            "Impossible de lire la première page. Vérifie son adresse.",
        ),
    };
    if site.is_some() {
        return Err(message.into());
    }
    page["error"] = reason.into();
    reasons.insert(reason.into());
    Ok((page, None))
}

pub fn scan(
    path: &Path,
    args: Option<&Value>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
) -> Result<Value, String> {
    let (opts, start) = config(Some(path), args)?;
    let http = Http::new(start.origin())?;
    run(
        JobConfig {
            opts,
            start,
            path: Some(path),
            resume: args.is_none(),
        },
        cancelled,
        progress,
        &mut |url, kind| http.get(url, kind, cancelled),
        true,
    )
}

#[cfg(any(test, feature = "simulation"))]
pub fn simulate(
    path: Option<&Path>,
    args: Option<&Value>,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
    read: &mut Fetch,
) -> Result<Value, String> {
    let (opts, start) = config(path, args)?;
    run(
        JobConfig {
            opts,
            start,
            path,
            resume: args.is_none(),
        },
        cancelled,
        progress,
        read,
        false,
    )
}

struct JobConfig<'a> {
    opts: Settings,
    start: Url,
    path: Option<&'a Path>,
    resume: bool,
}

fn run(
    config: JobConfig,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(usize, &str),
    read: &mut Fetch,
    live: bool,
) -> Result<Value, String> {
    if cancelled() {
        return Err(PAUSED.into());
    }
    let JobConfig {
        opts,
        start,
        path,
        resume,
    } = config;
    let (mut db, saved) = if let Some(path) = path {
        let (db, saved) = Checkpoint::open(path, &opts, resume)?;
        (Some(db), saved)
    } else {
        (None, Restore::fresh(&opts))
    };
    let Restore {
        mut pages,
        jobs,
        mut reasons,
        mut bytes,
        spent,
        mut sitemap,
        finished,
    } = saved;
    let mut queue = State::restore(
        opts.seed.clone(),
        opts.limit,
        jobs,
        pages.len(),
        spent,
        opts.sitemap.is_some() && sitemap.is_none(),
    )?;
    let mut client = Transport {
        read,
        cancelled,
        last: None,
        delay: Duration::from_millis(500),
        live,
        stop: None,
    };
    let complete = queue.next().is_none() && (opts.sitemap.is_none() || sitemap.is_some());
    if finished.is_none()
        && !complete
        && !reasons.contains("rate-limit")
        && !reasons.contains("unavailable")
    {
        let (rules, site) = client.rules(&start)?;
        let mut resources = opts.resources.then(|| Resources::restore(&pages));
        loop {
            if cancelled() {
                return Err(PAUSED.into());
            }
            if client.stop.is_some() {
                break;
            }
            let Some(job) = queue.next() else {
                let Some(raw) = opts.sitemap.as_ref().filter(|_| sitemap.is_none()) else {
                    break;
                };
                let root = Url::parse(raw).map_err(|_| INVALID)?;
                let data = sitemap::read(&root, &rules, &mut |url| client.get(url, Kind::Sitemap))?;
                if !data["errors"].as_array().ok_or(INVALID)?.is_empty() {
                    reasons.insert("sitemap".into());
                }
                let urls = data["urls"].as_array().ok_or(INVALID)?;
                let step = queue.sitemap(urls.iter().map(|u| u.as_str().unwrap_or_default()))?;
                if step.limited {
                    reasons.insert("limit".into());
                }
                if let Some(stop) = client.stop {
                    reasons.insert(stop.into());
                }
                if let Some(db) = db.as_mut() {
                    db.commit(pages.len(), None, Some(&data), &queue, &step, &reasons)?;
                }
                sitemap = Some(data);
                continue;
            };
            let first = pages.is_empty().then_some(&site);
            let (mut page, found) = visit(job, &rules, &mut client, &mut reasons, first)?;
            if let Some((resources, found)) = resources.as_mut().zip(found) {
                let visiting = &mut |url: &str| progress(pages.len(), url);
                resources.check(&mut page, found, &rules, &mut client, visiting)?;
            }
            if let Some(stop) = client.stop {
                reasons.insert(stop.into());
            }
            let keep = queue.remaining();
            if page["links"].as_array().ok_or(INVALID)?.len() > keep {
                page["links"].as_array_mut().ok_or(INVALID)?.truncate(keep);
                page["linksTruncated"] = true.into();
                if let Some(Value::Array(indexes)) = page.pointer_mut("/technical/nofollowLinks") {
                    indexes.retain(|i| i.as_u64().is_some_and(|i| i < keep as u64));
                }
                reasons.insert("link-budget".into());
            }
            let raw = page.to_string();
            bytes += raw.len();
            if bytes > MAX_BYTES {
                reasons.insert("storage-budget".into());
                break;
            }
            let links = page["links"].as_array().ok_or(INVALID)?;
            let url = page["url"].as_str().ok_or(INVALID)?;
            let step = queue.page(
                url,
                links.iter().map(|s| s.as_str().unwrap_or_default()),
                page["redirect"].as_str().ok_or(INVALID)?,
            )?;
            if step.limited {
                reasons.insert("limit".into());
            }
            if let Some(db) = db.as_mut() {
                db.commit(pages.len() + 1, Some(&raw), None, &queue, &step, &reasons)?;
            }
            progress(pages.len() + 1, url);
            pages.push(page);
        }
    }
    if cancelled() {
        return Err(PAUSED.into());
    }
    let created =
        finished.unwrap_or_else(|| Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true));
    if let Some(db) = db {
        db.finish(&created, &reasons)?
    }
    let mut data = json!({
        "seed": opts.seed, "limit": opts.limit, "rulesVersion": VERSION,
        "javascript": false, "truncated": !reasons.is_empty(), "reasons": reasons, "created": created
    });
    data["pages"] = Value::Array(pages);
    if let Some(xml) = sitemap {
        data["sitemap"] = xml
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const SEED: &str = "https://site.test/";
    fn args() -> Value {
        json!([SEED,30,{"javascript":false}])
    }
    fn reply(status: u16, text: &str) -> Reply {
        Reply {
            status,
            body: text.as_bytes().to_vec(),
            headers: [("content-type".into(), "text/html".into())].into(),
            ..Default::default()
        }
    }
    fn temp(task: impl FnOnce(&Path)) {
        static ID: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sillage-crawl-{}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_micros(),
            ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        task(&dir.join("pending.sqlite"));
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn rejects_bad_options_before_opening_a_checkpoint() {
        temp(|path| {
            for bad in [
                json!([SEED,0,{"javascript":false}]),
                json!([SEED,10001,{"javascript":false}]),
                json!([SEED,3,{"javascript":true}]),
                json!([SEED,3,{"javascript":false,"sitemap":"https://else.test/map.xml"}]),
                json!([SEED,3,{"javascript":false,"resources":"oui"}]),
                json!(["http://127.0.0.1/",10,{"javascript":false}]),
            ] {
                assert!(simulate(
                    Some(path),
                    Some(&bad),
                    &|| false,
                    &mut |_, _| panic!(),
                    &mut |_, _| panic!()
                )
                .is_err());
                assert!(!path.exists());
            }
        });
    }

    #[test]
    fn status_stops_all_work_including_sitemap_after_resume() {
        for (code, reason) in [(429, "rate-limit"), (503, "unavailable")] {
            temp(|path| {
                let mut opt = args();
                opt[2]["sitemap"] = json!("https://site.test/map.xml");
                let stop = Cell::new(false);
                let read = &mut |url: &Url, _| {
                    Ok(match url.path() {
                        "/robots.txt" => reply(404, ""),
                        "/" => reply(200, "<a href='/busy'></a><a href='/later'></a>"),
                        "/busy" => reply(code, ""),
                        _ => panic!("request after throttling"),
                    })
                };
                let result = simulate(
                    Some(path),
                    Some(&opt),
                    &|| stop.get(),
                    &mut |n, _| stop.set(n == 2),
                    read,
                );
                assert_eq!(result.unwrap_err(), PAUSED);
                assert_eq!(pending(path).unwrap()["total"], 2);
                let snapshot = simulate(
                    Some(path),
                    None,
                    &|| false,
                    &mut |_, _| panic!(),
                    &mut |_, _| panic!(),
                )
                .unwrap();
                assert_eq!(snapshot["pages"][1]["status"], code);
                assert_eq!(snapshot["reasons"], json!([reason]));
                assert_eq!(snapshot["truncated"], true);
            });
        }
    }

    fn zip(text: &str) -> Vec<u8> {
        use std::io::Write;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(text.as_bytes()).unwrap();
        gz.finish().unwrap()
    }

    #[test]
    fn measures_the_decompressed_response_and_summarizes_its_protections() {
        let markup = "<title>Été</title><a href='/nue'></a><a href='/pdf'></a>";
        let headers = [
            ("content-type", "text/html; charset=utf-8"),
            ("content-encoding", "gzip"),
            ("x-robots-tag", "nofollow"),
            (
                "strict-transport-security",
                "max-age=31536000; includeSubDomains",
            ),
            (
                "content-security-policy",
                "default-src 'self'; frame-ancestors 'none'",
            ),
            ("x-content-type-options", "nosniff"),
        ];
        let robots =
            "User-agent: Googlebot\nDisallow: /nue\nUser-agent: Bingbot\nDisallow: /\nrègle";
        let data = simulate(
            None,
            Some(&args()),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(match url.path() {
                    "/robots.txt" => reply(200, robots),
                    "/" => Reply {
                        status: 200,
                        headers: headers.map(|(k, v)| (k.into(), v.into())).into(),
                        body: zip(markup),
                        ms: Some(42),
                    },
                    "/nue" => {
                        let mut bare = reply(200, "é");
                        let hsts = ("strict-transport-security".into(), "max-age=0".into());
                        bare.headers.extend([hsts]);
                        bare
                    }
                    _ => {
                        let mut pdf = reply(200, "%PDF");
                        let kind = ("content-type".into(), "application/pdf".into());
                        pdf.headers.extend([kind]);
                        pdf
                    }
                })
            },
        )
        .unwrap();
        let [home, bare, pdf] = data["pages"].as_array().unwrap().as_slice() else {
            panic!("three pages expected");
        };
        assert_eq!(home["title"], "Été");
        assert_eq!(
            home["http"],
            json!({"ms": 42, "bytes": markup.len(), "gzip": true, "charset": true, "nofollow": true,
                "hsts": true, "csp": true, "nosniff": true, "frame": true})
        );
        assert_eq!(
            home["site"],
            json!({"robots": 200, "invalid": 1, "sitemaps": 0})
        );
        assert_eq!(home["searchBlocked"], json!(["Bingbot"]));
        assert_eq!(
            bare["http"],
            json!({"bytes": 2, "gzip": false, "charset": false, "nofollow": false,
                "hsts": false, "csp": false, "nosniff": false, "frame": false})
        );
        assert_eq!(bare["searchBlocked"], json!(["Googlebot", "Bingbot"]));
        assert!(bare.get("site").is_none() && pdf.get("http").is_none());
    }

    #[test]
    fn separates_an_oversized_page_from_an_unreachable_one() {
        let large = " ".repeat(MAX_BODY + 1);
        for (body, reason) in [
            (large.clone().into_bytes(), "size"),
            (zip(&large), "size"),
            (zip("<p>Coupé</p>")[..20].to_vec(), "fetch"),
            (b"<p>Pas du gzip</p>".to_vec(), "fetch"),
        ] {
            let read = &mut |url: &Url, _| {
                Ok(match url.path() {
                    "/robots.txt" => reply(404, ""),
                    "/" => reply(200, "<a href='/lourde'></a>"),
                    _ => {
                        let mut page = reply(200, "");
                        page.body = body.clone();
                        if page.body.len() < large.len() {
                            page.headers
                                .insert("content-encoding".into(), "gzip".into());
                        }
                        page
                    }
                })
            };
            let data = simulate(None, Some(&args()), &|| false, &mut |_, _| {}, read).unwrap();
            assert_eq!(data["reasons"], json!([reason]));
            assert_eq!(data["pages"][1]["error"], reason);
            assert_eq!(data["pages"][1]["status"], Value::Null);
        }
        let first = simulate(
            None,
            Some(&args()),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(if url.path() == "/" {
                    reply(200, &large)
                } else {
                    reply(404, "")
                })
            },
        );
        assert!(first.unwrap_err().contains("2 Mio"));
    }

    #[test]
    fn the_link_budget_also_shortens_nofollow_positions() {
        let links: String = (0..1000)
            .map(|i| format!("<a href='/p{i}' rel=nofollow></a>"))
            .collect();
        let limited = json!([SEED, 12, {"javascript": false}]);
        let data = simulate(
            None,
            Some(&limited),
            &|| false,
            &mut |_, _| {},
            &mut |url, _| {
                Ok(if url.path() == "/robots.txt" {
                    reply(404, "")
                } else {
                    reply(200, &links)
                })
            },
        )
        .unwrap();
        let pages = data["pages"].as_array().unwrap();
        let counts: Vec<_> = pages
            .iter()
            .map(|p| {
                let count = |v: &Value| v.as_array().unwrap().len();
                (count(&p["links"]), count(&p["technical"]["nofollowLinks"]))
            })
            .collect();
        assert_eq!(counts[9], (1000, 1000));
        assert_eq!(counts[10], (0, 0));
    }

    /// Réponses du petit site commun aux deux moteurs.
    fn shared(site: &Value, url: &Url) -> Result<Reply, Error> {
        let key = &url.path()[1..];
        let html = json!({"content-type": "text/html"});
        let (status, body, headers) = if key == "robots.txt" {
            (200, &site["robots"], &Value::Null)
        } else if let Some(body) = site["pages"].get(key) {
            (200, body, &html)
        } else {
            let file = site["files"].get(key).ok_or(Error::Fetch)?;
            let status = file["status"].as_u64().unwrap() as u16;
            (status, &Value::Null, &file["headers"])
        };
        Ok(Reply {
            status,
            body: body.as_str().unwrap_or_default().into(),
            headers: headers
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap().into()))
                .collect(),
            ms: None,
        })
    }

    #[test]
    fn each_file_is_requested_once_and_survives_a_pause() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap();
        let site = &fixture["resources"];
        let check = |data: &Value, calls: &[String], expected: &[Value]| {
            assert_eq!(json!(calls), json!(expected));
            for (page, resources) in data["pages"]
                .as_array()
                .unwrap()
                .iter()
                .zip(site["expected"].as_array().unwrap())
            {
                assert_eq!(&page["resources"], resources);
                let links = page["links"].as_array().unwrap().len();
                assert!(html::technical::valid(page, links));
            }
            assert_eq!(data["pages"].as_array().unwrap().len(), 3);
            assert_eq!(data["truncated"], false);
        };
        let expected = site["calls"].as_array().unwrap();
        let start = json!(["https://exemple.test/", 20, {"javascript": false, "resources": true}]);
        temp(|path| {
            let stop = Cell::new(false);
            let mut calls = Vec::new();
            let mut seen = Vec::new();
            let paused = simulate(
                Some(path),
                Some(&start),
                &|| stop.get(),
                &mut |n, url| seen.push((n, url.to_owned())),
                &mut |url, _| {
                    calls.push(url.path()[1..].to_owned());
                    stop.set(url.path() == "/logo.png");
                    if stop.get() {
                        return Err(Error::Cancelled);
                    }
                    shared(site, url)
                },
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            // La visite d’un fichier garde le nombre de pages terminées.
            assert_eq!(seen[0], (0, "https://exemple.test/site.css".into()));
            assert_eq!(seen[6], (1, "https://exemple.test/".into()));
            assert_eq!(pending(path).unwrap()["resources"], true);
            assert_eq!(pending(path).unwrap()["total"], 1);
            calls.clear();
            let data = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| {},
                &mut |url, _| {
                    calls.push(url.path()[1..].to_owned());
                    shared(site, url)
                },
            )
            .unwrap();
            let second = expected.iter().position(|call| call == "deux").unwrap();
            check(
                &data,
                &calls,
                &[&expected[..1], &expected[second..]].concat(),
            );
        });
        let mut calls = Vec::new();
        let read = &mut |url: &Url, _| {
            calls.push(url.path()[1..].to_owned());
            shared(site, url)
        };
        let data = simulate(None, Some(&start), &|| false, &mut |_, _| {}, read).unwrap();
        check(&data, &calls, expected);
        let plain = json!(["https://exemple.test/", 20, {"javascript": false}]);
        let read = &mut |url: &Url, _| shared(site, url);
        let data = simulate(None, Some(&plain), &|| false, &mut |_, _| {}, read).unwrap();
        assert!(data["pages"][0].get("resources").is_none());
    }

    #[test]
    fn a_broken_file_does_not_stop_the_visit_and_a_counted_remainder_is_kept() {
        let images = |range: std::ops::Range<usize>| -> String {
            range.map(|i| format!("<img src='/{i}.png'>")).collect()
        };
        let option = json!([SEED, 20, {"javascript": false, "resources": true}]);
        let all = [(498, 0), (10, 5), (1, 1)];
        let three = [(3, 495), (0, 15), (1, 1)];
        let cases: [(fn(usize) -> u16, usize, _); 4] = [
            (|_| 204, 500, all),
            (|n| if n % 3 == 0 { 204 } else { 503 }, 500, all),
            (|_| 503, 3, three),
            (|n| if n == 3 { 429 } else { 204 }, 3, three),
        ];
        for (status, requested, counts) in cases {
            let mut files = 0;
            let read = &mut |url: &Url, kind| {
                if kind == Kind::File {
                    files += 1;
                    return Ok(reply(status(files), ""));
                }
                Ok(match url.path() {
                    "/" => {
                        let links = "<a href='/suite'></a><a href='/fin'></a>";
                        reply(200, &(images(0..498) + links))
                    }
                    "/suite" => reply(200, &images(490..505)),
                    "/fin" => reply(200, &(images(0..1) + &images(600..601))),
                    _ => reply(404, ""),
                })
            };
            let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
            // Les pages sont toutes lues. La visite reste complète.
            assert_eq!(data["reasons"], json!([]));
            let found: Vec<_> = data["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|page| {
                    let resources = &page["resources"];
                    let used = resources["used"].as_array().unwrap().len();
                    (used, resources["unchecked"].as_u64().unwrap())
                })
                .collect();
            assert_eq!(found, counts);
            assert_eq!(files, requested);
        }
        // Un fichier interdit ou sans réponse n’interrompt pas une suite de refus.
        let mut files = 0;
        let read = &mut |url: &Url, kind| {
            if kind == Kind::File {
                files += 1;
                return if files % 2 == 1 {
                    Ok(reply(503, ""))
                } else {
                    Err(Error::Fetch)
                };
            }
            Ok(match url.path() {
                "/" => reply(200, &images(0..498)),
                "/robots.txt" => reply(200, "User-agent: *\nDisallow: /3.png"),
                _ => reply(404, ""),
            })
        };
        let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
        let resources = &data["pages"][0]["resources"];
        assert_eq!(resources["used"].as_array().unwrap().len(), 6);
        assert_eq!(resources["unchecked"], 492);
        assert_eq!(files, 5);
    }

    #[test]
    fn retries_the_first_page_and_never_replaces_a_paused_job() {
        temp(|path| {
            let fail = &mut |_: &Url, kind| {
                if kind == Kind::Resource {
                    Ok(reply(410, ""))
                } else {
                    Err(Error::Tls)
                }
            };
            let err = simulate(
                Some(path),
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                fail,
            )
            .unwrap_err();
            assert!(err.contains("HTTPS"));
            assert_eq!(pending(path).unwrap()["total"], 0);
            assert!(simulate(
                Some(path),
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!()
            )
            .is_err());
            let saved = simulate(Some(path), None, &|| false, &mut |_, _| {}, &mut |_, _| {
                Ok(reply(200, ""))
            })
            .unwrap();
            assert_eq!(saved["pages"][0]["status"], 200);
            // Recover from a crash between the last commit and history insertion.
            let restored = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!(),
            )
            .unwrap();
            assert_eq!(saved, restored);
        });
    }

    #[test]
    fn a_status_outside_the_standard_range_is_kept_and_archived() {
        let option = json!([SEED, 20, {"javascript": false, "resources": true}]);
        let read = &mut |url: &Url, _| {
            Ok(match url.path() {
                "/" => reply(200, "<script src='/a.js'></script><a href='/mur'></a>"),
                "/robots.txt" => reply(404, ""),
                _ => reply(999, ""),
            })
        };
        let data = simulate(None, Some(&option), &|| false, &mut |_, _| {}, read).unwrap();
        assert_eq!(data["pages"][0]["resources"]["checked"][0]["status"], 999);
        assert_eq!(data["pages"][1]["status"], 999);
        temp(|path| assert_eq!(crate::history::archive(path, &data).unwrap(), 1));
    }

    #[test]
    fn a_checkpoint_survives_without_its_wal_files() {
        temp(|path| {
            let stop = Cell::new(false);
            let read = &mut |_: &Url, _| Ok(reply(200, "<a href='/second'>x</a>"));
            let paused = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                read,
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            let saved = pending(path).unwrap();
            assert_eq!(saved["total"], 1);
            // Node les supprime en fermant la base, le SQLite d’Apple les garde.
            for suffix in ["-wal", "-shm"] {
                fs::remove_file(path.with_file_name(format!("pending.sqlite{suffix}"))).unwrap();
            }
            assert_eq!(pending(path).unwrap(), saved);
            let done = simulate(Some(path), None, &|| false, &mut |_, _| {}, read).unwrap();
            assert_eq!(done["pages"].as_array().unwrap().len(), 2);
        });
    }

    #[test]
    fn a_checkpoint_from_another_version_can_only_be_deleted() {
        temp(|path| {
            let stop = Cell::new(false);
            let paused = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                &mut |_, _| Ok(reply(200, "<a href='/second'>x</a>")),
            );
            assert_eq!(paused.unwrap_err(), PAUSED);
            assert!(pending(path).unwrap().get("outdated").is_none());
            let db = rusqlite::Connection::open(path).unwrap();
            db.execute("UPDATE session SET version='0.4'", []).unwrap();
            drop(db);
            let saved = pending(path).unwrap();
            assert_eq!(saved["outdated"], true);
            assert_eq!((&saved["seed"], &saved["total"]), (&json!(SEED), &json!(1)));
            let error = simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!(),
            );
            assert!(error.unwrap_err().contains("Supprime-le"));
        });
    }

    #[test]
    fn rejects_a_tampered_checkpoint_before_network_io() {
        temp(|path| {
            let stop = Cell::new(false);
            let result = simulate(
                Some(path),
                Some(&args()),
                &|| stop.get(),
                &mut |_, _| stop.set(true),
                &mut |_, _| Ok(reply(200, "<a href='/second'>x</a>")),
            );
            assert_eq!(result.unwrap_err(), PAUSED);
            let db = rusqlite::Connection::open(path).unwrap();
            db.execute("UPDATE queue SET url='https://other.test/' WHERE id=2", [])
                .unwrap();
            drop(db);
            assert!(simulate(
                Some(path),
                None,
                &|| false,
                &mut |_, _| panic!(),
                &mut |_, _| panic!()
            )
            .is_err());
        });
    }

    #[test]
    fn rejects_inaccessible_robots_and_unreasonable_delays() {
        for first in [
            reply(200, "User-agent: *\nCrawl-delay: 31"),
            reply(403, ""),
            Reply {
                status: 302,
                headers: [("location".into(), "https://other.test/r".into())].into(),
                ..Default::default()
            },
        ] {
            let result = simulate(
                None,
                Some(&args()),
                &|| false,
                &mut |_, _| panic!(),
                &mut |url, _| {
                    assert_eq!(url.path(), "/robots.txt");
                    Ok(first.clone())
                },
            );
            assert_eq!(result.unwrap_err(), ROBOTS);
        }
    }

    #[test]
    fn applies_robots_delay_and_can_cancel_during_wait() {
        let start = Url::parse(SEED).unwrap();
        let calls = Cell::new(0);
        let mut read = |_: &Url, _| {
            calls.set(calls.get() + 1);
            Ok(reply(200, "User-agent: *\nCrawl-delay: 2"))
        };
        let cancel = Cell::new(false);
        let mut client = Transport {
            read: &mut read,
            cancelled: &|| cancel.get(),
            last: None,
            delay: Duration::from_millis(500),
            live: true,
            stop: None,
        };
        let (_, site) = client.rules(&start).unwrap();
        assert_eq!(site["robots"], 200);
        assert_eq!(client.delay, Duration::from_secs(2));
        cancel.set(true);
        assert_eq!(
            client.get(&start, Kind::Html).unwrap_err(),
            Error::Cancelled
        );
        assert_eq!(calls.get(), 1);
    }
}
