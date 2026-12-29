//! Empreinte SimHash sur 64 bits du texte éditorial. Même calcul que src/similarity.ts.
use crate::html::WORD;

const MIN_WORDS: usize = 50;
const MAX_WORDS: usize = 20_000;
pub(crate) const SEEDS: [u32; 2] = [0x811c_9dc5, 0x9747_b28c];

pub(crate) fn hash(word: &str, seed: u32) -> u32 {
    word.bytes()
        .fold(seed, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193))
}

pub(crate) fn mix(mut h: u32) -> u32 {
    h = (h ^ (h >> 16)).wrapping_mul(0x85eb_ca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2_ae35);
    h ^ (h >> 16)
}

/// Chaque suite de trois mots vote pour ou contre chaque bit. Vide sous 50 mots.
pub fn fingerprint(text: &str) -> String {
    let text = text.to_lowercase();
    let hashes: Vec<_> = WORD
        .find_iter(&text)
        .take(MAX_WORDS)
        .map(|word| SEEDS.map(|seed| hash(word.as_str(), seed)))
        .collect();
    if hashes.len() < MIN_WORDS {
        return String::new();
    }
    let mut votes = [[0i32; 32]; 2];
    for words in hashes.windows(3) {
        for (half, votes) in votes.iter_mut().enumerate() {
            let bits = mix(words[0][half]
                ^ words[1][half].rotate_left(11)
                ^ words[2][half].rotate_left(22));
            for (bit, vote) in votes.iter_mut().enumerate() {
                *vote += if (bits >> bit) & 1 == 1 { 1 } else { -1 };
            }
        }
    }
    let [a, b] = votes.map(|votes| {
        votes
            .iter()
            .enumerate()
            .fold(0u32, |n, (bit, vote)| n | (u32::from(*vote > 0) << bit))
    });
    format!("{a:08x}{b:08x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn matches_the_fingerprints_of_the_node_engine() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/technical.json")).unwrap();
        let texts = &fixture["similarity"];
        for (key, expected) in texts["expected"].as_object().unwrap() {
            assert_eq!(
                fingerprint(texts[key].as_str().unwrap()),
                *expected,
                "{key}"
            );
        }
    }
}
