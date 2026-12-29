//! Extraction SEO à partir du HTML reçu. Seule l'empreinte du texte normalisé
//! est conservée dans la capture, avec les compteurs et métadonnées publics.
use crate::prose::{prose, Lists};
use crate::scope::Cleaner;
use crate::server::{home, Links};
use crate::similarity::fingerprint;
use ego_tree::{iter::Edge, NodeRef};
use regex::Regex;
use scraper::{node::Element, Html, Node};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;
use unicode_normalization::{is_nfc_quick, IsNormalized, UnicodeNormalization};
use url::Url;

#[path = "html_geo.rs"]
mod geo;
#[path = "html_technical.rs"]
pub(crate) mod technical;

const MAX_FIELD: usize = 2_048;
const MAX_URL: usize = 4_096;
const MAX_LINKS: usize = 1_000;
// Des balises imbriquées à l’infini ne doivent pas multiplier les parcours du même contenu.
const MAX_ANCHOR_NODES: usize = 200;
const MAX_CONTAINERS: usize = 8;
// Conteneurs que les applications JavaScript remplissent après le chargement.
const APP_ROOTS: [&str; 7] = [
    "root",
    "app",
    "__next",
    "__nuxt",
    "___gatsby",
    "q-app",
    "svelte",
];

#[derive(Deserialize)]
struct Requirement {
    #[serde(rename = "in")]
    parents: Option<Vec<String>>,
    need: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tables {
    pub(crate) mobile_agent: String,
    anchors: HashSet<String>,
    schema_parts: HashSet<String>,
    schema: HashMap<String, Requirement>,
    pub(crate) prose: Lists,
}

/// Listes communes aux deux moteurs, embarquées à la compilation.
pub(crate) static TABLES: LazyLock<Tables> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/audit-tables.json")).expect("audit-tables.json")
});

// Whitespace and UTF-16 lengths here match ECMAScript so a page keeps the
// same fingerprint and metadata when compared with an earlier Node audit.
pub(crate) fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn within_url_limit(s: &str) -> bool {
    s.len() <= MAX_URL || s.encode_utf16().take(MAX_URL + 1).count() <= MAX_URL
}

fn field(text: &str) -> String {
    if text.len() <= MAX_FIELD {
        return text.to_owned();
    }
    let mut remaining = MAX_FIELD;
    for (i, c) in text.char_indices() {
        if c.len_utf16() > remaining {
            let mut s = text[..i].to_owned();
            // The Node reader repairs a UTF-16 pair split by slice(0, 2048).
            if remaining == 1 {
                s.push(char::REPLACEMENT_CHARACTER);
            }
            return s;
        }
        remaining -= c.len_utf16();
    }
    text.to_owned()
}

fn append_words(out: &mut String, text: &str) {
    for chunk in text.split(space).filter(|s| !s.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(chunk);
    }
}

pub(crate) static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*").unwrap());

fn words(text: &str, limit: usize) -> usize {
    WORD.find_iter(text).take(limit).count()
}

pub(crate) fn nfc(text: String) -> String {
    if text.is_ascii() || is_nfc_quick(text.chars()) == IsNormalized::Yes {
        text
    } else {
        text.nfc().collect()
    }
}

fn token(value: Option<&str>, word: &str) -> bool {
    value.is_some_and(|s| s.split(space).any(|s| s.eq_ignore_ascii_case(word)))
}

/// noindex ou nofollow. « none » demande les deux.
fn directive(value: &str, name: &str) -> bool {
    value
        .split(|c| space(c) || c == ',')
        .any(|word| word.eq_ignore_ascii_case(name) || word.eq_ignore_ascii_case("none"))
}

/// A named bot owns all following directives until the next bot or wildcard.
pub fn header_directive(value: &str, wanted: &str) -> bool {
    let mut applies = true;
    value.split(',').any(|mut rule| {
        if let Some((name, rest)) = rule.split_once(':') {
            let name = name.trim_matches(space);
            if !name.is_empty()
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'*' | b'-'))
                && ![
                    "unavailable_after",
                    "max-snippet",
                    "max-video-preview",
                    "max-image-preview",
                ]
                .iter()
                .any(|special| name.eq_ignore_ascii_case(special))
            {
                applies = name == "*" || name.eq_ignore_ascii_case("googlebot");
                rule = rest;
            }
        }
        applies && directive(rule, wanted)
    })
}

/// Adresse de la page, base de ses liens, et serveur exploré à la place du site.
#[derive(Clone, Copy)]
struct Place<'a> {
    page: &'a Url,
    base: &'a Url,
    server: Option<&'a Links>,
}

fn resolve(at: Place, raw: &str) -> Option<Url> {
    if raw.is_empty() || !within_url_limit(raw) {
        return None;
    }
    let url = at.base.join(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let mut url = home(at.server, url);
    url.set_fragment(None);
    Some(url)
}

fn target(at: Place, raw: Option<&str>) -> Option<Url> {
    let raw = raw.filter(|s| !s.trim_matches(space).is_empty())?;
    resolve(at, raw).filter(|url| within_url_limit(url.as_str()))
}

/// Adresse sous laquelle un lien est exploré, sans les paramètres ignorés. Un autre site garde les
/// siens, qui disent parfois quelle page il doit afficher.
fn destination(at: Place, raw: &str, cleaner: &Cleaner) -> Option<Url> {
    let raw = Some(raw).filter(|s| !s.trim_matches(space).is_empty())?;
    let url = resolve(at, raw)?;
    let own = url.origin() == at.page.origin();
    let url = if own { cleaner.clean(url) } else { url };
    within_url_limit(url.as_str()).then_some(url)
}

fn is_html(el: &Element) -> bool {
    *el.name.ns == *"http://www.w3.org/1999/xhtml"
}

// No recursive descent, even when the input contains deeply nested elements.
fn descendants(root: NodeRef<'_, Node>) -> impl Iterator<Item = NodeRef<'_, Node>> {
    let mut ignored = None;
    root.traverse().skip(1).filter_map(move |edge| match edge {
        Edge::Close(node) => {
            if ignored == Some(node.id()) {
                ignored = None;
            }
            None
        }
        Edge::Open(_) if ignored.is_some() => None,
        Edge::Open(node) => {
            let tag = node.value().as_element().map(|el| el.name());
            if matches!(tag, Some("script" | "style" | "template" | "noscript")) {
                ignored = Some(node.id());
                // Inspect src, never the script text.
                return (tag == Some("script")).then_some(node);
            }
            Some(node)
        }
    })
}

fn node_text(root: NodeRef<'_, Node>) -> String {
    let mut text = String::new();
    let mut units = 0;
    for node in descendants(root) {
        let part: &str = match node.value() {
            Node::Text(s) => s,
            Node::Element(el) if el.name() == "br" => " ",
            _ => continue,
        };
        text.push_str(part);
        units += part.encode_utf16().take(MAX_FIELD).count();
        if units >= MAX_FIELD {
            break;
        }
    }
    let mut collapsed = String::new();
    append_words(&mut collapsed, &text);
    field(&collapsed)
}

/// Nom accessible d’un lien. None quand il est masqué ou ne peut pas être établi ici.
fn anchor_name(link: NodeRef<'_, Node>) -> Option<String> {
    fn attr(el: &Element, name: &str) -> String {
        el.attr(name)
            .unwrap_or_default()
            .trim_matches(space)
            .to_owned()
    }
    let el = link.value().as_element()?;
    let label = attr(el, "aria-label");
    if !label.is_empty() {
        return Some(label);
    }
    if el.attr("aria-labelledby").is_some()
        || el.attr("hidden").is_some()
        || attr(el, "aria-hidden") == "true"
    {
        return None;
    }
    let (mut text, mut image) = (String::new(), String::new());
    for (visited, node) in descendants(link).enumerate() {
        if visited == MAX_ANCHOR_NODES {
            return None;
        }
        let el = match node.value() {
            Node::Text(s) => {
                text.push_str(s);
                continue;
            }
            Node::Element(el) => el,
            _ => continue,
        };
        if el.name() == "br" {
            text.push(' ');
        }
        if image.is_empty() {
            image = attr(el, "aria-label");
        }
        if image.is_empty() && el.name() == "img" {
            image = attr(el, "alt");
        }
    }
    let text = text.trim_matches(space);
    Some(if !text.is_empty() {
        text.to_owned()
    } else if !image.is_empty() {
        image
    } else {
        attr(el, "title")
    })
}

/// Parse one successful HTML response. The caller supplies the original URL,
/// the HTTP noindex signal, status and bot permissions.
pub fn extract(page: &mut Value, html: &str, reasons: &mut BTreeSet<String>) -> Result<(), String> {
    let url = page["url"]
        .as_str()
        .and_then(|s| Url::parse(s).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or("URL de page invalide.")?;
    extract_at(page, html, reasons, &url, None, &Cleaner::default()).map(|_| ())
}

pub(crate) fn extract_at(
    page: &mut Value,
    html: &str,
    reasons: &mut BTreeSet<String>,
    url: &Url,
    // Présent quand un serveur local ou une préproduction répond à la place du site.
    server: Option<&Links>,
    cleaner: &Cleaner,
) -> Result<technical::Found, String> {
    if html.len() > 2 * 1024 * 1024 {
        return Err("Document de plus de 2 Mio.".into());
    }
    let origin = url.origin();
    let mut base = None;
    let mut title = String::new();
    let mut description = String::new();
    let mut canonical = String::new();
    let mut headings = Vec::new();
    let mut excluded = page["noindex"].as_bool().unwrap_or(false);
    let mut links = Vec::new();
    // Position de chaque cible dans links, et présence d’au moins un lien suivi vers elle.
    let mut positions: HashMap<String, usize> = HashMap::new();
    let mut followed = Vec::new();
    let mut technical = technical::Collector::default();
    let mut containers = 0;
    let mut body = false;
    let mut text = String::new();
    let document = Html::parse_document(html);
    technical.doctype = document
        .tree
        .root()
        .children()
        .any(|node| node.value().is_doctype());
    for node in descendants(document.tree.root()) {
        let el = match node.value() {
            Node::Text(s) if body => {
                append_words(&mut text, s);
                continue;
            }
            Node::Element(el) => el,
            _ => continue,
        };
        let id = el.attr("id").filter(|s| !s.is_empty());
        if let Some(id) = id {
            technical.ids.insert(id.to_owned());
        }
        if !is_html(el) {
            continue;
        }
        let at = Place {
            page: url,
            base: base.as_ref().unwrap_or(url),
            server,
        };
        technical.inspect(el, at, body);
        if id.is_some_and(|id| APP_ROOTS.contains(&id)) || el.name() == "app-root" {
            containers += 1;
            technical.empty_app |= containers <= MAX_CONTAINERS && node_text(node).is_empty();
        }
        match el.name() {
            "body" => body = true,
            "base" if base.is_none() => {
                if let Some(href) = el.attr("href") {
                    base = Some(technical.base(href, at));
                }
            }
            "title" if title.is_empty() => title = node_text(node),
            "h1" if headings.len() < 50 => headings.push(Value::String(node_text(node))),
            "h1" => {
                reasons.insert("headings".into());
            }
            "meta" => {
                let name = el.attr("name").unwrap_or_default().trim_matches(space);
                let content = el.attr("content").unwrap_or_default().trim_matches(space);
                if description.is_empty() && name.eq_ignore_ascii_case("description") {
                    description = field(content);
                } else if ["robots", "googlebot"]
                    .into_iter()
                    .any(|robot| name.eq_ignore_ascii_case(robot))
                {
                    excluded |= directive(content, "noindex");
                    technical.nofollow |= directive(content, "nofollow");
                }
            }
            "link" if canonical.is_empty() && token(el.attr("rel"), "canonical") => {
                if let Some(href) = target(at, el.attr("href")) {
                    canonical = href.into();
                }
                technical.announce(el.attr("href").unwrap_or_default(), at);
            }
            tag @ ("a" | "area") => {
                if let Some(name) = el.attr("name").filter(|s| tag == "a" && !s.is_empty()) {
                    technical.ids.insert(name.to_owned());
                }
                let Some(raw) = el.attr("href") else {
                    continue;
                };
                technical.link(raw, at);
                let Some(href) = destination(at, raw, cleaner) else {
                    continue;
                };
                if href.origin() != origin {
                    technical.leave(href, at);
                    continue;
                }
                if let Some(name) = Some(node).filter(|_| tag == "a").and_then(anchor_name) {
                    technical.anchor(&name);
                }
                let follow = !token(el.attr("rel"), "nofollow");
                if let Some(&i) = positions.get(href.as_str()) {
                    followed[i] |= follow;
                } else if links.len() < MAX_LINKS {
                    positions.insert(href.as_str().to_owned(), links.len());
                    followed.push(follow);
                    links.push(Value::String(href.into()));
                } else {
                    page["linksTruncated"] = true.into();
                    reasons.insert("links".into());
                }
            }
            _ => {}
        }
    }
    let text = nfc(text);
    static FILLER: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i-u:lorem ipsum)").unwrap());
    technical.placeholder = FILLER.is_match(&text);
    technical.nofollow_links = (0..links.len()).filter(|i| !followed[*i]).collect();
    technical.finish(if canonical.is_empty() {
        url.as_str()
    } else {
        &canonical
    });
    page["title"] = title.into();
    page["description"] = description.into();
    page["canonical"] = canonical.into();
    page["noindex"] = excluded.into();
    page["h1"] = Value::Array(headings);
    page["links"] = Value::Array(links);
    page["technical"] = serde_json::json!(technical);
    if technical.served {
        page["serverUrls"] = true.into();
    }
    if page["geo"].is_object() && page["status"] == 200 {
        let at = Place {
            page: url,
            base: base.as_ref().unwrap_or(url),
            server,
        };
        let (data, editorial, running) = geo::collect(&document, &origin, at);
        page["geo"]["document"] = data;
        page["similarity"] = fingerprint(&nfc(editorial)).into();
        page["prose"] = prose(running).into();
    }
    let count = words(&text, usize::MAX);
    page["wordCount"] = count.into();
    if count > 0 {
        page["contentHash"] = format!("{:x}", Sha256::digest(text.as_bytes())).into();
    }
    Ok(technical.found())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page() -> Value {
        json!({"url":"https://exemple.test/", "status":200, "noindex":false, "geo":{"bots":{}}})
    }

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap()
    }

    fn valid(page: &Value) -> bool {
        technical::valid(page, page["links"].as_array().unwrap().len())
    }

    fn parse(html: &str) -> Value {
        let mut page = page();
        let mut reasons = BTreeSet::new();
        extract(&mut page, html, &mut reasons).unwrap();
        assert!(reasons.is_empty());
        page
    }

    #[test]
    fn technical_observations_match_node_without_storing_asset_contents() {
        let fixture = fixture();
        let html: String = fixture["markup"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap())
            .collect();
        let result = parse(&html);
        assert_eq!(result["technical"], fixture["expected"]);
        assert!(valid(&result));
        assert_eq!(result["title"], "Premier");
        assert_eq!(result["canonical"], "https://exemple.test/");
        assert_eq!(result["description"], "Contenu");
        assert_eq!(result["links"], json!([]));
        for private in ["privé", "secret", "assets.test", "support@"] {
            assert!(!result.to_string().contains(private));
        }
        let mut http = page();
        http["url"] = json!("http://exemple.test/");
        extract(&mut http, &html, &mut BTreeSet::new()).unwrap();
        assert_eq!(http["technical"]["insecureResources"], 0);
    }

    #[test]
    fn every_shared_case_gives_the_same_observations_as_node() {
        let fixture = fixture();
        for case in fixture["cases"].as_array().unwrap() {
            let mut result = page();
            extract(
                &mut result,
                case["html"].as_str().unwrap(),
                &mut BTreeSet::new(),
            )
            .unwrap();
            assert!(valid(&result), "{}", case["name"]);
            let missing = result["geo"]["document"]["missing"].clone();
            for (actual, expected) in [(&result["technical"], "technical"), (&result, "page")] {
                for (key, value) in case[expected].as_object().into_iter().flatten() {
                    assert_eq!(&actual[key], value, "{} · {key}", case["name"]);
                }
            }
            if case["missing"].is_array() {
                assert_eq!(missing, case["missing"], "{}", case["name"]);
            }
        }
        let base = fixture["similarity"]["base"].as_str().unwrap();
        let result = parse(&format!(
            "<nav>Accueil Boutique</nav><p>{base}</p><footer>Mentions</footer>"
        ));
        assert_eq!(
            result["similarity"],
            fixture["similarity"]["expected"]["base"]
        );
        assert_eq!(parse("<p>Bref</p>")["similarity"], "");
        for case in fixture["prose"]["cases"].as_array().unwrap() {
            let result = parse(case["html"].as_str().unwrap());
            let lines = case["words"].as_array().unwrap().iter();
            let expected: Vec<_> = lines
                .map(|line| line.as_str().unwrap().split(' ').map(crate::prose::code))
                .map(|words| words.collect::<String>())
                .collect();
            assert_eq!(result["prose"], expected.join("."), "{}", case["name"]);
            assert!(valid(&result), "{}", case["name"]);
        }
    }

    #[test]
    fn every_shared_server_page_gives_the_same_addresses_as_node() {
        let fixture = fixture();
        let served = fixture["served"].as_array().unwrap();
        assert_eq!(served.len(), 7);
        for case in served {
            let local = json!({"origin": "http://localhost:3000", "network": "local"});
            let server = serde_json::from_value(case.get("server").unwrap_or(&local).clone());
            let url = case["url"].as_str().unwrap_or("https://exemple.test/");
            let (url, links) = crate::server::served(url, &server.unwrap()).unwrap();
            let mut result = page();
            result["url"] = url.as_str().into();
            let html = case["html"].as_str().unwrap();
            let mut reasons = BTreeSet::new();
            let cleaner = Cleaner::default();
            extract_at(
                &mut result,
                html,
                &mut reasons,
                &url,
                Some(&links),
                &cleaner,
            )
            .unwrap();
            assert!(valid(&result), "{}", case["name"]);
            let sources = &result["geo"]["document"]["sources"];
            assert_eq!(sources, &case["sources"], "{}", case["name"]);
            for (actual, expected) in [(&result["technical"], "technical"), (&result, "page")] {
                for (key, value) in case[expected].as_object().unwrap() {
                    let found = actual.get(key).unwrap_or(&Value::Null);
                    assert_eq!(found, value, "{} · {key}", case["name"]);
                }
            }
        }
    }

    #[test]
    fn altered_file_checks_are_rejected() {
        let fixture = fixture();
        let resources = &fixture["resources"]["expected"][0];
        let mut result = parse("<p>Bref</p>");
        result["resources"] = resources.clone();
        assert!(valid(&result));
        for (path, value) in [
            ("/used", json!([1, 0])),
            ("/used", json!([500])),
            ("/used", Value::Null),
            ("/unchecked", json!(-1)),
            ("/external", Value::Null),
            (
                "/checked",
                Value::Array(vec![resources["checked"][0].clone(); 501]),
            ),
            ("/checked/0/url", json!("https://autre.test/a.png")),
            ("/checked/0/kind", json!("font")),
            ("/checked/0/status", json!(99)),
            ("/checked/0/error", json!("texte du site")),
            ("/checked/0/redirect", json!("javascript:1")),
            ("/checked/0/bytes", json!(-1)),
            ("/checked/0/cached", json!("oui")),
            ("/checked/0/html", Value::Null),
            ("/checked/0/blocked", json!(["Autre"])),
        ] {
            result["resources"] = resources.clone();
            *result["resources"].pointer_mut(path).unwrap() = value;
            assert!(!valid(&result), "{path}");
        }
        result["resources"] = resources.clone();
        let file = result["resources"]["checked"][0].as_object_mut().unwrap();
        file.remove("bytes");
        assert!(!valid(&result));
    }

    #[test]
    fn nested_anchors_are_only_named_within_the_visit_limit() {
        // Chaque niveau ajoute trois nœuds. Un lien trop profond n’est pas nommé.
        let result = parse(&"<object><a href='/a'><div id=root>".repeat(2_000));
        assert_eq!(
            result["technical"]["emptyAnchors"],
            MAX_ANCHOR_NODES / 3 + 1
        );
        assert_eq!(result["technical"]["emptyApp"], true);
    }

    #[test]
    fn technical_limits_distinguish_malformed_and_omitted_variants() {
        let variant = |path: &str| {
            format!(r#"<link rel="alternate" hreflang="en-US" href="https://exemple.test/{path}">"#)
        };
        let full = variant("us").repeat(32);
        assert_eq!(parse(&full)["technical"]["hreflangTruncated"], false);
        for (markup, n) in [
            (full + &variant("more"), 32),
            (variant(&"a".repeat(4000)).repeat(9), 8),
        ] {
            let result = parse(&markup);
            let signals = &result["technical"];
            assert!(valid(&result));
            assert_eq!(signals["hreflang"].as_array().unwrap().len(), n);
            assert_eq!(signals["hreflangTruncated"], true);
            assert_eq!(signals["hreflangInvalid"], 0);
        }
    }

    #[test]
    fn matches_node_fixture_for_fields_links_and_fingerprint() {
        // Same input and SHA-256 as tests/crawler.test.ts.
        let result = parse(
            r#"
      <title> Café &amp; thé </title><base href="/fr/">
      <meta name="Description" content=" Conseils ">
      <link rel="alternate CANONICAL" href="./accueil">
      <h1>Des <em>feuilles</em> <br>de thé</h1><h1>Conseils</h1>
      <a href="blog#haut">Blog</a><a href="/fr/blog">Blog</a>
      <a href="?q=th%C3%A9">Rechercher</a>
      <script>document.write('<a href="/faux">')</script>
      <template><a href="/invisible"></a></template>"#,
        );
        assert_eq!(result["title"], "Café & thé");
        assert_eq!(result["description"], "Conseils");
        assert_eq!(result["h1"], json!(["Des feuilles de thé", "Conseils"]));
        assert_eq!(result["canonical"], "https://exemple.test/fr/accueil");
        assert_eq!(
            result["links"],
            json!([
                "https://exemple.test/fr/blog",
                "https://exemple.test/fr/?q=th%C3%A9"
            ])
        );
        assert_eq!(result["wordCount"], 8);
        assert_eq!(
            result["contentHash"],
            "46ca8a9b1e2b7546ac46002cfffaa927dfad472a6f860a7b7a1ee30206ff7bf7"
        );
    }

    #[test]
    fn skips_credentials_fragments_and_cross_origin_links() {
        let result = parse(
            r#"
            <base href="javascript:0"><base href="https://elsewhere.test/">
            <link rel="canonical" href="https://elsewhere.test/main#discard">
            <a href="https://nom:mdp@exemple.test/">X</a>
            <a href="//autre.test/">Y</a><a href="https://exemple.test:8443/path">Z</a>
            <a href="http://exemple.test/page"></a><a href="mailto:test@example.test"></a>
            <area href="route#one"><a href="/route#two"></a>
            <noscript><a href="/hidden"></a></noscript>
            <svg><a href="/svg"></a></svg>
        "#,
        );
        assert_eq!(result["canonical"], "https://elsewhere.test/main");
        assert_eq!(result["links"], json!(["https://exemple.test/route"]));
    }

    #[test]
    fn normalizes_unicode_and_does_not_store_raw_text() {
        let a = parse("<title>Premier</title><p>Le café   du matin</p>");
        let b = parse("<title>Autre</title><style>body{}</style><h1>Le cafe\u{301}</h1><template>annonce</template>du\u{feff}matin<script>code()</script>");
        assert_eq!(a["contentHash"], b["contentHash"]);
        assert_eq!(a["wordCount"], 4);
        assert!(!b.to_string().contains("du matin"));
        let empty = parse("<title>Sans corps</title><!-- text -->");
        assert_eq!(empty["wordCount"], 0);
        assert!(empty.get("contentHash").is_none());
        assert_eq!(parse("<p>L'été l’hiver x-y ２ ٣</p>")["wordCount"], 5);
    }

    #[test]
    fn scoped_headers_and_meta_robot_directives() {
        let noindex = |value| header_directive(value, "noindex");
        assert!(!noindex("OtherBot: follow, noindex, none"));
        assert!(!noindex("Other: follow, max-snippet: 1, noindex"));
        assert!(noindex("Other: noindex, * : follow, NoIndex"));
        assert!(noindex("Other: follow, GOOGLEBOT: noindex"));
        assert!(noindex("max-image-preview: large, NONE"));
        assert!(!noindex("noindex-if-unavailable"));
        assert!(header_directive("none", "nofollow"));
        assert!(!header_directive("noindex", "nofollow"));
        let result = parse("<meta name=' robots ' content='NOINDEX, follow'>");
        assert_eq!(result["noindex"], true);
        assert_eq!(result["technical"]["nofollow"], false);
        let mut other = page();
        other["noindex"] = true.into();
        other["status"] = 201.into();
        extract(
            &mut other,
            "<meta name=robots content=index>",
            &mut BTreeSet::new(),
        )
        .unwrap();
        assert_eq!(other["noindex"], true);
        assert!(other["geo"].get("document").is_none());
    }

    #[test]
    fn budgets_preserve_valid_utf8_and_mark_only_excess_items() {
        let mut result = page();
        let mut reasons = BTreeSet::new();
        let long = "x".repeat(2047) + "📄";
        let mut html = format!("<title>{long}</title><meta name=description content='{long}'>");
        html.push_str(&"<h1>h</h1>".repeat(51));
        for n in 0..=1000 {
            html.push_str(&format!("<a href='/{n}'></a>"));
        }
        extract(&mut result, &html, &mut reasons).unwrap();
        assert_eq!(reasons, BTreeSet::from(["headings".into(), "links".into()]));
        assert_eq!(result["title"], "x".repeat(2047) + "�");
        assert_eq!(result["title"], result["description"]);
        assert_eq!(result["h1"].as_array().unwrap().len(), 50);
        assert_eq!(result["links"].as_array().unwrap().len(), 1000);
        assert_eq!(result["linksTruncated"], true);
        assert!(extract(&mut result, &"a".repeat(2_097_153), &mut reasons).is_err());
    }

    #[test]
    fn recovers_unclosed_tags_and_ignores_scripts_in_headings() {
        let html = format!(
            "<h1>{}Avant<script>caché</script><br>Après",
            "<span>".repeat(1000)
        );
        let result = parse(&html);
        assert_eq!(result["h1"], json!(["Avant Après"]));
        assert_eq!(result["wordCount"], 2);
    }

    #[test]
    fn counts_editorial_content_references_and_json_ld_without_retaining_it() {
        let mut html = String::from(
            r#"
          <base href="https://sources.test/">
          <script type="application/ld+json">{"@graph":[{"@type":["Article","https://schema.org/Article"]},{"@type":"WebPage","name":"Secret JSON"}]}</script>
          <script type="APPLICATION/LD+JSON; charset=utf-8">[{"@type":"Person"},{"@type":"Person"}]</script>
          <script type="application/ld+json">{incorrect}</script>
          <body><header><p><a href="/header">En-tête</a></p></header>
          <h2>Explication</h2><p hidden>Invisible</p><p>   </p>
          <p>Phrase privée <a href="/preuve#abc">source</a><a href="/preuve#xyz">source</a>
          <a href="mailto:test@site.test">mail</a>
          <a href="https://u:pass@tiers.test/">mot de passe</a></p>
          <q cite="https://trois.test/"></q>
          <aside><h2>Ne pas compter</h2></aside>
          <footer><p><a href="/pied">Pied</a></p></footer>
          <template><p>Faux</p><script type="application/ld+json">invalid</script></template>
        "#,
        );
        for count in [19, 20, 120, 121] {
            html.push_str(&format!("<p>{}</p>", "exemple ".repeat(count)));
        }
        let result = parse(&html);
        assert_eq!(
            result["geo"]["document"],
            json!({
                "h2":1, "paragraphs":5, "passages":2, "sources":2, "jsonLd":3, "invalidJson":1,
                "limited":false, "types":["Article","WebPage","Person"], "missing":[]
            })
        );
        assert!(!result.to_string().contains("Secret JSON"));
        assert!(!result.to_string().contains("Phrase privée"));
        assert!(!result.to_string().contains("sources.test"));
    }

    #[test]
    fn distinguishes_json_ld_limits_from_invalid_syntax() {
        let script = |s: &str| format!(r#"<script type="application/ld+json">{s}</script>"#);
        let large = script(&"z".repeat(65_537)) + &script("{}").repeat(15) + &script("{bad}");
        let result = parse(&large);
        let doc = &result["geo"]["document"];
        assert_eq!(doc["limited"], true);
        assert_eq!(doc["jsonLd"], 17);
        assert_eq!(doc["invalidJson"], 0);
        let items: Vec<_> = (0..300)
            .map(|i| json!({"@type":format!("Article{i}")}))
            .collect();
        let graph = script(&json!({"@graph": items}).to_string());
        let result = parse(&graph);
        let doc = &result["geo"]["document"];
        assert_eq!(doc["limited"], true);
        assert_eq!(doc["types"].as_array().unwrap().len(), 12);
        let mut html = String::from("<p>");
        for i in 0..300 {
            html.push_str(&format!("<a href='https://b.test/{i}'>source</a>"));
        }
        assert_eq!(parse(&html)["geo"]["document"]["sources"], 256);
    }
}
