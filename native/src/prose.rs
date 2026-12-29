//! Mots du texte courant d’une page, réduits à 24 bits chacun. Même calcul que src/prose.ts.
use crate::html::{nfc, TABLES};
use crate::similarity::{hash, mix, SEEDS};
use regex::Regex;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const MAX_WORDS: usize = 2_000;
/// Place des relevés d’un audit, en plus de celle de ses pages. Au-delà, une page n’en a plus.
const BUDGET: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
pub(crate) struct Lists {
    inline: String,
    silent: String,
    common: HashMap<String, String>,
}
struct Names {
    inline: HashSet<&'static str>,
    silent: HashSet<&'static str>,
    common: HashSet<&'static str>,
}
static NAMES: LazyLock<Names> = LazyLock::new(|| {
    let Lists {
        inline,
        silent,
        common,
    } = &TABLES.prose;
    Names {
        inline: inline.split(' ').collect(),
        silent: silent.split(' ').collect(),
        common: common.values().flat_map(|words| words.split(' ')).collect(),
    }
});
/// Balise qui n’interrompt pas une phrase.
pub(crate) fn inline(tag: &str) -> bool {
    NAMES.inline.contains(tag)
}
/// Balise dont le texte ne peut pas recevoir de lien, ou en porte déjà un.
pub(crate) fn silent(tag: &str) -> bool {
    NAMES.silent.contains(tag)
}

// Espace, apostrophe, guillemet et trait d’union relient deux mots. Le reste de la ponctuation les sépare.
static BREAKS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"[^\p{L}\p{N}\p{M}\s'’ʼ"“”„«»&®™©‐‑-]|(?:^|\s)-|-(?:\s|$)"#).unwrap()
});
static WORDING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}\p{M}]*").unwrap());
/// Une élision, comme dans « l’atelier », fait partie des mots courants.
static ELIDED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{L}{1,2}['’ʼ]").unwrap());

/// Sans accent, sans ligature ni marque de pluriel.
fn stem(word: &str) -> String {
    let mut term = String::with_capacity(word.len());
    for c in word.to_lowercase().nfd().filter(|c| !is_combining_mark(*c)) {
        match c {
            'œ' => term.push_str("oe"),
            'æ' => term.push_str("ae"),
            _ => term.push(c),
        }
    }
    if term.ends_with(['s', 'x']) && term.chars().nth(3).is_some() {
        term.pop();
    }
    term
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/// Quatre caractères par mot.
pub(crate) fn code(term: &str) -> String {
    let bits = mix(hash(term, SEEDS[0])) >> 8;
    [18, 12, 6, 0]
        .map(|shift| ALPHABET[(bits >> shift) as usize & 63] as char)
        .iter()
        .collect()
}

/// Relevé d’un texte, un point entre deux passages. Un mot seul n’y sert à rien.
pub(crate) fn prose(text: String) -> String {
    let mut text = nfc(text);
    // Caractères invisibles, souvent posés au milieu d’un mot long pour le couper en fin de ligne.
    text.retain(|c| {
        !matches!(
            c,
            '\u{85}' | '\u{ad}' | '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}'
        )
    });
    let mut out = String::new();
    let mut left = MAX_WORDS;
    for passage in BREAKS.split(&text) {
        let words: Vec<_> = WORDING
            .find_iter(passage)
            .filter(|word| {
                !ELIDED.is_match(&passage[word.start()..])
                    && !NAMES.common.contains(word.as_str().to_lowercase().as_str())
            })
            .take(left)
            .collect();
        if words.len() < 2 {
            continue;
        }
        if !out.is_empty() {
            out.push('.');
        }
        for word in &words {
            out.push_str(&code(&stem(word.as_str())));
        }
        left -= words.len();
        if left < 2 {
            break;
        }
    }
    out
}

/// Place prise par ces pages. La dernière perd son relevé quand il n’y tient plus.
pub(crate) fn fit(page: &mut Value, spent: usize) -> usize {
    if spent + size(page) > BUDGET {
        if let Some(page) = page.as_object_mut() {
            page.remove("prose");
        }
    }
    spent + size(page)
}
pub(crate) fn size(page: &Value) -> usize {
    page["prose"].as_str().map_or(0, str::len)
}

/// Un relevé que Sillage a pu écrire.
pub(crate) fn valid(value: &Value) -> bool {
    let word = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_');
    value.as_str().is_some_and(|s| {
        s.is_empty()
            || (s.len() < 4 * MAX_WORDS + MAX_WORDS / 2
                && s.split('.').all(|passage| {
                    passage.len() >= 8 && passage.len() % 4 == 0 && passage.bytes().all(word)
                }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn words_keep_the_codes_of_the_node_engine() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap();
        for (word, expected) in fixture["prose"]["codes"].as_object().unwrap() {
            assert_eq!(code(word), *expected);
        }
        assert_eq!(prose("mot ".repeat(MAX_WORDS + 500)).len(), 4 * MAX_WORDS);
        let pairs = prose("deux mots. ".repeat(MAX_WORDS));
        assert_eq!(pairs.split('.').count(), MAX_WORDS / 2);
        assert!(valid(&json!(pairs)));
        let odd = "un. ".repeat(3) + &"mot ".repeat(MAX_WORDS - 1) + ". deux mots";
        assert_eq!(prose(odd).len(), 7_996);
    }

    #[test]
    fn records_have_their_own_room_and_never_shorten_the_visit() {
        let mut page = json!({"prose": "abcdefgh"});
        assert_eq!(fit(&mut page, BUDGET - 8), BUDGET);
        assert_eq!(page["prose"], "abcdefgh");
        assert_eq!(fit(&mut page, BUDGET - 7), BUDGET - 7);
        assert!(page.get("prose").is_none());
        assert_eq!(fit(&mut page, 12), 12);
    }
}
