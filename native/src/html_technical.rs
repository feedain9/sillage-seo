//! Signaux collectés pendant la lecture du DOM, sans téléchargement des ressources ou des variantes.
//! Les mêmes règles de lecture existent dans src/technical-collect.ts.
use super::{space, target, within_url_limit, Place, TABLES};
use crate::server::{home, unowned, written};
use regex::Regex;
use scraper::node::Element;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::LazyLock;
use url::{Host, Origin, Url};

/// Fichiers demandés au plus pendant un crawl, une requête chacun. Même limite pour les liens externes.
pub(crate) const MAX_RESOURCES: usize = 500;
const MAX_VARIANTS: usize = 32;
const MAX_VARIANT_BYTES: usize = 32 * 1024;
const MAX_COUNT: u64 = 2_097_152;

#[derive(Serialize)]
struct Variant {
    lang: String,
    url: String,
}

/// Ce que la page appelle et désigne, dans l’ordre du document.
pub(crate) struct Found {
    /// Fichiers du même site.
    pub files: Vec<(Url, &'static str)>,
    /// Nombre de fichiers hébergés ailleurs.
    pub external: usize,
    /// Liens vers d’autres sites.
    pub outbound: Vec<Url>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Collector {
    pub(super) doctype: bool,
    charset: bool,
    title_count: usize,
    description_count: usize,
    canonical_count: usize,
    misplaced: usize,
    refresh: bool,
    pub(super) nofollow: bool,
    lang: String,
    viewport: bool,
    viewport_width: bool,
    zoom_blocked: bool,
    og_title: bool,
    og_image: bool,
    og_type: bool,
    og_url: &'static str,
    twitter_card: bool,
    heading_skips: usize,
    pub(super) placeholder: bool,
    pub(super) empty_app: bool,
    images: usize,
    missing_alt: usize,
    empty_alt: usize,
    missing_dimensions: usize,
    pub(super) nofollow_links: Vec<usize>,
    empty_anchors: usize,
    generic_anchors: usize,
    local_urls: usize,
    malformed_links: usize,
    insecure_links: usize,
    missing_fragments: usize,
    insecure_resources: usize,
    insecure_forms: usize,
    hreflang: Vec<Variant>,
    hreflang_invalid: usize,
    hreflang_truncated: bool,
    #[serde(skip)]
    files: Vec<(Url, &'static str)>,
    /// Adresses déjà relevées, sur ce site ou ailleurs.
    #[serde(skip)]
    seen: HashSet<String>,
    #[serde(skip)]
    external: usize,
    #[serde(skip)]
    outbound: Vec<Url>,
    /// Liens externes déjà relevés sur cette page.
    #[serde(skip)]
    left: HashSet<String>,
    #[serde(skip)]
    pub(super) ids: HashSet<String>,
    #[serde(skip)]
    fragments: HashSet<String>,
    #[serde(skip)]
    shared: Option<String>,
    #[serde(skip)]
    level: u8,
    #[serde(skip)]
    variant_bytes: usize,
    /// Canonique, og:url ou hreflang écrits avec l’adresse du serveur exploré.
    #[serde(skip)]
    pub(super) served: bool,
}

fn html_language(lang: &str) -> bool {
    lang.len() <= 64
        && lang
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn hreflang(lang: &str) -> bool {
    // Match src/technical-collect.ts. This does not check registry membership.
    static TAG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:x-default|[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-[0-9]{3})?(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?)$"
    ).unwrap()
    });
    lang.len() <= 64 && TAG.is_match(lang)
}

fn variant_url(raw: &str) -> Option<String> {
    let (scheme, rest) = raw.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || !within_url_limit(raw)
        || rest.starts_with(['/', '?', '#'])
        || raw.bytes().any(|b| b <= b' ' || matches!(b, b'\\' | 127))
    {
        return None;
    }
    let mut url = Url::parse(raw).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    url.set_fragment(None);
    within_url_limit(url.as_str()).then(|| url.into())
}

fn dimension(value: Option<&str>) -> bool {
    let n = value.unwrap_or_default().trim_matches(space);
    n.bytes().all(|b| b.is_ascii_digit()) && n.bytes().any(|b| b != b'0')
}

fn web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn parsed(base: &Url, raw: Option<&str>) -> Option<Url> {
    let raw = raw.filter(|s| within_url_limit(s) && !s.trim_matches(space).is_empty())?;
    base.join(raw).ok()
}

// Poste de développement ou réseau privé. Un visiteur ne peut pas ouvrir ces adresses.
fn private_host(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => {
            name == "localhost"
                || name
                    .strip_suffix(".localhost")
                    .is_some_and(|s| !s.is_empty())
        }
        Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_unspecified(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn prefix(text: &str, start: &str) -> bool {
    text.get(..start.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(start))
}

// https//site.fr, http:page et www.site.fr sont lus comme des chemins relatifs.
fn mistyped(raw: &str) -> bool {
    let raw = raw.trim_matches(space);
    prefix(raw, "www.")
        || ["https", "http"].into_iter().any(|scheme| {
            prefix(raw, scheme) && {
                let rest = &raw[scheme.len()..];
                rest.starts_with("//") || (rest.starts_with(':') && !rest.starts_with("://"))
            }
        })
}

/// Un rechargement périodique sans adresse n’est pas une redirection.
fn refreshes(content: &str) -> bool {
    let content = content.trim_start_matches(space);
    let rest = content.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.');
    let target = rest.trim_start_matches(space);
    // Une espace suffit à séparer le délai et l’adresse, comme dans les navigateurs.
    let spaced = (target.len() < rest.len()).then_some(target);
    let Some(target) = target.strip_prefix([';', ',']).or(spaced) else {
        return false;
    };
    if rest.len() == content.len() {
        return false;
    }
    let target = target.trim_matches(space);
    let address = Some(target)
        .filter(|s| prefix(s, "url"))
        .and_then(|s| s[3..].trim_start_matches(space).strip_prefix('='))
        .map_or(target, |s| s.trim_start_matches(space));
    !address.trim_matches(['"', '\'']).is_empty()
}

fn decoded(fragment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(fragment.len());
    let mut rest = fragment.as_bytes();
    while let [first, tail @ ..] = rest {
        rest = tail;
        if *first != b'%' {
            bytes.push(*first);
            continue;
        }
        let digit = |i: usize| rest.get(i).and_then(|b| char::from(*b).to_digit(16));
        bytes.push((digit(0)? * 16 + digit(1)?) as u8);
        rest = &rest[2..];
    }
    String::from_utf8(bytes).ok()
}

// En développement, un outil sert souvent ses fichiers en HTTP depuis un autre port de ce Mac.
fn insecure(at: Place, url: &Url) -> bool {
    at.page.scheme() == "https"
        && url.scheme() == "http"
        && !(at.server.is_some() && private_host(url))
}

impl Collector {
    /// Ramène au site une adresse du serveur, après avoir compté celles qu’un visiteur ne peut ouvrir.
    fn reach(&mut self, at: Place, url: Url, raw: &str) -> Url {
        // Sur un serveur local, un lien relatif suit simplement l’adresse de la page.
        let named = url.origin() != at.page.origin() || written(raw);
        self.local_urls += usize::from(named && private_host(&url));
        home(at.server, url)
    }

    pub(super) fn base(&mut self, raw: &str, at: Place) -> Url {
        let page = Place {
            base: at.page,
            server: None,
            ..at
        };
        let Some(url) = target(page, Some(raw)) else {
            return at.page.clone();
        };
        if at.server.is_some_and(|links| links.home(&url).is_some()) {
            return self.reach(at, url, raw);
        }
        url
    }

    /// Canonique, og:url et hreflang annoncent l’adresse publique. La page donne ici celle du serveur.
    pub(super) fn announce(&mut self, raw: &str, at: Place) {
        let Some(links) = at.server.filter(|_| written(raw)) else {
            return;
        };
        let url = at.base.join(raw).ok();
        self.served |= url.is_some_and(|url| links.home(&url).is_some());
    }

    fn alternate(&mut self, lang: &str, href: &str, at: Place) {
        let lang = lang.trim_matches(space).to_ascii_lowercase();
        let Some(url) = variant_url(href.trim_matches(space))
            .and_then(|s| Url::parse(&s).ok())
            .and_then(|url| variant_url(home(at.server, url).as_str()))
            .filter(|_| hreflang(&lang))
        else {
            self.hreflang_invalid += 1;
            return;
        };
        self.announce(href, at);
        self.variant_bytes += lang.len() + url.len();
        if self.hreflang.len() >= MAX_VARIANTS || self.variant_bytes > MAX_VARIANT_BYTES {
            self.hreflang_truncated = true;
        } else {
            self.hreflang.push(Variant { lang, url });
        }
    }

    /// kind est donné pour les fichiers dont la réponse peut être contrôlée.
    fn resource(&mut self, raw: Option<&str>, at: Place, kind: Option<&'static str>) {
        let Some(url) = parsed(at.base, raw).filter(web) else {
            return;
        };
        let mut url = self.reach(at, url, raw.unwrap_or_default());
        self.insecure_resources += usize::from(insecure(at, &url));
        let Some(kind) = kind.filter(|_| url.username().is_empty() && url.password().is_none())
        else {
            return;
        };
        url.set_fragment(None);
        if !within_url_limit(url.as_str()) || !self.seen.insert(url.as_str().to_owned()) {
            return;
        }
        if url.origin() == at.page.origin() {
            self.files.push((url, kind));
        } else {
            self.external += 1;
        }
    }

    pub(super) fn found(self) -> Found {
        Found {
            files: self.files,
            external: self.external,
            outbound: self.outbound,
        }
    }

    fn viewport(&mut self, content: &str) {
        static WIDTH: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?:^|[,;\s])(?i-u:width)\s*=").unwrap());
        static SCALE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i-u:maximum-scale)\s*=\s*([0-9]+(?:\.[0-9]+)?)").unwrap()
        });
        static FIXED: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i-u:user-scalable)\s*=\s*(?i-u:no|0)").unwrap());
        self.viewport = true;
        self.viewport_width |= WIDTH.is_match(content);
        self.zoom_blocked |= FIXED.is_match(content)
            || SCALE
                .captures(content)
                .and_then(|c| c[1].parse::<f64>().ok())
                .is_some_and(|scale| scale < 2.0);
    }

    fn meta(&mut self, el: &Element, at: Place, in_body: bool) {
        static CHARSET: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i-u:charset)\s*=").unwrap());
        let attr = |name| el.attr(name).unwrap_or_default().trim_matches(space);
        let name = attr("name").to_ascii_lowercase();
        let content = attr("content");
        self.description_count += usize::from(name == "description");
        self.misplaced += usize::from(in_body && matches!(name.as_str(), "description" | "robots"));
        self.charset |= !attr("charset").is_empty();
        if content.is_empty() {
            return;
        }
        let http = attr("http-equiv");
        if http.eq_ignore_ascii_case("content-type") {
            self.charset |= CHARSET.is_match(content);
        } else if http.eq_ignore_ascii_case("refresh") {
            self.refresh |= refreshes(content);
        }
        if name == "viewport" {
            self.viewport(content);
        }
        let property = attr("property").to_ascii_lowercase();
        match if property.is_empty() {
            &name
        } else {
            &property
        }
        .as_str()
        {
            "og:title" => self.og_title = true,
            "og:image" | "og:image:url" => self.og_image = true,
            "og:type" => self.og_type = true,
            "og:url" if self.shared.is_none() => {
                let url = parsed(at.base, Some(content)).map(|url| {
                    let mut url = home(at.server, url);
                    url.set_fragment(None);
                    String::from(url)
                });
                self.shared = Some(url.unwrap_or_default());
                self.announce(content, at);
            }
            "twitter:card" => self.twitter_card = true,
            _ => {}
        }
    }

    pub(super) fn inspect(&mut self, el: &Element, at: Place, in_body: bool) {
        let attr = |name| el.attr(name).unwrap_or_default().trim_matches(space);
        match el.name() {
            "html" => {
                let lang = attr("lang");
                if html_language(lang) {
                    self.lang = lang.to_owned();
                }
            }
            "title" => {
                self.title_count += 1;
                self.misplaced += usize::from(in_body);
            }
            "meta" => self.meta(el, at, in_body),
            "link" => {
                let rel = attr("rel");
                let has = |k| rel.split(space).any(|s| s.eq_ignore_ascii_case(k));
                let lang = el.attr("hreflang").filter(|_| has("alternate"));
                self.canonical_count += usize::from(has("canonical"));
                self.misplaced += usize::from(in_body && (has("canonical") || lang.is_some()));
                if let Some(lang) = lang {
                    self.alternate(lang, el.attr("href").unwrap_or_default(), at);
                }
                if has("stylesheet") {
                    self.resource(el.attr("href"), at, Some("style"));
                } else if ["icon", "preload", "modulepreload"].into_iter().any(has) {
                    self.resource(el.attr("href"), at, None);
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let next = el.name().as_bytes()[1] - b'0';
                self.heading_skips += usize::from(self.level > 0 && next > self.level + 1);
                self.level = next;
            }
            "form" => {
                let action = el.attr("action");
                if let Some(mut url) = parsed(at.base, action) {
                    if at.server.is_some() {
                        url = self.reach(at, url, action.unwrap_or_default());
                    }
                    self.insecure_forms += usize::from(insecure(at, &url));
                }
            }
            "img" => {
                self.images += 1;
                match el.attr("alt") {
                    None => self.missing_alt += 1,
                    Some(alt) if alt.trim_matches(space).is_empty() => self.empty_alt += 1,
                    _ => {}
                }
                self.missing_dimensions +=
                    usize::from(!dimension(el.attr("width")) || !dimension(el.attr("height")));
                self.resource(el.attr("src"), at, Some("image"));
            }
            "video" => {
                self.resource(el.attr("poster"), at, Some("image"));
                self.resource(el.attr("src"), at, None);
            }
            "input"
                if el
                    .attr("type")
                    .is_some_and(|s| s.eq_ignore_ascii_case("image")) =>
            {
                self.resource(el.attr("src"), at, Some("image"));
            }
            "object" => self.resource(el.attr("data"), at, None),
            "script" => self.resource(el.attr("src"), at, Some("script")),
            "audio" | "source" | "track" | "iframe" | "embed" => {
                self.resource(el.attr("src"), at, None);
            }
            _ => {}
        }
    }

    /// Défauts de l’adresse écrite dans un lien, avant toute sélection des cibles à explorer.
    pub(super) fn link(&mut self, raw: &str, at: Place) {
        if raw.trim_matches(space).is_empty() || !within_url_limit(raw) {
            return;
        }
        let url = match at.base.join(raw) {
            Ok(url) if !mistyped(raw) => url,
            _ => {
                self.malformed_links += 1;
                return;
            }
        };
        if !web(&url) {
            return;
        }
        let mut url = self.reach(at, url, raw);
        let page = at.page;
        self.insecure_links += usize::from(
            page.scheme() == "https" && url.scheme() == "http" && url.host_str() == page.host_str(),
        );
        let fragment = url.fragment().unwrap_or_default().to_owned();
        url.set_fragment(None);
        // #top, les routes d’application et les fragments de texte ne désignent aucun id.
        if !fragment.is_empty()
            && url == *page
            && !fragment.eq_ignore_ascii_case("top")
            && !fragment.starts_with(['!', '/'])
            && !fragment.starts_with(":~:")
        {
            self.fragments.insert(fragment);
        }
    }

    /// Lien vers un autre site, quand son nom peut exister sur Internet. Un bouton de partage porte
    /// l’adresse de la page. Il change partout et n’a rien à vérifier.
    pub(super) fn leave(&mut self, url: Url, at: Place) {
        let own = |word: &str| {
            let target = Url::parse(word).map(|target| home(at.server, target));
            target.is_ok_and(|target| target.origin() == at.page.origin())
        };
        let shares = |url: &Url| {
            url.query_pairs()
                .any(|(_, value)| value.split(space).any(own))
        };
        if !unowned(&url) && !shares(&url) && self.left.insert(url.as_str().to_owned()) {
            self.outbound.push(url);
        }
    }

    /// Texte d’un lien interne tel qu’un lecteur d’écran l’annonce.
    pub(super) fn anchor(&mut self, name: &str) {
        static LETTERS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
        if name.is_empty() {
            self.empty_anchors += 1;
            return;
        }
        let name = name.to_lowercase();
        // Aucune formule générique n’atteint huit mots.
        let words: Vec<_> = LETTERS
            .find_iter(&name)
            .take(8)
            .map(|word| word.as_str())
            .collect();
        self.generic_anchors += usize::from(TABLES.anchors.contains(&words.join(" ")));
    }

    pub(super) fn finish(&mut self, reference: &str) {
        self.missing_fragments = self
            .fragments
            .iter()
            .filter(|s| {
                !self.ids.contains(*s) && !decoded(s).is_some_and(|s| self.ids.contains(&s))
            })
            .count();
        self.og_url = match &self.shared {
            None => "",
            Some(url) if url == reference => "same",
            Some(_) => "other",
        };
    }
}

fn counts(value: &Value, keys: &[&str]) -> bool {
    keys.iter()
        .all(|k| value[*k].as_u64().is_some_and(|n| n <= MAX_COUNT))
}

fn flags(value: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|k| value[*k].is_boolean())
}

/// Positions distinctes et croissantes dans une liste.
fn positions(value: &Value, length: usize) -> bool {
    let mut next = 0;
    value.as_array().is_some_and(|list| {
        list.iter().all(|i| {
            i.as_u64()
                .filter(|i| (next..length as u64).contains(i))
                .inspect(|i| next = i + 1)
                .is_some()
        })
    })
}

fn engines(value: &Value) -> bool {
    let known = |v: &Value| {
        v.as_str()
            .is_some_and(|s| crate::robots::ENGINES.contains(&s))
    };
    value.as_array().is_some_and(|names| {
        names.iter().all(known)
            && names.len() <= crate::robots::ENGINES.len()
            && (names.len() < 2 || names[0] != names[1])
    })
}

fn address(value: &Value) -> Option<Url> {
    let url = Url::parse(value.as_str().filter(|s| within_url_limit(s))?).ok()?;
    (web(&url) && url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// Nombre, ou null quand la réponse manque.
fn known(file: &Value, key: &str, range: std::ops::Range<u64>) -> bool {
    let within = |v: &Value| v.is_null() || v.as_u64().is_some_and(|n| range.contains(&n));
    file.get(key).is_some_and(within)
}

/// Contrôles faits une seule fois par crawl. Les pages les désignent ensuite par leur position.
fn valid_controls(v: &Value, valid: impl Fn(&Value) -> bool) -> bool {
    counts(v, &["unchecked"])
        && positions(&v["used"], MAX_RESOURCES)
        && v["checked"]
            .as_array()
            .is_some_and(|checked| checked.len() <= MAX_RESOURCES && checked.iter().all(valid))
}

fn valid_resource(file: &Value, origin: Option<&Origin>) -> bool {
    address(&file["url"]).map(|url| url.origin()).as_ref() == origin
        && matches!(file["kind"].as_str(), Some("image" | "script" | "style"))
        && known(file, "status", 100..1000)
        && matches!(
            file["error"].as_str(),
            Some("" | "robots" | "tls" | "fetch" | "size")
        )
        && (file["redirect"] == "" || address(&file["redirect"]).is_some())
        && known(file, "bytes", 0..1 << 53)
        && flags(file, &["compressed", "cached", "html"])
        && engines(&file["blocked"])
}

fn valid_link(link: &Value, origin: Option<&Origin>) -> bool {
    address(&link["url"]).is_some_and(|url| Some(&url.origin()) != origin)
        && known(link, "status", 100..1000)
        && matches!(
            link["error"].as_str(),
            Some("" | "robots" | "dns" | "tls" | "fetch")
        )
}

fn valid_technical(v: &Value, links: usize) -> bool {
    if !counts(
        v,
        &[
            "titleCount",
            "descriptionCount",
            "canonicalCount",
            "misplaced",
            "headingSkips",
            "images",
            "missingAlt",
            "emptyAlt",
            "missingDimensions",
            "emptyAnchors",
            "genericAnchors",
            "localUrls",
            "malformedLinks",
            "insecureLinks",
            "missingFragments",
            "insecureResources",
            "insecureForms",
            "hreflangInvalid",
        ],
    ) || !flags(
        v,
        &[
            "doctype",
            "charset",
            "refresh",
            "nofollow",
            "viewport",
            "viewportWidth",
            "zoomBlocked",
            "ogTitle",
            "ogImage",
            "ogType",
            "twitterCard",
            "placeholder",
            "emptyApp",
            "hreflangTruncated",
        ],
    ) {
        return false;
    }
    let n = |key: &str| v[key].as_u64().unwrap_or_default();
    let Some(variants) = v["hreflang"].as_array().filter(|a| a.len() <= MAX_VARIANTS) else {
        return false;
    };
    let mut bytes = 0;
    for variant in variants {
        let Some(lang) = variant["lang"].as_str().filter(|s| hreflang(s)) else {
            return false;
        };
        let Some(url) = variant["url"]
            .as_str()
            .filter(|s| variant_url(s).as_deref() == Some(*s))
        else {
            return false;
        };
        bytes += lang.len() + url.len();
    }
    bytes <= MAX_VARIANT_BYTES
        && n("missingAlt") + n("emptyAlt") <= n("images")
        && n("missingDimensions") <= n("images")
        && v["lang"].as_str().is_some_and(html_language)
        && matches!(v["ogUrl"].as_str(), Some("" | "same" | "other"))
        && positions(&v["nofollowLinks"], links)
}

/// Relevés facultatifs d’une page importée ou reprise. Une absence reste inconnue,
/// une altération est refusée. Même contrat que validSignals dans src/snapshot.ts.
pub(crate) fn valid(page: &Value, links: usize) -> bool {
    let given = |key: &str, check: &dyn Fn(&Value) -> bool| page.get(key).is_none_or(check);
    let origin = address(&page["url"]).map(|url| url.origin());
    let origin = origin.as_ref();
    given("technical", &|v| valid_technical(v, links))
        && given("http", &|v| {
            counts(v, &["bytes"])
                && flags(
                    v,
                    &[
                        "gzip", "charset", "nofollow", "hsts", "csp", "nosniff", "frame",
                    ],
                )
                && v.get("ms")
                    .is_none_or(|ms| ms.as_u64().is_some_and(|n| n <= 60_000))
        })
        && given("similarity", &|v| {
            v.as_str().is_some_and(|s| {
                s.is_empty()
                    || (s.len() == 16
                        && s.bytes()
                            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')))
            })
        })
        && given("prose", &crate::prose::valid)
        && given("searchBlocked", &engines)
        && given("resources", &|v| {
            counts(v, &["external"]) && valid_controls(v, |file| valid_resource(file, origin))
        })
        && given("outbound", &|v| {
            valid_controls(v, |link| valid_link(link, origin))
        })
        && given("site", &|v| {
            counts(v, &["invalid", "sitemaps"])
                && matches!(v["robots"].as_u64(), Some(200..=999))
                && v.get("closed").is_none_or(|v| v == true)
        })
        && given("serverUrls", &|v| v == true)
}
