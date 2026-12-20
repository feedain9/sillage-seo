//! A complete crawl runs on the blocking worker. Only UI progress and the final
//! snapshot leave Rust. Network and simulated responses use the same pipeline.
pub use crate::checkpoint::pending;
use crate::checkpoint::{Checkpoint, Restore, Settings, MAX_BYTES, VERSION};
use crate::frontier::{Job, State};
use crate::http::{start_url, Error, Http, Kind, Reply};
use crate::robots::Rules;
use crate::{html, sitemap};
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

const PAUSED: &str = "Crawl suspendu.";
const INVALID: &str = "Paramètres de crawl invalides.";
const ROBOTS: &str =
    "robots.txt est inaccessible ou le délai exigé est trop long. Crawl interrompu.";
const MAX_BODY: usize = 2 * 1024 * 1024;
type Fetch<'a> = dyn FnMut(&Url, Kind) -> Result<Reply, Error> + 'a;

fn config(path: Option<&Path>, args: Option<&Value>) -> Result<(Settings, Url), String> {
    let mut opts = if let Some(args) = args {
        if args[2]["javascript"] != false
            || args[2]
                .get("sitemap")
                .is_some_and(|s| !s.is_null() && !s.is_string())
        {
            return Err(INVALID.into());
        }
        Settings {
            seed: args[0].as_str().ok_or(INVALID)?.into(),
            limit: args[1].as_u64().ok_or(INVALID)? as usize,
            javascript: false,
            sitemap: args[2]["sitemap"].as_str().map(String::from),
        }
    } else {
        let mut saved = pending(path.ok_or(INVALID)?)?;
        saved
            .as_object_mut()
            .ok_or("Aucun crawl à reprendre.")?
            .remove("total");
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
        self.stop = match reply.status {
            429 => Some("rate-limit"),
            503 => Some("unavailable"),
            _ => None,
        };
        if reply.body.len() > MAX_BODY {
            return Err(Error::Body);
        }
        Ok(reply)
    }

    fn rules(&mut self, start: &Url) -> Result<Rules, String> {
        let mut url = start.join("/robots.txt").map_err(|_| INVALID)?;
        for _ in 0..=5 {
            match self.get(&url, Kind::Resource) {
                Ok(r) if matches!(r.status, 404 | 410) => return Ok(Rules::parse(start, "")),
                Ok(r) if (200..300).contains(&r.status) => {
                    let text = decode(&r.body, "").map_err(|_| ROBOTS)?;
                    let rules = Rules::parse(start, &text);
                    if rules.delay_ms() > 30_000 {
                        break;
                    }
                    self.delay = self.delay.max(Duration::from_millis(rules.delay_ms()));
                    return Ok(rules);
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
        return Err(Error::Body);
    }
    Ok(text)
}

fn fill(
    page: &mut Value,
    url: &Url,
    r: Reply,
    reasons: &mut BTreeSet<String>,
) -> Result<(), Error> {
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
    let body = if html {
        Some(decode(&r.body, raw)?)
    } else {
        None
    };
    page["status"] = r.status.into();
    page["contentType"] = mime.into();
    page["noindex"] = r
        .headers
        .get("x-robots-tag")
        .is_some_and(|v| html::header_noindex(v))
        .into();
    if redirect(r.status) {
        if let Some(target) = location(url, &r) {
            page["redirect"] = target.to_string().into()
        }
    } else if let Some(text) = body {
        html::extract_at(page, &text, reasons, url).map_err(|_| Error::Body)?;
    }
    Ok(())
}

fn visit(
    job: &Job,
    rules: &Rules,
    client: &mut Transport,
    reasons: &mut BTreeSet<String>,
    first: bool,
) -> Result<Value, String> {
    let url = Url::parse(&job.url).map_err(|_| INVALID)?;
    let (allowed, bots) = rules.evaluate(&url);
    let mut page = json!({
        "url": job.url, "depth": job.depth, "status": null,
        "title": "", "description": "", "h1": [], "canonical": "",
        "noindex": false, "contentType": "", "redirect": "", "error": "",
        "links": [], "geo": {}
    });
    page["geo"]["bots"] = bots;
    if !allowed {
        page["error"] = "robots".into();
        return Ok(page);
    }
    if let Err(e) = client
        .get(&url, Kind::Html)
        .and_then(|r| fill(&mut page, &url, r, reasons))
    {
        if e == Error::Cancelled {
            return Err(PAUSED.into());
        }
        if first {
            return Err(if e == Error::Tls {
                "Certificat HTTPS de la page non vérifiable."
            } else {
                "Impossible de lire la première page. Vérifie son adresse et sa taille."
            }
            .into());
        }
        let reason = if e == Error::Tls { "tls" } else { "fetch" };
        page["error"] = reason.into();
        reasons.insert(reason.into());
    }
    Ok(page)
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
        let rules = client.rules(&start)?;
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
            let mut page = visit(job, &rules, &mut client, &mut reasons, pages.is_empty())?;
            if let Some(stop) = client.stop {
                reasons.insert(stop.into());
            }
            let keep = queue.remaining();
            if page["links"].as_array().ok_or(INVALID)?.len() > keep {
                page["links"].as_array_mut().ok_or(INVALID)?.truncate(keep);
                page["linksTruncated"] = true.into();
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
                body: vec![],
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
        client.rules(&start).unwrap();
        assert_eq!(client.delay, Duration::from_secs(2));
        cancel.set(true);
        assert_eq!(
            client.get(&start, Kind::Html).unwrap_err(),
            Error::Cancelled
        );
        assert_eq!(calls.get(), 1);
    }
}
