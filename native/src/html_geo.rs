//! Signaux éditoriaux et JSON-LD collectés hors ligne sur le DOM déjà analysé.
use super::{resolve, space, words, HTML_NS};
use ego_tree::NodeRef;
use scraper::{Html, Node};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::{Origin, Url};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    h2: usize,
    paragraphs: usize,
    passages: usize,
    sources: usize,
    json_ld: usize,
    invalid_json: usize,
    limited: bool,
    types: Vec<String>,
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Array(values) => values,
        _ => std::slice::from_ref(value),
    }
}

fn type_name(value: &Value) -> Option<&str> {
    let mut name = value.as_str()?;
    for prefix in ["https://schema.org/", "http://schema.org/"] {
        if name
            .get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        {
            name = &name[prefix.len()..];
            break;
        }
    }
    (name.len() <= 64
        && name.as_bytes().first()?.is_ascii_alphabetic()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')))
    .then_some(name)
}

impl Document {
    fn json_ld(&mut self, script: NodeRef<'_, Node>) {
        self.json_ld += 1;
        if self.json_ld > 16 {
            self.limited = true;
            return;
        }
        let mut raw = String::new();
        for child in script.children() {
            if let Node::Text(s) = child.value() {
                if raw.len() + s.len() > 65_536 {
                    self.limited = true;
                    return;
                }
                raw.push_str(s);
            }
        }
        let json = match serde_json::from_str::<Value>(&raw) {
            Ok(json) => json,
            Err(error) => {
                // A parser budget is not evidence that the site contains malformed JSON.
                let message = error.to_string();
                if message.starts_with("recursion limit exceeded")
                    || message.starts_with("number out of range")
                {
                    self.limited = true;
                } else {
                    self.invalid_json += 1;
                }
                return;
            }
        };
        // Breadth-first traversal preserves source order for @type. Keep one
        // extra entry to distinguish an exact fit from a truncated graph.
        let mut queue: Vec<_> = list(&json).iter().take(257).collect();
        let mut position = 0;
        while position < queue.len() {
            if position == 256 {
                self.limited = true;
                break;
            }
            let node = queue[position];
            position += 1;
            if let Some(graph) = node.get("@graph") {
                queue.extend(list(graph).iter().take(257 - queue.len()));
            }
            if let Some(types) = node.get("@type") {
                for name in list(types).iter().filter_map(type_name) {
                    if self.types.iter().any(|s| s == name) {
                        continue;
                    }
                    if self.types.len() < 12 {
                        self.types.push(name.to_owned());
                    } else {
                        self.limited = true;
                    }
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Context {
    body: bool,
    editorial: bool,
    citation: bool,
    paragraph: Option<usize>,
}

// GEO uses the final base URL, including when a page puts <base> after a citation.
pub(super) fn collect(html: &Html, origin: &Origin, base: &Url) -> Value {
    let mut doc = Document::default();
    let mut paragraphs: Vec<String> = Vec::new();
    let mut sources = HashSet::new();
    let initial = Context {
        body: false,
        editorial: true,
        citation: false,
        paragraph: None,
    };
    let mut stack: Vec<_> = html
        .tree
        .root()
        .children()
        .rev()
        .map(|n| (n, initial))
        .collect();
    while let Some((node, mut ctx)) = stack.pop() {
        let el = match node.value() {
            Node::Text(s) => {
                if let Some(i) = ctx.paragraph {
                    paragraphs[i].push_str(s);
                }
                continue;
            }
            Node::Element(el) if el.name.ns.as_ref() == HTML_NS => el,
            _ => continue,
        };
        let tag = el.name();
        if tag == "script" {
            if el
                .attr("type")
                .and_then(|s| s.split(';').next())
                .is_some_and(|mime| {
                    mime.trim_matches(space)
                        .eq_ignore_ascii_case("application/ld+json")
                })
            {
                doc.json_ld(node);
            }
            continue;
        }
        if matches!(tag, "template" | "style" | "noscript") {
            continue;
        }
        ctx.body |= tag == "body";
        ctx.editorial &=
            !matches!(tag, "nav" | "header" | "aside" | "footer") && el.attr("hidden").is_none();
        if ctx.body && ctx.editorial {
            match tag {
                "h2" => doc.h2 += 1,
                "p" => {
                    ctx.paragraph = Some(paragraphs.len());
                    paragraphs.push(String::new());
                }
                "br" => {
                    if let Some(i) = ctx.paragraph {
                        paragraphs[i].push(' ');
                    }
                }
                _ => {}
            }
            ctx.citation |= matches!(tag, "cite" | "blockquote" | "q");
            if sources.len() < 256 {
                let reference = match tag {
                    "a" if ctx.citation || ctx.paragraph.is_some() => el.attr("href"),
                    "blockquote" | "q" => el.attr("cite"),
                    _ => None,
                };
                if let Some(url) = reference.and_then(|s| resolve(base, s)) {
                    if url.origin() != *origin {
                        sources.insert(url);
                    }
                }
            }
        } else {
            ctx.paragraph = None;
        }
        stack.extend(node.children().rev().map(|n| (n, ctx)));
    }
    for text in paragraphs {
        let n = words(&text, 121);
        doc.paragraphs += usize::from(n > 0);
        doc.passages += usize::from((20..=120).contains(&n));
    }
    doc.sources = sources.len();
    json!(doc)
}
