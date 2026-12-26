//! Images, feuilles de style et scripts du même site. Chacun est demandé une seule fois par
//! crawl, juste après la première page qui l’appelle. Son contenu n’est jamais conservé.
//! Même contrat que src/resource-check.ts.
use super::{location, redirect, Transport, PAUSED};
use crate::html::{
    space,
    technical::{Found, MAX_RESOURCES},
};
use crate::http::{Error, Kind, Reply};
use crate::robots::Rules;
use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::LazyLock;
use url::Url;

static PATTERNS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
    [
        r"(?i-u)(?:^|[ \t,])no-(?:cache|store)",
        r#"(?i-u)(?:^|[ \t,])max-age[ \t]*=[ \t]*"?([0-9]+)"#,
        r"(?i-u)^[a-z]{3}, ([0-9]{2}) ([a-z]{3}) ([0-9]{4}) ([0-9]{2}:[0-9]{2}:[0-9]{2}) gmt$",
    ]
    .map(|pattern| Regex::new(pattern).unwrap())
});

/// Date HTTP sous une forme qui se compare, absente si elle est invalide.
fn http_date(value: &str) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let parts = PATTERNS[2].captures(value)?;
    let month = MONTHS
        .iter()
        .position(|month| parts[2].eq_ignore_ascii_case(month))?;
    Some(format!(
        "{}{:02}{}{}",
        &parts[3], month, &parts[1], &parts[4]
    ))
}

/// Une durée nulle, no-cache ou no-store obligent le navigateur à redemander le fichier.
fn cached(control: &str, expires: &str, date: &str) -> bool {
    let [never, duration, _] = &*PATTERNS;
    if never.is_match(control) {
        return false;
    }
    if let Some(age) = duration.captures(control) {
        return age[1].bytes().any(|b| b != b'0');
    }
    // Une date passée ou égale à celle de la réponse sert à désactiver le cache.
    let now = || http_date(&Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string());
    http_date(expires).is_some_and(|expires| Some(expires) > http_date(date).or_else(now))
}

fn describe(file: &mut Value, reply: &Reply) {
    let value = |name: &str| {
        reply
            .headers
            .get(name)
            .map_or("", |s| s.trim_matches(space))
    };
    file["status"] = reply.status.into();
    if !(200..300).contains(&reply.status) {
        return;
    }
    let size = value("content-length");
    if (1..=15).contains(&size.len()) && size.bytes().all(|b| b.is_ascii_digit()) {
        file["bytes"] = size.parse::<u64>().ok().into();
    }
    let encoding = value("content-encoding");
    file["compressed"] =
        (!encoding.is_empty() && !encoding.eq_ignore_ascii_case("identity")).into();
    file["cached"] = cached(value("cache-control"), value("expires"), value("date")).into();
    let mime = value("content-type").split(';').next().unwrap_or_default();
    file["html"] = ["text/html", "application/xhtml+xml"]
        .iter()
        .any(|html| mime.trim_matches(space).eq_ignore_ascii_case(html))
        .into();
}

// Un 429 demande de ralentir. Des 503 à la suite viennent sans doute d’un site surchargé.
// Les fichiers s’arrêtent là, les pages continuent et diront si le site répond encore.
const MAX_REFUSALS: usize = 3;

pub(super) struct Resources {
    /// Position de chaque fichier dans l’ordre des contrôles.
    known: HashMap<String, usize>,
    refusals: usize,
}

impl Resources {
    /// Une reprise retrouve les fichiers des pages déjà lues, dans le même ordre.
    pub(super) fn restore(pages: &[Value]) -> Self {
        let mut known = HashMap::new();
        for page in pages {
            for file in page["resources"]["checked"]
                .as_array()
                .into_iter()
                .flatten()
            {
                known.insert(
                    file["url"].as_str().unwrap_or_default().to_owned(),
                    known.len(),
                );
            }
        }
        Self { known, refusals: 0 }
    }

    fn request(
        url: &Url,
        kind: &str,
        rules: &Rules,
        client: &mut Transport,
        visiting: &mut dyn FnMut(&str),
    ) -> Result<(Value, Option<Url>), String> {
        let access = rules.evaluate(url);
        let mut file = json!({
            "url": url.as_str(), "kind": kind, "status": null, "error": "", "redirect": "",
            "bytes": null, "compressed": false, "cached": false, "html": false,
            "blocked": access.blocked
        });
        let mut next = None;
        if !access.allowed {
            file["error"] = "robots".into();
            return Ok((file, next));
        }
        visiting(url.as_str());
        match client.get(url, Kind::File) {
            Ok(reply) => {
                describe(&mut file, &reply);
                if redirect(reply.status) {
                    next = location(url, &reply);
                    file["redirect"] = next.as_ref().map_or("", Url::as_str).into();
                }
            }
            Err(Error::Cancelled) => return Err(PAUSED.into()),
            Err(Error::Tls) => file["error"] = "tls".into(),
            Err(Error::Size) => file["error"] = "size".into(),
            Err(_) => file["error"] = "fetch".into(),
        }
        Ok((file, next))
    }

    pub(super) fn check(
        &mut self,
        page: &mut Value,
        found: Found,
        rules: &Rules,
        client: &mut Transport,
        visiting: &mut dyn FnMut(&str),
    ) -> Result<(), String> {
        let Self { known, refusals } = self;
        let total = found.files.len();
        let mut checked = Vec::new();
        let mut used: Vec<usize> = Vec::new();
        for (source, kind) in found.files {
            let origin = source.origin();
            let mut next = Some(source.clone());
            // Une redirection mène au fichier réellement chargé. Il est contrôlé à son tour.
            while let Some(url) = next.filter(|url| {
                url.origin() == origin
                    && !known.contains_key(url.as_str())
                    && known.len() < MAX_RESOURCES
                    && *refusals < MAX_REFUSALS
                    && client.stop.is_none()
            }) {
                let (file, target) = Self::request(&url, kind, rules, client, visiting)?;
                match file["status"].as_u64() {
                    Some(429) => *refusals = MAX_REFUSALS,
                    Some(503) => *refusals += 1,
                    Some(_) => *refusals = 0,
                    // Un fichier sans réponse ne montre pas que le site va mieux.
                    None => {}
                }
                known.insert(url.into(), known.len());
                checked.push(file);
                next = target;
            }
            used.extend(known.get(source.as_str()));
        }
        used.sort_unstable();
        page["resources"] = json!({
            "checked": checked, "used": used,
            "unchecked": total - used.len(), "external": found.external
        });
        Ok(())
    }
}
