//! Adresses qu’une visite doit lire · liste d’URL, dossiers et paramètres ignorés. src/scope.ts traduit
//! ce que la personne écrit. Les deux moteurs ne reçoivent que des chemins du site, sous la même forme.
use crate::robots::Rules;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::{form_urlencoded, Url};

type Entries = Option<Vec<String>>;

/// Réglages d’une visite. list porte les chemins à lire, dont l’audit ne garde que le nombre.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Options {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Entries,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub only: Entries,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exclude: Entries,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ignore: Entries,
}

fn path(entry: &str) -> bool {
    entry.starts_with('/') && !entry.contains(|c: char| c <= ' ' || c == '#')
}

/// Chemin écrit comme dans robots.txt. Il peut commencer par une étoile.
fn pattern(entry: &str) -> bool {
    path(entry)
        || entry
            .strip_prefix('*')
            .is_some_and(|rest| path(&format!("/{rest}")))
}

/// Nom d’un paramètre. Une étoile finale vaut pour tous ceux qui commencent ainsi.
fn parameter(entry: &str) -> bool {
    let start = entry.strip_suffix('*').unwrap_or(entry);
    entry == "*" || !(start.is_empty() || start.contains(|c: char| c <= ' ' || c == '*'))
}

/// Nombre d’entrées, longueur et forme de chacune.
struct Bounds {
    key: &'static str,
    count: usize,
    length: usize,
    shape: fn(&str) -> bool,
}

const fn bounds(key: &'static str, count: usize, length: usize, shape: fn(&str) -> bool) -> Bounds {
    Bounds {
        key,
        count,
        length,
        shape,
    }
}

/// Mêmes limites que bounds dans src/scope.ts.
const LIST: Bounds = bounds("list", 9999, 4096, path);
const FOLDERS: [Bounds; 3] = [
    bounds("only", 100, 2000, pattern),
    bounds("exclude", 100, 2000, pattern),
    bounds("ignore", 100, 100, parameter),
];

impl Bounds {
    fn accept(&self, entries: &[String]) -> bool {
        let short = |entry: &str| entry.encode_utf16().take(self.length + 1).count() <= self.length;
        (1..=self.count).contains(&entries.len())
            && entries
                .iter()
                .all(|entry| short(entry) && (self.shape)(entry))
    }
}

impl Options {
    pub(crate) fn valid(&self) -> bool {
        let fits = |bounds: &Bounds, entries: &Entries| {
            entries
                .as_deref()
                .is_none_or(|entries| bounds.accept(entries))
        };
        let folders = [&self.only, &self.exclude, &self.ignore];
        fits(&LIST, &self.list)
            && FOLDERS
                .iter()
                .zip(folders)
                .all(|(bounds, given)| fits(bounds, given))
    }
}

/// Périmètre conservé dans un audit. list n’y est plus qu’un nombre.
pub(crate) fn valid(scope: &Value) -> bool {
    let count = |list: &Value| {
        list.as_u64()
            .is_some_and(|count| count <= LIST.count as u64)
    };
    let fits = |bounds: &Bounds| {
        scope.get(bounds.key).is_none_or(|entries| {
            Vec::deserialize(entries).is_ok_and(|entries| bounds.accept(&entries))
        })
    };
    scope.is_object() && scope.get(LIST.key).is_none_or(count) && FOLDERS.iter().all(fits)
}

/// Vrai quand la visite ne devait pas lire tout le site. Une absence n’y prouve rien.
pub(crate) fn narrowed(crawl: &Value) -> bool {
    ["list", "only", "exclude"]
        .iter()
        .any(|key| !crawl["scope"][key].is_null())
}

/// Adresses qu’un des motifs désigne, avec les règles de robots.txt.
fn covers(site: &Url, patterns: &[String]) -> Rules {
    let lines = patterns
        .iter()
        .map(|pattern| format!("\nDisallow: {pattern}"));
    Rules::parse(site, &format!("User-agent: *{}", lines.collect::<String>()))
}

/// Dossiers que la visite explore ou laisse de côté.
#[derive(Default)]
pub(crate) struct Folders {
    only: Option<Rules>,
    exclude: Option<Rules>,
}

impl Folders {
    pub(crate) fn new(options: &Options, site: &Url) -> Self {
        let rules = |entries: &Entries| entries.as_deref().map(|patterns| covers(site, patterns));
        Self {
            only: rules(&options.only),
            exclude: rules(&options.exclude),
        }
    }

    /// Une exclusion l’emporte toujours. entry désigne la page de départ, ou celle où elle redirige.
    pub(crate) fn keep(&self, url: &str, entry: bool) -> bool {
        let covered = |rules: &Rules| !rules.allowed(url);
        (entry || self.only.as_ref().is_none_or(covered))
            && !self.exclude.as_ref().is_some_and(covered)
    }
}

/// Retire d’une adresse les paramètres ignorés. Le reste garde son écriture.
#[derive(Default)]
pub(crate) struct Cleaner(Vec<String>);

impl Cleaner {
    pub(crate) fn new(options: &Options) -> Self {
        Self(options.ignore.clone().unwrap_or_default())
    }

    fn ignores(&self, part: &str) -> bool {
        let named = |name: &str| {
            self.0.iter().any(|entry| match entry.strip_suffix('*') {
                Some(start) => name.starts_with(start),
                None => name == entry,
            })
        };
        let mut pairs = form_urlencoded::parse(part.as_bytes());
        pairs.next().is_some_and(|(name, _)| named(&name))
    }

    pub(crate) fn clean(&self, mut url: Url) -> Url {
        if self.0.is_empty() {
            return url;
        }
        let parts: Vec<_> = url.query().unwrap_or_default().split('&').collect();
        let mut kept = parts.clone();
        kept.retain(|part| !self.ignores(part));
        if kept.len() < parts.len() {
            let query = kept.join("&");
            url.set_query(Some(query.as_str()).filter(|query| !query.is_empty()));
        }
        url
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SITE: &str = "https://exemple.test";

    fn options(value: Value) -> Option<Options> {
        Options::deserialize(value).ok().filter(Options::valid)
    }

    #[test]
    fn accepts_only_the_form_that_both_engines_expect() {
        let all =
            json!({"list":["/a"],"only":["/b","*"],"exclude":["*/page/"],"ignore":["*","utm_*"]});
        assert_eq!(json!(options(all.clone()).unwrap()), all);
        for bad in [
            json!("x"),
            json!({"list": []}),
            json!({"list": ["a"]}),
            json!({"list": ["/a b"]}),
            json!({"list": ["*/a"]}),
            json!({"only": ["* /a"]}),
            json!({"list": vec!["/a"; 10_000]}),
            json!({"only": ["/a\nAllow: /"]}),
            json!({"only": ["/a#b"]}),
            json!({"only": [format!("/{}", "a".repeat(2000))]}),
            json!({"exclude": vec!["/a"; 101]}),
            json!({"ignore": ["a*b"]}),
            json!({"ignore": [""]}),
            json!({"autre": ["/a"]}),
            json!({"exclude": [1]}),
        ] {
            assert!(options(bad.clone()).is_none(), "{bad}");
        }
        assert!(valid(&json!({"list": 0, "only": ["/a"]})));
        for bad in [
            json!(null),
            json!({"list": ["/a"]}),
            json!({"list": 10_000}),
            json!({"only": []}),
        ] {
            assert!(!valid(&bad), "{bad}");
        }
        assert!(narrowed(&json!({"scope": {"list": 0}})));
        assert!(narrowed(&json!({"scope": {"exclude": ["/a"]}})));
        assert!(!narrowed(&json!({"scope": {"ignore": ["a"]}})));
        assert!(!narrowed(&json!({})));
    }

    #[test]
    fn an_exclusion_wins_over_a_folder_to_explore() {
        let chosen = json!({"only": ["/blog/", "/*.pdf$"], "exclude": ["/blog/prive", "/*?tri="]});
        let site = Url::parse(SITE).unwrap();
        let folders = Folders::new(&options(chosen).unwrap(), &site);
        for path in ["/blog/", "/blog/a", "/docs/x.pdf"] {
            assert!(folders.keep(&format!("{SITE}{path}"), false), "{path}");
        }
        for path in [
            "/",
            "/blog",
            "/blog/prive/x",
            "/blog/a?tri=prix",
            "/docs/x.pdf?v=2",
        ] {
            assert!(!folders.keep(&format!("{SITE}{path}"), false), "{path}");
        }
        assert!(folders.keep(&format!("{SITE}/"), true));
        assert!(!folders.keep(&format!("{SITE}/blog/prive"), true));
        assert!(Folders::default().keep(&format!("{SITE}/x"), false));
        let paged = Folders::new(&options(json!({"exclude": ["*/page/"]})).unwrap(), &site);
        for (path, kept) in [
            ("/page/2", false),
            ("/blog/page/2", false),
            ("/a/b/page/", false),
            ("/homepage/", true),
            ("/page", true),
            ("/blog/page?n=2", true),
        ] {
            assert_eq!(paged.keep(&format!("{SITE}{path}"), false), kept, "{path}");
        }
    }

    #[test]
    fn removes_ignored_parameters_without_rewriting_the_others() {
        let cleaner = |names: Value| Cleaner::new(&options(json!({"ignore": names})).unwrap());
        let some = cleaner(json!(["utm_*", "sid", "é"]));
        for (raw, expected) in [
            ("/a?utm_source=x", "/a"),
            ("/a?b=1&utm_source=x&c=%7E+d", "/a?b=1&c=%7E+d"),
            ("/a?SID=1&sid=2", "/a?SID=1"),
            ("/a?%75tm_source=x&b", "/a?b"),
            ("/a?%C3%A9=1", "/a"),
            ("/a?utm=1&&", "/a?utm=1&&"),
            ("/a?x=utm_source", "/a?x=utm_source"),
            ("/a?", "/a?"),
            ("/a??sid=1", "/a??sid=1"),
            ("/a??b=1&sid=1", "/a??b=1"),
        ] {
            let url = Url::parse(&format!("{SITE}{raw}")).unwrap();
            assert_eq!(some.clean(url).as_str(), format!("{SITE}{expected}"));
        }
        let url = Url::parse(&format!("{SITE}/?a&b=2")).unwrap();
        assert_eq!(
            cleaner(json!(["*"])).clean(url).as_str(),
            format!("{SITE}/")
        );
    }
}
