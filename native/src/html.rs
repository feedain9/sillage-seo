//! Extraction SEO à partir du HTML reçu. Seule l'empreinte du texte normalisé
//! est conservée dans la capture, avec les compteurs et métadonnées publics.
use ego_tree::{iter::Edge, NodeRef};
use regex::Regex;
use scraper::{Html, Node};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashSet};
use std::sync::LazyLock;
use unicode_normalization::{is_nfc_quick, IsNormalized, UnicodeNormalization};
use url::Url;

#[path = "html_geo.rs"]
mod geo;

const HTML_NS: &str = "http://www.w3.org/1999/xhtml";
const MAX_FIELD: usize = 2_048;
const MAX_URL: usize = 4_096;
const MAX_LINKS: usize = 1_000;

// Whitespace and UTF-16 lengths here match ECMAScript so a page keeps the
// same fingerprint and metadata when compared with an earlier Node audit.
fn space(c: char) -> bool {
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

fn words(text: &str, limit: usize) -> usize {
    static WORD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*").unwrap());
    WORD.find_iter(text).take(limit).count()
}

fn noindex(value: &str) -> bool {
    value
        .split(|c| space(c) || c == ',')
        .any(|word| word.eq_ignore_ascii_case("noindex") || word.eq_ignore_ascii_case("none"))
}

/// A named bot owns all following directives until the next bot or wildcard.
pub fn header_noindex(value: &str) -> bool {
    let mut generic = true;
    value.split(',').any(|mut directive| {
        if let Some((name, rule)) = directive.split_once(':') {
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
                generic = name == "*";
                directive = rule;
            }
        }
        generic && noindex(directive)
    })
}

fn resolve(base: &Url, raw: &str) -> Option<Url> {
    if raw.is_empty() || !within_url_limit(raw) {
        return None;
    }
    let mut url = base.join(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

fn target(base: &Url, raw: Option<&str>) -> Option<Url> {
    let raw = raw.filter(|s| !s.trim_matches(space).is_empty())?;
    resolve(base, raw).filter(|url| within_url_limit(url.as_str()))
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
            if node
                .value()
                .as_element()
                .is_some_and(|el| matches!(el.name(), "script" | "style" | "template" | "noscript"))
            {
                ignored = Some(node.id());
                return None;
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

/// Parse one successful HTML response. The caller supplies the original URL,
/// the HTTP noindex signal, status and bot permissions.
pub fn extract(page: &mut Value, html: &str, reasons: &mut BTreeSet<String>) -> Result<(), String> {
    let url = page["url"]
        .as_str()
        .and_then(|s| Url::parse(s).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or("URL de page invalide.")?;
    extract_at(page, html, reasons, &url)
}

pub(crate) fn extract_at(
    page: &mut Value,
    html: &str,
    reasons: &mut BTreeSet<String>,
    url: &Url,
) -> Result<(), String> {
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
    let mut seen = HashSet::new();
    let mut links = Vec::new();
    let mut links_truncated = false;
    let mut body = false;
    let mut text = String::new();
    let document = Html::parse_document(html);
    for node in descendants(document.tree.root()) {
        let el = match node.value() {
            Node::Text(s) if body => {
                append_words(&mut text, s);
                continue;
            }
            Node::Element(el) if el.name.ns.as_ref() == HTML_NS => el,
            _ => continue,
        };
        match el.name() {
            "body" => body = true,
            "base" if base.is_none() => {
                if let Some(href) = el.attr("href") {
                    base = Some(target(url, Some(href)).unwrap_or_else(|| url.clone()));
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
                } else if name.eq_ignore_ascii_case("robots") {
                    excluded |= noindex(content);
                }
            }
            "link" if canonical.is_empty() => {
                if el.attr("rel").is_some_and(|rel| {
                    rel.split(space)
                        .any(|word| word.eq_ignore_ascii_case("canonical"))
                }) {
                    if let Some(href) = target(base.as_ref().unwrap_or(url), el.attr("href")) {
                        canonical = href.into();
                    }
                }
            }
            "a" | "area" if !links_truncated => {
                let Some(href) = target(base.as_ref().unwrap_or(url), el.attr("href")) else {
                    continue;
                };
                if href.origin() != origin || seen.contains(href.as_str()) {
                    continue;
                }
                if links.len() < MAX_LINKS {
                    seen.insert(href.as_str().to_owned());
                    links.push(Value::String(href.into()));
                } else {
                    links_truncated = true;
                    page["linksTruncated"] = true.into();
                    reasons.insert("links".into());
                }
            }
            _ => {}
        }
    }
    page["title"] = title.into();
    page["description"] = description.into();
    page["canonical"] = canonical.into();
    page["noindex"] = excluded.into();
    page["h1"] = Value::Array(headings);
    page["links"] = Value::Array(links);
    if page["geo"].is_object() && page["status"] == 200 {
        page["geo"]["document"] = geo::collect(&document, &origin, base.as_ref().unwrap_or(url));
    }
    if !text.is_ascii() && is_nfc_quick(text.chars()) != IsNormalized::Yes {
        text = text.nfc().collect();
    }
    let count = words(&text, usize::MAX);
    page["wordCount"] = count.into();
    if count > 0 {
        page["contentHash"] = format!("{:x}", Sha256::digest(text.as_bytes())).into();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page() -> Value {
        json!({"url":"https://exemple.test/", "status":200, "noindex":false, "geo":{"bots":{}}})
    }

    fn parse(html: &str) -> Value {
        let mut page = page();
        let mut reasons = BTreeSet::new();
        extract(&mut page, html, &mut reasons).unwrap();
        assert!(reasons.is_empty());
        page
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
        assert!(!header_noindex("OtherBot: follow, noindex, none"));
        assert!(!header_noindex("Other: follow, max-snippet: 1, noindex"));
        assert!(header_noindex("Googlebot: noindex, * : follow, NoIndex"));
        assert!(header_noindex("max-image-preview: large, NONE"));
        assert!(!header_noindex("noindex-if-unavailable"));
        let result = parse("<meta name=' robots ' content='NOINDEX, follow'>");
        assert_eq!(result["noindex"], true);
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
                "limited":false, "types":["Article","WebPage","Person"]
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
