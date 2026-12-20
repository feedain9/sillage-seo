# Notices de Sillage Native

Le [script macOS](../../tooling/package-native.mjs) lit les fichiers de licence inclus dans les paquets npm et les bibliothèques Rust sélectionnées par Cargo pour Apple Silicon. Il écrit les notices dans `Contents/Resources/Licenses`. Les fichiers de ce répertoire complètent les archives qui renvoient à une licence conservée à la racine du dépôt amont.

| Fichier | Provenance |
|---|---|
| [alloc-stdlib.txt](alloc-stdlib.txt) | [Licence BSD de Dropbox pour alloc-stdlib 0.2.4](https://github.com/dropbox/rust-alloc-no-stdlib/blob/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE) |
| [defmt-parser.txt](defmt-parser.txt) | [Licence MIT pour defmt-parser 1.0.0](https://github.com/knurling-rs/defmt/blob/4a8cdb44891ed57b8ff5a023b6bec7137c48708f/LICENSE-MIT) |
| [MIT.txt](MIT.txt) | Texte MIT commun aux révisions [5878605](https://github.com/open-i18n/rust-unic/blob/5878605364af97a3358368a6eaef02104af2e016/LICENSE-MIT) et [8a6ce83](https://github.com/open-i18n/rust-unic/blob/8a6ce83063d90b91ae2ce59eddb803edd393fca9/LICENSE-MIT) de UNIC 0.9.0. Ce texte accompagne aussi les mentions MIT d’objc2 et le fichier COPYING de siphasher. |
| [objc2.txt](objc2.txt) | Notice commune aux révisions d’[objc2 et dispatch2](https://github.com/madsmtm/objc2/blob/8852b424193ca41602281b3d7540d7c8ed51e49a/LICENSE.md), de [block2](https://github.com/madsmtm/objc2/blob/b4167b582b2f75f9a1be75495c41b765344fd03c/LICENSE.md), d’[objc2-encode et objc2-exception-helper](https://github.com/madsmtm/objc2/blob/8d214f5477365ffcbcbb7de058c86ed9a518efb7/LICENSE.md) et des [interfaces Apple](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md). |
| [MPL-2.0.txt](MPL-2.0.txt) | [Mozilla Public License 2.0](https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt) applicable à [selectors 0.31.0](https://crates.io/crates/selectors/0.31.0) et aux [sources de selectors 0.36.1](https://github.com/servo/stylo/tree/635e1a19d02960588a00e189bd4bd5bdb150ec3d/selectors). Un espace en fin de ligne a été retiré. |

Pour fxhash 0.2.1, mac 0.1.1 et match_token 0.35.0, les manifestes Cargo proposent Apache 2.0 ou MIT. Le paquet inclut le [texte Apache 2.0](../../LICENSE) avec les noms des auteurs indiqués par Cargo.

Lors d’une mise à jour, vérifier les révisions dans `.cargo_vcs_info.json` de chaque paquet et les conditions inscrites dans son manifeste. La notice Rust donne aussi le lien vers chaque version publiée sur crates.io.
