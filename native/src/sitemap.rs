//! Read a sitemap and its indexes in breadth-first order, independent of the page frontier.
use crate::http::{self, Error, Reply, MAX_BYTES};
use crate::robots::Rules;
use crate::scope::Cleaner;
use crate::server::{home, Links};
use regex::Regex;
use roxmltree::{Document, Node, ParsingOptions};
use serde_json::{json, Value};
use std::collections::{hash_map::Entry, HashMap, HashSet, VecDeque};
use std::sync::LazyLock;
use url::Url;

const MAX_URLS: usize = 10_000;
const MAX_FILES: usize = 25;
const MAX_DEPTH: usize = 3;
const MAX_REDIRECTS: usize = 5;
const FULL: &str = "Plafond de 10 000 URL atteint.";
const INVALID: &str = "XML invalide.";
const BAD_ENCODING: &str = "Sitemap attendu en UTF-8.";
const TOO_LARGE: &str = "Document de plus de 2 Mio.";
const BAD_TRANSPORT: &str = "Encodage de transport non pris en charge.";

/// page est vrai pour une page annoncée, explorée sans les paramètres ignorés.
fn location(raw: &str, scope: &Scope, base: Option<&Url>, page: bool) -> Option<Url> {
    if raw.is_empty()
        || raw.encode_utf16().take(4097).count() > 4096
        || raw
            .chars()
            .any(|c| c.is_whitespace() || c == '\u{feff}' || c == '\\' || c < ' ')
    {
        return None;
    }
    let url = match base {
        Some(current) => current.join(raw).ok()?,
        None => {
            let (scheme, _) = raw.split_once("://")?;
            if !scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http") {
                return None;
            }
            Url::parse(raw).ok()?
        }
    };
    let mut url = home(scope.server, url);
    url.set_fragment(None);
    if page {
        url = scope.cleaner.clean(url);
    }
    (scope.rules.same_origin(&url) && url.as_str().len() <= 4096).then_some(url)
}

fn utf8(value: &str) -> bool {
    value.eq_ignore_ascii_case("utf-8") || value.eq_ignore_ascii_case("utf8")
}

fn decode(url: &Url, response: Reply) -> Result<String, &'static str> {
    static CHARSET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)charset\s*=\s*["']?([\w-]+)"#).unwrap());
    let mut bytes = response.body;
    if bytes.len() > MAX_BYTES {
        return Err(TOO_LARGE);
    }
    let encoding = response
        .headers
        .get("content-encoding")
        .map_or("", String::as_str)
        .trim();
    let mime = response
        .headers
        .get("content-type")
        .map_or("", String::as_str);
    if !encoding.is_empty()
        && !encoding.eq_ignore_ascii_case("identity")
        && !encoding.eq_ignore_ascii_case("gzip")
    {
        return Err(BAD_TRANSPORT);
    }
    if CHARSET.captures(mime).is_some_and(|c| !utf8(&c[1])) {
        return Err(BAD_ENCODING);
    }
    let kind = mime.split(';').next().unwrap_or("").trim();
    if encoding.eq_ignore_ascii_case("gzip")
        || url.path().to_ascii_lowercase().ends_with(".gz")
        || kind.eq_ignore_ascii_case("application/gzip")
        || kind.eq_ignore_ascii_case("application/x-gzip")
    {
        // Several headers and the extension may signal the same single layer.
        bytes = http::inflate(&bytes).map_err(|error| match error {
            Error::Size => "Sitemap décompressé de plus de 2 Mio.",
            _ => "Archive gzip invalide ou incomplète.",
        })?;
        if bytes.starts_with(&[0x1f, 0x8b]) {
            return Err("Compression gzip imbriquée interdite.");
        }
    }
    String::from_utf8(bytes).map_err(|_| "Sitemap invalide en UTF-8.")
}

// Bound depth and per-element work before allocating an XML tree. roxmltree then
// checks well-formedness, namespaces and entity references for the whole file.
fn check_structure(mut input: &str) -> Result<(), &'static str> {
    let mut scopes = vec![0usize];
    while let Some((_, tail)) = input.split_once('<') {
        let terminator = if tail.starts_with("!--") {
            Some("-->")
        } else if tail.starts_with("![CDATA[") {
            Some("]]>")
        } else if tail.starts_with('?') {
            Some("?>")
        } else {
            None
        };
        if let Some(end) = terminator {
            input = tail.split_once(end).ok_or(INVALID)?.1;
            continue;
        }
        if tail.starts_with("!DOCTYPE") {
            return Err("Déclaration DTD interdite.");
        }
        if tail.starts_with('/') {
            if scopes.len() == 1 {
                return Err(INVALID);
            }
            scopes.pop();
            input = tail.split_once('>').ok_or(INVALID)?.1;
            continue;
        }
        if scopes.len() > 64 {
            return Err("Imbrication XML excessive.");
        }
        let mut quote = None;
        let mut attributes = 0;
        let mut bindings = scopes.last().copied().unwrap_or(0);
        let mut end = None;
        for (i, byte) in tail.bytes().enumerate() {
            if quote.is_some() {
                if quote == Some(byte) {
                    quote = None;
                }
            } else {
                match byte {
                    b'"' | b'\'' => quote = Some(byte),
                    b'=' => attributes += 1,
                    b'x' if i > 0
                        && tail.as_bytes()[i - 1].is_ascii_whitespace()
                        && tail[i..].starts_with("xmlns")
                        && tail.as_bytes().get(i + 5).is_some_and(|b| {
                            matches!(b, b'=' | b':') || b.is_ascii_whitespace()
                        }) =>
                    {
                        bindings += 1;
                    }
                    b'>' => {
                        end = Some(i);
                        break;
                    }
                    b'<' => return Err(INVALID),
                    _ => {}
                }
            }
        }
        let (tag, rest) = tail.split_at(end.ok_or(INVALID)?);
        if attributes > 256 || bindings > 128 {
            return Err("Trop d’attributs ou d’espaces de noms XML.");
        }
        if !tag.ends_with('/') {
            scopes.push(bindings);
        }
        input = &rest[1..];
    }
    Ok(())
}

/// Adresses acceptées dans un sitemap.
#[derive(Clone, Copy)]
pub struct Scope<'a> {
    pub rules: &'a Rules,
    /// Présent quand un serveur local ou une préproduction répond à la place du site.
    pub(crate) server: Option<&'a Links>,
    pub(crate) cleaner: &'a Cleaner,
}

struct Parsed {
    index: bool,
    locations: Vec<String>,
    skipped: usize,
}

fn parse(body: &str) -> Result<Parsed, &'static str> {
    static ENCODING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"\sencoding\s*=\s*["']([^"']*)["']"#).unwrap());
    let xml = body.strip_prefix('\u{feff}').unwrap_or(body);
    if let Some(decl) = xml
        .strip_prefix("<?xml")
        .filter(|s| s.starts_with(char::is_whitespace))
    {
        let (attrs, _) = decl.split_once("?>").ok_or(INVALID)?;
        if ENCODING.captures(attrs).is_some_and(|c| !utf8(&c[1])) {
            return Err(BAD_ENCODING);
        }
    }
    check_structure(xml)?;
    let document = Document::parse_with_options(
        xml,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 262_144,
            ..Default::default()
        },
    )
    .map_err(|_| INVALID)?;
    let root = document.root_element();
    let namespace = root.tag_name().namespace().unwrap_or("");
    let valid_namespace = matches!(
        namespace.strip_suffix('/').unwrap_or(namespace),
        "http://www.sitemaps.org/schemas/sitemap/0.9"
            | "https://www.sitemaps.org/schemas/sitemap/0.9"
    );
    let index = root.has_tag_name("sitemapindex");
    if (!namespace.is_empty() && !valid_namespace) || (!index && !root.has_tag_name("urlset")) {
        return Err("Racine XML attendue urlset ou sitemapindex.");
    }
    let named = |n: &Node<'_, '_>, name: &str| {
        n.has_tag_name(name) && n.tag_name().namespace().unwrap_or("") == namespace
    };
    let mut entries = Parsed {
        index,
        locations: Vec::new(),
        skipped: 0,
    };
    let entry = if index { "sitemap" } else { "url" };
    for child in root.children().filter(|n| named(n, entry)) {
        let mut locs = child.children().filter(|n| named(n, "loc"));
        if let Some(loc) = locs.next() {
            if locs.next().is_none() && !loc.children().any(|n| n.is_element()) {
                let text: String = loc
                    .children()
                    .filter(Node::is_text)
                    .filter_map(|n| n.text())
                    .collect();
                if !text.trim().is_empty() {
                    entries.locations.push(text.trim().to_owned());
                    continue;
                }
            }
        }
        entries.skipped += 1;
    }
    Ok(entries)
}

#[derive(Default)]
struct Report {
    visited: HashSet<Url>,
    urls: HashMap<String, usize>,
    files: usize,
    skipped: usize,
    errors: Vec<String>,
    stop: bool,
}

enum Failure {
    Cancelled,
    Document(String),
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        Self::Document(message.to_owned())
    }
}

impl Report {
    // Keep just one copy of each URL, then move them to JSON in discovery order.
    fn add_page(&mut self, target: Url) {
        let position = self.urls.len();
        match self.urls.entry(target.into()) {
            Entry::Occupied(_) => self.skipped += 1,
            Entry::Vacant(slot) if position < MAX_URLS => {
                slot.insert(position);
            }
            Entry::Vacant(_) => {
                self.skipped += 1;
                self.error(FULL);
            }
        }
    }

    fn finish(self, root: &Url) -> Value {
        let mut urls = vec![Value::Null; self.urls.len()];
        for (url, position) in self.urls {
            urls[position] = Value::String(url);
        }
        let mut output = json!({
            "url": root.as_str(), "urls": [], "files": self.files,
            "skipped": self.skipped, "errors": self.errors
        });
        output["urls"] = Value::Array(urls);
        output
    }

    fn error(&mut self, message: &str) {
        if !self.errors.iter().any(|s| s == message) {
            self.errors.push(message.to_owned());
        }
    }

    fn load(
        &mut self,
        mut url: Url,
        path: &mut HashSet<Url>,
        scope: &Scope,
        get: &mut dyn FnMut(&Url) -> Result<Reply, Error>,
    ) -> Result<Option<Parsed>, Failure> {
        for hop in 0..=MAX_REDIRECTS {
            if !path.insert(url.clone()) {
                return Err("Cycle de redirections.".into());
            }
            if self.visited.contains(&url) {
                return Ok(None);
            }
            if !scope.rules.allowed(url.as_str()) {
                return Err("Document interdit par robots.txt.".into());
            }
            self.visited.insert(url.clone());
            if hop == 0 {
                self.files += 1;
            }
            let response = get(&url).map_err(|error| match error {
                Error::Cancelled => Failure::Cancelled,
                Error::Size => TOO_LARGE.into(),
                Error::Body => BAD_TRANSPORT.into(),
                _ => "Lecture du document impossible.".into(),
            })?;
            match response.status {
                301 | 302 | 303 | 307 | 308 => {
                    let raw = response
                        .headers
                        .get("location")
                        .map_or("", String::as_str)
                        .trim();
                    url = location(raw, scope, Some(&url), false)
                        .ok_or("Redirection invalide ou hors origine.")?;
                }
                200 => return Ok(Some(parse(&decode(&url, response)?)?)),
                status => {
                    self.stop = matches!(status, 429 | 503);
                    return Err(Failure::Document(format!("Réponse HTTP {status}.")));
                }
            }
        }
        Err("Plus de cinq redirections.".into())
    }
}

pub fn read(
    start: &Url,
    scope: &Scope,
    get: &mut dyn FnMut(&Url) -> Result<Reply, Error>,
) -> Result<Value, String> {
    let root = match scope.server {
        Some(_) => Some(start.clone()),
        None => http::start_url(start.as_str()).ok(),
    };
    let Some(root) = root.filter(|url| scope.rules.same_origin(url)) else {
        return Ok(json!({
            "url":"", "urls":[], "files":0, "skipped":1,
            "errors":["Sitemap attendu sur la même origine HTTP(S) publique, sans identifiants."]
        }));
    };
    let mut report = Report::default();
    let mut queue = VecDeque::from([(root.clone(), 0, HashSet::new())]);
    let mut queued = HashSet::from([root.clone()]);
    let mut ordinal = 0;
    while let Some((url, depth, mut path)) = queue.pop_front() {
        ordinal += 1;
        if report.stop || report.urls.len() == MAX_URLS {
            report.skipped += queue.len() + 1;
            if !report.stop {
                report.error(FULL);
            }
            break;
        }
        let doc = match report.load(url, &mut path, scope, get) {
            Ok(Some(doc)) => doc,
            Ok(None) => {
                report.skipped += 1;
                continue;
            }
            Err(Failure::Cancelled) => return Err("Crawl suspendu.".into()),
            Err(Failure::Document(message)) => {
                report
                    .errors
                    .push(format!("Sitemap n° {ordinal} · {message}"));
                report.skipped += 1;
                continue;
            }
        };
        report.skipped += doc.skipped;
        for raw in doc.locations {
            let Some(target) = location(&raw, scope, None, !doc.index) else {
                report.skipped += 1;
                continue;
            };
            if !doc.index {
                report.add_page(target);
                continue;
            }
            if path.contains(&target) {
                report.error("Cycle dans les index de sitemaps.");
            } else if queued.contains(&target) || report.visited.contains(&target) {
                report.skipped += 1;
                continue;
            } else if depth >= MAX_DEPTH {
                report.error("Profondeur maximale de trois niveaux dépassée.");
            } else if queued.len() >= MAX_FILES {
                report.error("Plafond de 25 documents atteint.");
            } else {
                queued.insert(target.clone());
                queue.push_back((target, depth + 1, path.clone()));
                continue;
            }
            report.skipped += 1;
        }
    }
    Ok(report.finish(&root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn start() -> Url {
        Url::parse("https://exemple.test/sitemap.xml").unwrap()
    }

    fn online(rules: &Rules) -> Scope<'_> {
        static KEEP: LazyLock<Cleaner> = LazyLock::new(Cleaner::default);
        Scope {
            rules,
            server: None,
            cleaner: &KEEP,
        }
    }

    fn reply(body: impl Into<Vec<u8>>) -> Reply {
        Reply {
            status: 200,
            body: body.into(),
            ..Default::default()
        }
    }

    fn redirect(target: &str) -> Reply {
        Reply {
            status: 302,
            headers: [("location".into(), target.into())].into(),
            ..Default::default()
        }
    }

    fn xml(index: bool, paths: &[&str]) -> String {
        let (root, entry) = if index {
            ("sitemapindex", "sitemap")
        } else {
            ("urlset", "url")
        };
        let mut body = format!("<{root}>");
        for path in paths {
            body.push_str(&format!(
                "<{entry}><loc>https://exemple.test{path}</loc></{entry}>"
            ));
        }
        format!("{body}</{root}>")
    }

    fn run(mut serve: impl FnMut(&str) -> Reply) -> Value {
        let rules = Rules::parse(&start(), "User-agent: *\nDisallow: /cache");
        read(&start(), &online(&rules), &mut |url| Ok(serve(url.path()))).unwrap()
    }

    fn zip(body: &[u8]) -> Vec<u8> {
        let mut gz = GzEncoder::new(Vec::new(), Compression::fast());
        gz.write_all(body).unwrap();
        gz.finish().unwrap()
    }

    #[test]
    fn xml_scope_namespace_and_deduplication() {
        let body = r#"<?xml version="1.0" encoding="UTF-8"?>
        <s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="https://exemple.test/image">
          <s:url><s:loc> https://exemple.test/été?a=1&amp;b=&#50;#haut </s:loc>
            <image:loc>https://exemple.test/ignore</image:loc>
          </s:url>
          <s:url><s:loc><![CDATA[https://exemple.test/été?a=1&b=2]]></s:loc></s:url>
          <s:url><s:loc>https://exemple.test/ok<!-- <ignore> --><![CDATA[?a=1&b=3]]></s:loc></s:url>
          <s:url><s:loc>https://exemple.test/a</s:loc><s:loc>https://exemple.test/b</s:loc></s:url>
          <s:url><s:loc>https://exemple.test/a<i/>b</s:loc></s:url>
          <s:url><s:loc>https://u@exemple.test/a</s:loc></s:url>
          <s:url><s:loc>https://ailleurs.test/a</s:loc></s:url>
          <s:url><s:loc>http://exemple.test/a</s:loc></s:url>
          <s:url><s:loc>/relative</s:loc></s:url>
          <s:url><s:loc>https://exemple.test:8080/a</s:loc></s:url>
          <s:url/>
        </s:urlset>"#;
        let result = run(|_| reply(body));
        assert_eq!(
            result,
            json!({
                "url":start().as_str(), "files":1,"skipped":9, "errors":[],
                "urls":["https://exemple.test/%C3%A9t%C3%A9?a=1&b=2","https://exemple.test/ok?a=1&b=3"]
            })
        );
    }

    #[test]
    fn invalid_documents_never_return_partial_urls() {
        let valid = xml(false, &["/secret"]);
        for body in [
            format!("{valid}<extra/>"),
            format!("<!DOCTYPE urlset SYSTEM 'https://ailleurs.test/dtd'>{valid}"),
            format!("<?xml version='1.0' encoding='latin1'?>{valid}"),
            xml(false, &["/a&custom;"]),
            format!("<urlset>{}{}</urlset>", "<x>".repeat(64), "</x>".repeat(64)),
            format!(
                "<urlset {} />",
                (0..257).map(|i| format!("x{i}='a' ")).collect::<String>()
            ),
            format!(
                "<urlset xmlns:n='urn:n'><url {} /></urlset>",
                (0..128)
                    .map(|i| format!("xmlns:p{i}='urn:{i}' "))
                    .collect::<String>()
            ),
            "<urlset xmlns='https://ailleurs.test/'/>".to_owned(),
            "<urlset><s:url/></urlset>".to_owned(),
            "<urlset><url></urlset>".to_owned(),
        ] {
            let report = run(|_| reply(body.as_str()));
            assert_eq!(report["urls"], json!([]));
            assert_eq!(report["skipped"], 1);
            assert!(!report["errors"].to_string().contains("secret"));
        }
    }

    #[test]
    fn refuse_credentials_private_or_foreign_roots_before_reading() {
        for raw in [
            "https://service.local/a",
            "http://[::1]/a",
            "http://127.0.0.1/a",
            "https://u:p@exemple.test/a",
            "https://autre.test/a",
        ] {
            let input = Url::parse(raw).unwrap();
            let origin = if raw.contains("autre") {
                start()
            } else {
                input.clone()
            };
            let rules = Rules::parse(&origin, "");
            let report = read(&input, &online(&rules), &mut |_| {
                panic!("unexpected HTTP request")
            })
            .unwrap();
            assert_eq!(report["files"], 0);
            assert_eq!(report["skipped"], 1);
        }
    }

    #[test]
    fn indexes_redirects_and_robots_are_checked_at_every_hop() {
        let mut paths = Vec::new();
        let report = run(|path| {
            paths.push(path.to_owned());
            match path {
                "/sitemap.xml" => reply(xml(true, &["/a", "/a", "/b", "/c", "/d", "/e"])),
                "/a" => redirect("catalogue.gz#v1"),
                "/catalogue.gz" => reply(zip(xml(false, &["/cache", "/été"]).as_bytes())),
                "/b" => reply(xml(true, &["/sitemap.xml", "/catalogue.gz", "/f"])),
                "/c" => redirect("/cache-index"),
                "/d" => redirect("//autre.test/doc?token=secret"),
                "/e" => redirect("/e"),
                "/f" => reply(xml(false, &["/été", "/fin"])),
                _ => panic!("unexpected HTTP request"),
            }
        });
        assert_eq!(
            paths,
            [
                "/sitemap.xml",
                "/a",
                "/catalogue.gz",
                "/b",
                "/c",
                "/d",
                "/e",
                "/f"
            ]
        );
        assert_eq!(report["files"], 7);
        assert_eq!(
            report["urls"],
            json!([
                "https://exemple.test/cache",
                "https://exemple.test/%C3%A9t%C3%A9",
                "https://exemple.test/fin"
            ])
        );
        assert_eq!(report["skipped"], 7);
        let errors = report["errors"].to_string();
        for message in [
            "Cycle dans les index",
            "robots.txt",
            "hors origine",
            "Cycle de redirections",
        ] {
            assert!(errors.contains(message));
        }
        assert!(!errors.contains("secret"));
    }

    #[test]
    fn one_gzip_layer_and_cumulative_byte_limits() {
        let gz = zip(b"<urlset/>");
        let archive = start().join("archive.gz?x=3").unwrap();
        for (header, value) in [
            ("content-type", "application/x-gzip"),
            ("content-encoding", "GZip"),
        ] {
            let mut response = reply(gz.clone());
            response.headers.insert(header.into(), value.into());
            assert_eq!(decode(&archive, response.clone()).unwrap(), "<urlset/>");
            assert_eq!(decode(&start(), response).unwrap(), "<urlset/>");
        }
        let mut multi = zip(&vec![b' '; MAX_BYTES]);
        assert_eq!(
            decode(&archive, reply(multi.clone())).unwrap().len(),
            MAX_BYTES
        );
        multi.extend(zip(b"x"));
        for (body, needle) in [
            (multi, "décompressé"),
            (zip(&gz), "imbriquée"),
            (gz[..gz.len() - 1].to_vec(), "invalide"),
            (zip(&[0xC3, 0x28]), "UTF-8"),
            (vec![0; MAX_BYTES + 1], "2 Mio"),
        ] {
            assert!(decode(&archive, reply(body)).unwrap_err().contains(needle));
        }
        for (header, value) in [
            ("content-type", "text/xml;charset=latin1"),
            ("content-encoding", "gzip, identity"),
        ] {
            let mut response = reply(gz.clone());
            response.headers.insert(header.into(), value.into());
            assert!(decode(&archive, response).is_err());
        }
    }

    #[test]
    fn keep_valid_siblings_stop_on_backpressure_propagate_cancellation() {
        for status in [429, 503] {
            let report = run(|path| match path {
                "/sitemap.xml" => reply(xml(true, &["/bad.gz", "/ok", "/stop", "/later"])),
                "/bad.gz" => reply("broken"),
                "/ok" => reply(xml(false, &["/page"])),
                "/stop" => Reply {
                    status,
                    ..Default::default()
                },
                _ => panic!("request after HTTP stop"),
            });
            assert_eq!(report["urls"], json!(["https://exemple.test/page"]));
            assert_eq!(report["files"], 4);
            assert_eq!(report["skipped"], 3);
            assert!(report["errors"]
                .to_string()
                .contains(&format!("HTTP {status}")));
        }
        let rules = Rules::parse(&start(), "");
        assert_eq!(
            read(&start(), &online(&rules), &mut |_| Err(Error::Cancelled)).unwrap_err(),
            "Crawl suspendu."
        );
    }

    #[test]
    fn bound_documents_redirects_depth_and_locations() {
        let mut count = 0;
        let redirected = run(|_| {
            count += 1;
            redirect(&format!("/redirect/{count}"))
        });
        assert_eq!(count, 6);
        assert!(redirected["errors"]
            .to_string()
            .contains("cinq redirections"));
        let deep = run(|path| reply(xml(true, &[&format!("{path}a")])));
        assert_eq!(deep["files"], 4);
        assert!(deep["errors"].to_string().contains("Profondeur"));
        for index in [true, false] {
            let limit = if index { MAX_FILES } else { MAX_URLS };
            let paths: Vec<_> = (0..=limit).map(|i| format!("/{i}")).collect();
            let body = xml(index, &paths.iter().map(String::as_str).collect::<Vec<_>>());
            let report = run(|path| {
                if path == "/sitemap.xml" {
                    reply(body.as_str())
                } else {
                    reply("<urlset/>")
                }
            });
            assert_eq!(report["files"], if index { MAX_FILES } else { 1 });
            assert_eq!(
                report["urls"].as_array().unwrap().len(),
                if index { 0 } else { MAX_URLS }
            );
            assert!(report["errors"].to_string().contains("Plafond"));
        }
    }
}
