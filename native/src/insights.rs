//! Analyses du crawl. Le rapport suit le format et l’ordre de src/insights.ts.
use crate::scope::narrowed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use url::{Origin, Url};

const INVALID: &str = "Les données de l’audit sont incomplètes ou invalides.";

// Les chaînes sont empruntées à la capture. Ni les titres ni le contenu GEO
// n’ont besoin d’être copiés ou désérialisés pour ces calculs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<'a> {
    url: &'a str,
    status: Option<u16>,
    #[serde(default)]
    error: &'a str,
    #[serde(default)]
    content_type: &'a str,
    #[serde(default)]
    noindex: bool,
    #[serde(default)]
    redirect: &'a str,
    #[serde(borrow)]
    links: Vec<&'a str>,
    content_hash: Option<&'a str>,
    word_count: Option<u64>,
}

impl Page<'_> {
    fn status(&self) -> Option<u16> {
        self.status.filter(|_| self.error.is_empty())
    }

    fn document(&self) -> bool {
        let mime = self.content_type.split(';').next().unwrap_or_default();
        self.status() == Some(200)
            && (mime.eq_ignore_ascii_case("text/html")
                || mime.eq_ignore_ascii_case("application/xhtml+xml"))
    }
}

struct Graph<'a> {
    pages: Vec<Page<'a>>,
    by_url: HashMap<&'a str, usize>,
    links: usize,
    // La couverture exige seulement un lien depuis une autre page. Les listes
    // détaillées de sources et de cibles restent dans la vue du maillage.
    linked: Vec<bool>,
}

impl<'a> Graph<'a> {
    fn build(input: &'a [Value], root: &str) -> Result<Self, String> {
        let mut pages = Vec::with_capacity(input.len());
        let mut by_url = HashMap::with_capacity(input.len());
        for item in input {
            let page = Page::deserialize(item).map_err(|_| INVALID)?;
            // Map JS conserve la première position mais utilise la dernière valeur.
            let index = *by_url.entry(page.url).or_insert(pages.len());
            if index == pages.len() {
                pages.push(page);
            } else {
                pages[index] = page;
            }
        }

        let mut links = 0;
        let mut linked = vec![false; pages.len()];
        let mut targets = HashSet::new();
        for page in &pages {
            targets.clear();
            for &href in &page.links {
                if !href.starts_with(root) {
                    continue;
                }
                let target = href.split_once('#').map_or(href, |(url, _)| url);
                if targets.insert(target) && target != page.url {
                    if let Some(&index) = by_url.get(target) {
                        linked[index] = true;
                    }
                }
            }
            links += targets.len();
        }
        Ok(Self {
            pages,
            by_url,
            links,
            linked,
        })
    }
}

struct Edge {
    url: Url,
    page: Option<usize>,
}

#[derive(Clone, Copy)]
enum Tail {
    Unseen,
    Visiting(usize),
    Cycle,
    // L’index du dernier saut suffit à retrouver la destination, même hors site.
    End { hops: usize, last: usize },
}

fn redirects(graph: &Graph<'_>, origin: &Origin) -> (Value, Value) {
    let pages = &graph.pages;
    let mut intermediate = vec![false; pages.len()];
    let edges: Vec<_> = pages
        .iter()
        .map(|from| {
            if from.redirect.is_empty() || !matches!(from.status(), Some(300..=399)) {
                return None;
            }
            let mut url = Url::parse(from.url).ok()?.join(from.redirect).ok()?;
            if !matches!(url.scheme(), "http" | "https") {
                return None;
            }
            url.set_fragment(None);
            let page = graph.by_url.get(url.as_str()).copied();
            if let Some(i) = page {
                intermediate[i] = true;
            }
            Some(Edge { url, page })
        })
        .collect();

    // Chaque suffixe est traité une seule fois. La pile explicite permet de
    // suivre une chaîne de 10 000 URL sans récursion.
    let mut loops = Vec::new();
    let mut tails = vec![Tail::Unseen; pages.len()];
    let mut path: Vec<usize> = Vec::new();
    for start in 0..pages.len() {
        if edges[start].is_none() || !matches!(tails[start], Tail::Unseen) {
            continue;
        }
        let mut current = start;
        let mut tail = loop {
            match tails[current] {
                Tail::Visiting(pos) => {
                    let mut cycle: Vec<_> = path[pos..].iter().map(|&i| pages[i].url).collect();
                    cycle.push(pages[current].url);
                    loops.push(cycle);
                    break Tail::Cycle;
                }
                Tail::Unseen => {
                    tails[current] = Tail::Visiting(path.len());
                    path.push(current);
                    let dest = edges[current].as_ref().and_then(|edge| edge.page);
                    match dest {
                        Some(i) if edges[i].is_some() => current = i,
                        _ => {
                            break Tail::End {
                                hops: 0,
                                last: current,
                            }
                        }
                    }
                }
                known => break known,
            }
        };
        while let Some(i) = path.pop() {
            if let Tail::End { hops, last } = tail {
                tail = Tail::End {
                    hops: hops + 1,
                    last,
                };
            }
            tails[i] = tail;
        }
    }

    let mut chains = Vec::new();
    for (start, tail) in tails.into_iter().enumerate() {
        let Tail::End { hops, last } = tail else {
            continue;
        };
        if intermediate[start] || hops < 2 {
            continue;
        }
        let Some(target) = &edges[last] else { continue };
        let status = target.page.and_then(|i| pages[i].status());
        let end = if target.url.origin() != *origin {
            "external"
        } else {
            match status {
                Some(200..=299) => "ok",
                Some(400..) => "error",
                _ => "unknown",
            }
        };
        let mut urls: Vec<_> = std::iter::successors(Some(start), |&i| edges[i].as_ref()?.page)
            .take(hops.min(32))
            .map(|i| pages[i].url)
            .collect();
        urls.push(target.url.as_str());
        chains.push(json!({"urls": urls, "hops": hops, "status": status, "end": end, "truncated": hops > 32}));
    }
    (Value::Array(chains), json!(loops))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Group<'a> {
    urls: Vec<&'a str>,
    word_count: Option<u64>,
}

fn fingerprints<'a>(pages: &[Page<'a>]) -> (usize, Vec<Group<'a>>) {
    let mut hashed = 0;
    let mut indexes = HashMap::new();
    let mut groups = Vec::new();
    for page in pages {
        let Some(hash) = page.content_hash else {
            continue;
        };
        // Mêmes caractères que String.trim() en JavaScript.
        let hash =
            hash.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
        if hash.is_empty() || page.word_count == Some(0) || !page.document() {
            continue;
        }
        hashed += 1;
        let index = *indexes.entry(hash).or_insert_with(|| {
            groups.push(Group {
                urls: Vec::new(),
                word_count: page.word_count,
            });
            groups.len() - 1
        });
        groups[index].urls.push(page.url);
    }
    groups.retain(|group| group.urls.len() > 1);
    // À nombre d’URL égal, garder l’ordre du premier document de chaque groupe.
    groups.sort_by_key(|group| std::cmp::Reverse(group.urls.len()));
    (hashed, groups)
}

/// Toutes les pages d’un serveur portent noindex. La directive vise ce serveur, pas une page.
/// Une page lue seule ne permet pas de le dire. Même règle que sealed dans src/technical-server.ts.
fn sealed(graph: &Graph<'_>, server: &Value) -> bool {
    let html = |page: &&Page| {
        page.status() == Some(200) && page.content_type.to_ascii_lowercase().contains("html")
    };
    let mut pages = graph.pages.iter().filter(html);
    !server.is_null() && pages.clone().count() > 1 && pages.all(|page| page.noindex)
}

fn coverage(graph: &Graph<'_>, data: &Value) -> Result<Value, String> {
    let sitemap = &data["sitemap"];
    if sitemap.is_null() {
        return Ok(Value::Null);
    }
    let excluded = sealed(graph, &data["server"]);
    let mut listed = HashSet::new();
    let mut unverified = Vec::new();
    let mut issues = Vec::new();
    // Un dossier laissé de côté contient peut-être le lien. null dit que la question reste ouverte.
    let mut orphans = (!narrowed(data)).then(Vec::new);
    for item in sitemap["urls"].as_array().ok_or(INVALID)? {
        let url = item.as_str().ok_or(INVALID)?;
        if !listed.insert(url) {
            continue;
        }
        let Some(&i) = graph.by_url.get(url) else {
            unverified.push(url);
            continue;
        };
        let page = &graph.pages[i];
        let Some(status) = page.status() else {
            unverified.push(url);
            continue;
        };
        if status >= 300 || (page.noindex && !excluded) {
            issues.push(url);
        }
        if let Some(orphans) = &mut orphans {
            if data["seed"] != url && page.document() && !graph.linked[i] {
                orphans.push(url);
            }
        }
    }
    let outside: Vec<_> = graph
        .pages
        .iter()
        .filter(|page| page.document() && !listed.contains(page.url))
        .map(|page| page.url)
        .collect();
    Ok(json!({
        "total": listed.len(),
        "covered": listed.len() - unverified.len(),
        "orphans": orphans,
        "unverified": unverified,
        "outside": outside,
        "issues": issues,
        "errors": sitemap["errors"],
        "skipped": sitemap["skipped"],
        "files": sitemap["files"],
    }))
}

pub fn insights(data: &Value) -> Result<Value, String> {
    let seed = data["seed"].as_str().ok_or(INVALID)?;
    let origin = Url::parse(seed).map_err(|_| INVALID)?.origin();
    let root = origin.ascii_serialization() + "/";
    let graph = Graph::build(data["pages"].as_array().ok_or(INVALID)?, &root)?;
    let (chains, loops) = redirects(&graph, &origin);
    let (hashed, duplicates) = fingerprints(&graph.pages);
    let mut report = json!({"links": graph.links});
    report["chains"] = chains;
    report["loops"] = loops;
    report["hashed"] = json!(hashed);
    report["duplicates"] = json!(duplicates);
    report["sitemap"] = coverage(&graph, data)?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEED: &str = "https://exemple.test/";

    fn url(path: &str) -> String {
        format!("{SEED}{path}")
    }

    fn page(path: &str, extra: Value) -> Value {
        let mut item = json!({
            "url":url(path), "status":200, "links":[],
            "contentType":"text/html", "error":"", "redirect":"", "noindex":false
        });
        if let Value::Object(fields) = extra {
            item.as_object_mut().unwrap().extend(fields);
        }
        item
    }

    fn redirect(path: &str, to: &str) -> Value {
        page(path, json!({"status":301,"redirect":to}))
    }

    fn analyze(pages: Vec<Value>) -> Value {
        insights(&json!({"seed": SEED, "pages": pages})).unwrap()
    }

    #[test]
    fn cycles_exclude_branches_and_fragments() {
        let report = analyze(vec![
            redirect("x", "a"),
            redirect("a", "b"),
            redirect("b", "c"),
            redirect("c", "a#top"),
            redirect("y", "b"),
            redirect("self", "self"),
            redirect("ignored", "mailto:test@example.test"),
            page(
                "broken",
                json!({"status":302, "redirect":"broken", "error":"fetch"}),
            ),
        ]);
        assert_eq!(
            report["loops"],
            json!([
                [url("a"), url("b"), url("c"), url("a")],
                [url("self"), url("self")]
            ])
        );
        assert_eq!(report["chains"], json!([]));
        assert_eq!(report["links"], 0);
    }

    #[test]
    fn converging_chains_in_source_order() {
        let report = analyze(vec![
            redirect("b", "c"),
            redirect("a", "b"),
            redirect("z", "b"),
            redirect("c", "d"),
            page("d", json!({})),
            redirect("e", "d"),
            redirect("f", "g"),
            redirect("g", "h"),
            page("h", json!({"status":404})),
            redirect("i", "j"),
            redirect("j", "//ailleurs.test/k#fin"),
            redirect("m", "n"),
            redirect("n", "non-lue"),
        ]);
        assert_eq!(
            report["chains"],
            json!([
                {"urls":[url("a"),url("b"),url("c"),url("d")],"hops":3,"status":200,"end":"ok","truncated":false},
                {"urls":[url("z"),url("b"),url("c"),url("d")],"hops":3,"status":200,"end":"ok","truncated":false},
                {"urls":[url("f"),url("g"),url("h")],"hops":2,"status":404,"end":"error","truncated":false},
                {"urls":[url("i"),url("j"),"https://ailleurs.test/k"],"hops":2,"status":null,"end":"external","truncated":false},
                {"urls":[url("m"),url("n"),url("non-lue")],"hops":2,"status":null,"end":"unknown","truncated":false}
            ])
        );
    }

    #[test]
    fn ten_thousand_urls_keep_their_final_destination() {
        let mut pages: Vec<_> = (0..9999)
            .map(|i| redirect(&i.to_string(), &(i + 1).to_string()))
            .collect();
        pages.push(page("9999", json!({})));
        let report = analyze(pages);
        let chains = report["chains"].as_array().unwrap();
        assert_eq!(chains.len(), 1);
        assert_eq!(chains[0]["hops"], 9999);
        assert_eq!(chains[0]["urls"].as_array().unwrap().len(), 33);
        assert_eq!(chains[0]["urls"][31], url("31"));
        assert_eq!(chains[0]["urls"][32], url("9999"));
        assert_eq!(chains[0]["truncated"], true);
    }

    #[test]
    fn hashes_require_html_and_preserve_order_on_ties() {
        let report = analyze(vec![
            page("a", json!({"contentHash":"  texte ", "wordCount":32})),
            page("b", json!({"contentHash":"autre"})),
            page("c", json!({"contentHash":"autre","wordCount":51})),
            page(
                "d",
                json!({"contentHash":"texte","contentType":"APPLICATION/xhtml+xml;charset=UTF-8"}),
            ),
            page("e", json!({"contentHash":"texte", "status":404})),
            page("f", json!({"contentHash":"texte", "wordCount":0})),
            page("g", json!({"contentHash":"texte", "error":"fetch"})),
            page(
                "h",
                json!({"contentHash":"texte", "contentType":"application/pdf"}),
            ),
            page("i", json!({"contentHash":"unique"})),
        ]);
        assert_eq!(
            report["duplicates"],
            json!([
                {"urls":[url("a"), url("d")], "wordCount":32},
                {"urls":[url("b"), url("c")], "wordCount":null}
            ])
        );
        assert_eq!(report["hashed"], 5);
        assert!(report["sitemap"].is_null());
    }

    #[test]
    fn sitemap_distinguishes_self_links_and_unverified_pages() {
        let mut data = json!({
            "seed":SEED,
            "pages":[
                page("", json!({"links":[url("seule")]})),
                page("", json!({"links":[url("lien#titre"),url("lien"),url("index"),"https://exemple.test.autre/b","http://exemple.test/b"]})),
                page("lien", json!({"links":[url("absente")]})),
                page("seule", json!({"links":[url("seule")]})),
                page("erreur", json!({"status":500})),
                page("bloquee", json!({"status":null,"error":"robots"})),
                page("index", json!({"noindex":true})),
                redirect("ancienne","seule"),
                page("hors", json!({})),
                page("fichier", json!({"contentType":"application/pdf"})),
            ],
            "sitemap": {
                "urls":(["","lien","seule","seule","erreur","bloquee","absente","index","ancienne"].map(url)),
                "files":2,"skipped":1,"errors":["Fichier illisible"]
            }
        });
        let result = insights(&data).unwrap();
        assert_eq!(result["links"], 4);
        assert_eq!(
            result["sitemap"],
            json!({
                "total":8,"covered":6, "orphans":[url("seule")],
                "unverified":[url("bloquee"),url("absente")], "outside":[url("hors")],
                "issues":[url("erreur"),url("index"),url("ancienne")],
                "errors":["Fichier illisible"],"skipped":1,"files":2
            })
        );
        // Un paramètre ignoré ne réduit pas la visite. Un dossier exclu peut cacher le lien cherché.
        data["scope"] = json!({"ignore": ["utm_*"]});
        assert_eq!(insights(&data).unwrap(), result);
        data["scope"] = json!({"exclude": ["/blog/"]});
        let reduced = insights(&data).unwrap();
        assert!(reduced["sitemap"]["orphans"].is_null());
        assert_eq!(reduced["sitemap"]["issues"], result["sitemap"]["issues"]);
    }

    #[test]
    fn a_noindex_set_on_a_whole_server_is_not_a_sitemap_issue() {
        let mut data = json!({
            "seed": SEED,
            "pages": [
                page("", json!({"noindex": true, "links": [url("a")]})),
                page("a", json!({"noindex": true})),
                page("b.pdf", json!({"contentType": "application/pdf"})),
            ],
            "sitemap": {"urls": [SEED, url("a")], "files": 1, "skipped": 0, "errors": []}
        });
        let issues = |data: &Value| insights(data).unwrap()["sitemap"]["issues"].clone();
        assert_eq!(issues(&data), json!([SEED, url("a")]));
        data["server"] = json!({"origin": "http://localhost:3000", "network": "local"});
        assert_eq!(issues(&data), json!([]));
        data["pages"][0]["noindex"] = json!(false);
        assert_eq!(issues(&data), json!([url("a")]));
        // Une seule page ne dit pas si la directive vise tout le serveur.
        data["pages"] = json!([page("", json!({"noindex": true}))]);
        assert_eq!(issues(&data), json!([SEED]));
    }

    #[test]
    fn malformed_snapshots_fail_without_exposing_contents() {
        for data in [
            json!({"seed":"invalid", "pages":[]}),
            json!({"seed":SEED, "pages":[{"url":SEED, "links":[null]}]}),
            json!({"seed":SEED, "pages":[], "sitemap":{"urls":[1]}}),
        ] {
            assert_eq!(insights(&data).unwrap_err(), INVALID);
        }
    }
}
