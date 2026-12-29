# Relire un changement

Une affirmation sur un comportement cite `fichier:ligne` et le cas précis qui échoue. Sans les deux, ne pas la publier.

## Important

- **Un résultat faux.** Un chiffre inexact, ou une donnée manquante présentée comme correcte ou corrigée.
- **Deux résultats différents** pour le même site entre les moteurs TypeScript et Rust, ou entre la fenêtre, la ligne de commande, les agents et les rapports.
- **Une requête de trop.** Elle sort de l’origine ou du réseau choisis, ignore robots.txt sur un site en ligne ou va plus vite que prévu.
- **Une donnée de plus qui sort**, vers un service, un fichier ou un agent. Un accord plus large que ce que la personne a accepté.
- **Un historique abîmé.** Un audit devenu illisible, un identifiant ou une date modifiés, une visite en pause perdue.
- **Une suppression sans confirmation.**
- **Une documentation que le code contredit.**

## Détail

Nom, formulation, style, simplification. Cinq au plus par review.

## À ne pas signaler

- Ce que la CI vérifie déjà : format, types, tests, `cargo fmt`, parcours des fenêtres, paquets.
- Les lockfiles : `package-lock.json`, `native/package-lock.json`, `native/Cargo.lock`, `native/desktop/Cargo.lock`, `experiments/shells/Cargo.lock`.
- Les captures `docs/*.png` et les licences de `third-party/`.
- Les risques acceptés de [docs/SECURITY.md](docs/SECURITY.md) et ce que [docs/native.md](docs/native.md) annonce absent d’une des deux applications.

## À vérifier à chaque fois

1. **Les deux moteurs.** Un changement du crawl, du réseau ou de la lecture du HTML dans `src/` a son équivalent dans `native/src/`. Un nouveau relevé a son cas dans `tests/fixtures/technical.json`.
2. **La donnée absente.** Un champ ajouté à une page ou à un audit manque dans tous les anciens. Son absence donne `undefined`, donc « inconnu ».
3. **Le chemin des requêtes.** Vers un site, elles passent toutes par `src/transport.ts`, ou en Rust par `Transport` dans `native/src/crawl.rs` puis `native/src/http.rs`. L’adresse, le rythme et la taille se contrôlent là.
4. **Le texte du site.** Il n’est jamais affiché comme du HTML ni cité dans une preuve. Une idée de lien ne cite que des mots de la page à relier ou d’une recherche Google, sans leur ponctuation. Ses formules sont neutralisées dans un CSV. Un agent reçoit les adresses sans leurs paramètres, sauf avec `--include-query`.
5. **La base SQLite.** Une migration tient dans une transaction, et `src/history.ts` et `native/src/history.rs` ouvrent la même version.
6. **Ce qui décrit le comportement.** La page de `docs/`, le CHANGELOG, et le skill [`verify`](.claude/skills/verify/SKILL.md) s’il cite un libellé ou un compte modifié.
