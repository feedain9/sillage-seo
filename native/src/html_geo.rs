//! Signaux éditoriaux et JSON-LD collectés hors ligne sur le DOM déjà analysé.
use super::{is_html, resolve, space, words, Place, TABLES};
use crate::prose::{inline, silent};
use ego_tree::NodeRef;
use scraper::{Html, Node};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Origin;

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
    /// Absent quand un graphe trop grand empêche de conclure.
    #[serde(skip_serializing_if = "Option::is_none")]
    missing: Option<Vec<String>>,
}

const MAX_MISSING: usize = 24;
const MAX_NODES: usize = 1_000;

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

fn filled(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::String(s) => !s.trim_matches(space).is_empty(),
        Value::Array(values) => values.iter().any(filled),
        _ => true,
    }
}

// Propriétés que Google exige pour un résultat enrichi. Un nœud réduit à son type et à son
// adresse n’est qu’une référence. Un nœud cité en passant, comme le produit évalué par un avis
// ou l’organisateur d’un événement, n’a pas à être complet. Seules les parties sont suivies.
// Renvoie false quand le bloc contient trop de nœuds pour conclure.
fn required(root: &Value, missing: &mut Vec<String>) -> bool {
    // Les types d’un nœud sont rangés à sa position + 1. La racine n’a aucun parent.
    let mut types: Vec<Vec<&str>> = vec![Vec::new()];
    let mut queue: Vec<_> = list(root)
        .iter()
        .take(MAX_NODES + 1)
        .map(|node| (node, 0))
        .collect();
    let mut position = 0;
    while let Some(&(node, parent)) = queue.get(position) {
        if position == MAX_NODES {
            return false;
        }
        position += 1;
        let names: Vec<_> = node
            .get("@type")
            .map_or(&[][..], list)
            .iter()
            .filter_map(type_name)
            .collect();
        let described = node
            .as_object()
            .is_some_and(|map| map.keys().any(|key| !key.starts_with('@') && key != "url"));
        for name in names.iter().filter(|_| described) {
            let Some(rule) = TABLES.schema.get(*name) else {
                continue;
            };
            let within =
                |allowed: &Vec<String>| allowed.iter().any(|s| types[parent].contains(&s.as_str()));
            if !rule.parents.as_ref().is_none_or(within) {
                continue;
            }
            for need in &rule.need {
                let property = format!("{name}.{need}");
                if !need.split('|').any(|key| node.get(key).is_some_and(filled))
                    && missing.len() < MAX_MISSING
                    && !missing.contains(&property)
                {
                    missing.push(property);
                }
            }
        }
        types.push(names);
        let mut children = |value| {
            for child in list(value) {
                if (child.is_object() || child.is_array()) && queue.len() <= MAX_NODES {
                    queue.push((child, position));
                }
            }
        };
        match node {
            Value::Array(values) => values.iter().for_each(children),
            Value::Object(map) => map
                .iter()
                .filter(|(key, _)| TABLES.schema_parts.contains(*key))
                .for_each(|(_, value)| children(value)),
            _ => {}
        }
    }
    true
}

impl Document {
    /// Renvoie false quand le contrôle des propriétés exigées ne peut pas conclure.
    fn json_ld(&mut self, script: NodeRef<'_, Node>, missing: &mut Vec<String>) -> bool {
        self.json_ld += 1;
        if self.json_ld > 16 {
            self.limited = true;
            return true;
        }
        let mut raw = String::new();
        for child in script.children() {
            if let Node::Text(s) = child.value() {
                if raw.len() + s.len() > 65_536 {
                    self.limited = true;
                    return true;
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
                return true;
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
        required(&json, missing)
    }
}

#[derive(Clone, Copy)]
struct Context {
    body: bool,
    editorial: bool,
    /// Bloc dont le texte fait partie. Nul dans une balise dont le texte ne se lit pas.
    block: usize,
    citation: bool,
    paragraph: Option<usize>,
}

// GEO uses the final base URL, including when a page puts <base> after a citation.
// Le deuxième résultat est le texte hors navigation, en-têtes, encadrés et pied de page. Le troisième est le
// même, sans ses titres, ses boutons ni ses liens. Une barre y sépare deux blocs.
pub(super) fn collect(html: &Html, origin: &Origin, at: Place) -> (Value, String, String) {
    let mut doc = Document::default();
    let mut missing = Vec::new();
    let mut complete = true;
    let mut editorial = String::new();
    let mut running = String::new();
    let (mut blocks, mut last) = (1, 0);
    let mut paragraphs: Vec<String> = Vec::new();
    let mut sources = HashSet::new();
    let initial = Context {
        body: false,
        editorial: true,
        block: blocks,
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
                if ctx.body && ctx.editorial {
                    editorial.push_str(s);
                    editorial.push(' ');
                    if ctx.block > 0 {
                        if ctx.block != last {
                            running.push('|');
                        }
                        running.push_str(s);
                        last = ctx.block;
                    }
                }
                continue;
            }
            Node::Element(el) if is_html(el) => el,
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
                complete &= doc.json_ld(node, &mut missing);
            }
            continue;
        }
        if matches!(tag, "template" | "style" | "noscript") {
            continue;
        }
        if !inline(tag) {
            if ctx.block > 0 && !silent(tag) {
                blocks += 1;
                ctx.block = blocks;
            } else {
                ctx.block = 0;
            }
            last = 0;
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
                if let Some(url) = reference.and_then(|s| resolve(at, s)) {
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
    doc.missing = (complete || !missing.is_empty()).then_some(missing);
    (json!(doc), editorial, running)
}
