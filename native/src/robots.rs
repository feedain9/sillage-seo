//! Evaluate SillageBot and the GEO agents locally, retaining the line number of each decision.
use serde_json::{json, Value};
use url::{Origin, Url};

const GEO: [&str; 5] = [
    "OAI-SearchBot",
    "Claude-SearchBot",
    "PerplexityBot",
    "GPTBot",
    "ClaudeBot",
];
const DEFAULT: u8 = 1;
const SILLAGE: u8 = 2;

fn geo_mask(index: usize) -> u8 {
    4 << index
}

// Only the seven groups we actually consult need to be retained. Use one bit
// per group so a long list of User-agent lines never multiplies pattern storage.
fn agent(value: &str) -> u8 {
    if value.starts_with('*') {
        return DEFAULT;
    }
    let token = value
        .split(|c: char| !c.is_ascii_alphabetic() && c != '-' && c != '_')
        .next()
        .unwrap_or("");
    if token.eq_ignore_ascii_case("SillageBot") {
        return SILLAGE;
    }
    GEO.iter()
        .position(|name| token.eq_ignore_ascii_case(name))
        .map_or(0, geo_mask)
}

struct Rule {
    agents: u8,
    pattern: String,
    allow: bool,
    line: usize,
}

pub struct Rules {
    origin: Origin,
    declared: u8,
    directives: Vec<Rule>,
    default_delay: u64,
    sillage_delay: u64,
}

// Decode only unreserved octets. Encoded path separators must remain distinct.
fn normalize(input: &str) -> String {
    const HEX: &[u8] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    let mut bytes = input.as_bytes().iter().copied();
    while let Some(mut byte) = bytes.next() {
        let mut escape = !byte.is_ascii_graphic() || b"\"<>\\^`{|}".contains(&byte);
        if byte == b'%' {
            let mut pair = bytes.clone();
            let digit = |b: u8| (b as char).to_digit(16);
            if let (Some(a), Some(b)) = (pair.next().and_then(digit), pair.next().and_then(digit)) {
                bytes = pair;
                byte = (a * 16 + b) as u8;
                escape = !byte.is_ascii_alphanumeric() && !b"-._~".contains(&byte);
            }
        }
        if escape {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 15) as usize] as char);
        } else {
            out.push(byte as char);
        }
    }
    out
}

// Anchor the literal parts at both ends first, then consume the intervening
// matches from left to right. There is no recursive wildcard backtracking.
fn matches(pattern: &str, path: &str) -> bool {
    let exact = pattern.ends_with('$');
    let pattern = pattern.strip_suffix('$').unwrap_or(pattern);
    let Some((prefix, rest)) = pattern.split_once('*') else {
        return if exact {
            path == pattern
        } else {
            path.starts_with(pattern)
        };
    };
    let Some(mut remaining) = path.strip_prefix(prefix) else {
        return false;
    };
    let mut parts = rest.split('*');
    if exact {
        let Some(middle) = remaining.strip_suffix(parts.next_back().unwrap_or("")) else {
            return false;
        };
        remaining = middle;
    }
    for part in parts.filter(|s| !s.is_empty()) {
        let Some((_, tail)) = remaining.split_once(part) else {
            return false;
        };
        remaining = tail;
    }
    true
}

impl Rules {
    pub fn parse(origin: &Url, text: &str) -> Self {
        let mut rules = Self {
            origin: origin.origin(),
            declared: 0,
            directives: Vec::new(),
            default_delay: 0,
            sillage_delay: 0,
        };
        // Crawl-delay has its own groups. An extension such as Sitemap must not
        // split consecutive agents for standard Allow / Disallow rules.
        let (mut group, mut delay_group) = (0, 0);
        let (mut new_group, mut new_delay_group) = (true, true);
        let normalized_lines = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
        for (i, line) in normalized_lines.split(['\r', '\n']).enumerate() {
            let Some((key, value)) = line.split('#').next().unwrap_or("").split_once(':') else {
                continue;
            };
            let value = value.trim();
            match key.trim().to_ascii_lowercase().as_str() {
                "" => continue,
                "user-agent" => {
                    let bit = agent(value);
                    rules.declared |= bit;
                    group = if new_group { bit } else { group | bit };
                    delay_group = if new_delay_group {
                        bit
                    } else {
                        delay_group | bit
                    };
                    new_group = false;
                    new_delay_group = false;
                    continue;
                }
                name @ ("allow" | "disallow") => {
                    new_group = true;
                    if group != 0 && !value.is_empty() {
                        rules.directives.push(Rule {
                            agents: group,
                            pattern: normalize(value),
                            allow: name == "allow",
                            line: i + 1,
                        });
                    }
                }
                "crawl-delay" => {
                    if let Ok(seconds) = value.parse::<f64>() {
                        if !seconds.is_nan() {
                            let ms = (seconds * 1000.0).ceil() as u64;
                            if delay_group & DEFAULT != 0 {
                                rules.default_delay = ms;
                            }
                            if delay_group & SILLAGE != 0 {
                                rules.sillage_delay = ms;
                            }
                        }
                    }
                }
                _ => {}
            }
            new_delay_group = true;
        }
        rules
    }

    pub fn delay_ms(&self) -> u64 {
        if self.declared & SILLAGE != 0 {
            self.sillage_delay
        } else {
            self.default_delay
        }
    }

    pub(crate) fn same_origin(&self, url: &Url) -> bool {
        matches!(url.scheme(), "http" | "https")
            && url.origin() == self.origin
            && url.username().is_empty()
            && url.password().is_none()
    }

    // Visit each pattern once, even if a robots group names several agents.
    fn winners(&self, url: &Url) -> [Option<&Rule>; GEO.len() + 2] {
        let mut best: [Option<&Rule>; GEO.len() + 2] = [None; GEO.len() + 2];
        if self.directives.is_empty() {
            return best;
        }
        let path = match url.query() {
            Some(query) if !query.is_empty() => {
                &url[url::Position::BeforePath..url::Position::AfterQuery]
            }
            _ => url.path(),
        };
        let path = normalize(path);
        if path == "/robots.txt" {
            return best;
        }
        for rule in &self.directives {
            if !matches(&rule.pattern, &path) {
                continue;
            }
            for (index, winner) in best.iter_mut().enumerate() {
                if rule.agents & (1 << index) != 0
                    && winner.is_none_or(|prev| {
                        (rule.pattern.len(), rule.allow) > (prev.pattern.len(), prev.allow)
                    })
                {
                    *winner = Some(rule);
                }
            }
        }
        best
    }

    fn group(&self, bit: u8) -> usize {
        let mask = if self.declared & bit == 0 {
            DEFAULT
        } else {
            bit
        };
        mask.trailing_zeros() as usize
    }

    pub fn allowed(&self, url: &str) -> bool {
        Url::parse(url).is_ok_and(|url| {
            self.same_origin(&url)
                && self.winners(&url)[self.group(SILLAGE)].is_none_or(|r| r.allow)
        })
    }

    fn unknown() -> Value {
        let mut bots = json!({});
        for name in GEO {
            bots[name] = Value::Null;
        }
        bots
    }

    pub fn evaluate(&self, url: &Url) -> (bool, Value) {
        if !self.same_origin(url) {
            return (false, Self::unknown());
        }
        let best = self.winners(url);
        let mut bots = json!({});
        for (index, name) in GEO.iter().enumerate() {
            let rule = best[self.group(geo_mask(index))];
            bots[*name] = json!({
                "allowed": rule.is_none_or(|r| r.allow),
                "line": rule.map(|r| r.line)
            });
        }
        (best[self.group(SILLAGE)].is_none_or(|r| r.allow), bots)
    }

    pub fn bots(&self, url: &str) -> Value {
        match Url::parse(url) {
            Ok(url) => self.evaluate(&url).1,
            Err(_) => Self::unknown(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(text: &str) -> Rules {
        Rules::parse(&Url::parse("https://exemple.test/").unwrap(), text)
    }

    #[test]
    fn groups_lines_and_delays() {
        let r = rules("\u{feff}User-agent: *\r\nDisallow: /prive\rCrawl-delay: 80\nUser-agent: OAI-SearchBot\nDisallow: /journal\nAllow: /journal/aide # ok\nUser-agent: ClaudeBot\nDisallow: /\nUser-agent: SILLAGEBOT/0.4\nCrawl-delay: 2.15\nDisallow: /cache\n");
        assert_eq!(r.delay_ms(), 2150);
        assert!(r.allowed("https://exemple.test/prive"));
        assert!(!r.allowed("https://exemple.test/cache"));
        let bots = r.bots("https://exemple.test/prive");
        assert_eq!(bots["OAI-SearchBot"], json!({"allowed":true,"line":null}));
        assert_eq!(bots["ClaudeBot"], json!({"allowed":false,"line":8}));
        assert_eq!(bots["GPTBot"], json!({"allowed":false,"line":2}));
        assert_eq!(
            r.bots("https://exemple.test/journal/aide")["OAI-SearchBot"],
            json!({"allowed":true,"line":6})
        );
        assert_eq!(r.bots("https://ailleurs.test/")["GPTBot"], Value::Null);
        assert!(!r.allowed("http://exemple.test/"));
        assert!(!r.allowed("https://u@exemple.test/"));
        assert!(!r.allowed("blob:https://exemple.test/object"));
        assert_eq!(rules("User-agent: *\nCrawl-delay: 80").delay_ms(), 80000);
    }

    #[test]
    fn wildcards_precedence_and_query() {
        let r = rules("User-Agent: *\nDisallow: /\nAllow: /forum/**/open$\nDisallow: /forum/**/open$\nAllow: /recherche?mot=*\n");
        assert!(r.allowed("https://exemple.test/robots.txt"));
        assert!(r.allowed("https://exemple.test/forum/x/open#anchor"));
        assert!(!r.allowed("https://exemple.test/forum/x/open?x=3"));
        assert!(r.allowed("https://exemple.test/recherche?mot=été"));
        assert!(!matches("a*a$", "a"));
        assert!(matches("*a*b**c$", "ababc"));
        assert!(!matches("*a*b**c$", "ababc?"));
        assert!(!matches("/*a*b*c$", "/bac"));
    }

    #[test]
    fn grouping_is_independent_of_extensions_and_escapes() {
        let r = rules("User-agent: SillageBot\nSitemap: irrelevant\nUser-agent: GPTBot\nCrawl-delay: 4\nDisallow: /été/%7e\nDisallow: /a%2fb\nUser-agent: other\nDisallow: /");
        assert_eq!(r.delay_ms(), 0);
        assert!(!r.allowed("https://exemple.test/%C3%A9t%C3%A9/~"));
        assert!(!r.allowed("https://exemple.test/a%2Fb"));
        assert!(r.allowed("https://exemple.test/a/b"));
        assert_eq!(r.bots("https://exemple.test/a%2Fb")["GPTBot"]["line"], 6);
    }
}
