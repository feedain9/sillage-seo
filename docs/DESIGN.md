# Design

À lire avant de toucher à `desktop/`. Le [guide de l’interface](interface.md) donne les couleurs et la façon de vérifier un écran.

## Principes

1. **Le tableau passe avant le décor.** La personne compare des lignes pendant longtemps. Une ligne visible de plus vaut mieux qu’une marge plus large.
2. **Une couleur n’est jamais seule.** Un état porte aussi un code HTTP, un mot ou une icône.
3. **Dire ce qui manque, au même endroit que le résultat.** Un crawl partiel s’annonce en `--warning` au-dessus du tableau qu’il concerne, pas dans une aide.
4. **Une action attendue part tout de suite.** [PRODUCT.md](PRODUCT.md) liste les seules confirmations. **Annuler** y est le choix par défaut.
5. **Un choix, une liste.** Un seul menu plutôt que plusieurs sélecteurs côte à côte.
6. **Écrire court, en français, en tutoyant.** Un bouton dit ce qu’il fait. Une erreur dit quoi essayer ensuite.
7. **Rien ne bouge sous la souris.** Une ligne ignorée ou cochée reste à sa place, avec de quoi revenir en arrière. Elle part à la prochaine ouverture.

## Où vivent les choses

| Quoi | Où |
|---|---|
| Couleurs des deux thèmes, police, `--rail` | Le début de [`ui.css`](../desktop/ui.css) |
| Boutons `.primary`, `.export` et `.toolbar`, champs, tableau, badges | [`ui.css`](../desktop/ui.css) |
| Maillage, comparaison, GEO, audit technique, suivi, Google, rapports | Un `.tsx` et un `.css` du même nom dans `desktop/`, `map`, `comparison`, `geo`, `technical`, `tracking`, `google` et `report`. Les tableaux de Google sont dans [`google-table.tsx`](../desktop/google-table.tsx), la courbe du suivi dans [`curve.tsx`](../desktop/curve.tsx) |
| Onglets de l’exploration du site | [`map.tsx`](../desktop/map.tsx), les liens à ajouter dans [`links.tsx`](../desktop/links.tsx), ce que les onglets partagent dans [`map-parts.tsx`](../desktop/map-parts.tsx). Leurs styles sont dans `map.css` |
| Liste de preuves, page suivante, date d’un audit, icône d’une gravité | [`proofs.tsx`](../desktop/proofs.tsx), [`pager.tsx`](../desktop/pager.tsx), [`stamp.ts`](../desktop/stamp.ts), [`priority.ts`](../desktop/priority.ts) |
| Tri d’un site, partagé par les écrans qui l’appliquent | [`use-triage.ts`](../desktop/use-triage.ts), avec les listes de [`decisions.tsx`](../desktop/decisions.tsx), le formulaire d’un contrôle dans [`own-rule.tsx`](../desktop/own-rule.tsx) et les problèmes d’une page dans [`page-problems.tsx`](../desktop/page-problems.tsx). Leurs styles sont dans `technical.css` |
| Liste de l’historique, visites d’agents repliées | [`history.tsx`](../desktop/history.tsx), avec ses styles dans `ui.css` |
| Écran **Outils** et ses onglets, planification | [`workspace.tsx`](../desktop/workspace.tsx), [`planner.tsx`](../desktop/planner.tsx) |
| Chat et menu des modèles | [`ui.tsx`](../desktop/ui.tsx), [`model-picker.tsx`](../desktop/model-picker.tsx), [`chat-menu.css`](../desktop/chat-menu.css) |
| Échap dans un écran, saisie gardée après sa fermeture | [`use-escape.ts`](../desktop/use-escape.ts), [`use-draft.ts`](../desktop/use-draft.ts) |
| Bouton qui copie, réponse en Markdown | [`copy-action.tsx`](../desktop/copy-action.tsx), [`markdown.tsx`](../desktop/markdown.tsx) |
| Icônes | `lucide-react`, 13 à 18 px dans un contrôle, 24 px et plus pour un écran vide |
| Rapport imprimable | [`report.ts`](../src/report.ts), sur fond blanc, avec ses propres couleurs |

Les deux applications affichent cette même interface. Ce qui manque à Sillage Native est masqué avec `api.native`.

## Repères

- **Texte** de 11,5 à 13 px dans les listes et les contrôles, de 22 à 26 px pour le titre d’un écran.
- **Contraste** d’au moins 4,5:1 pour chaque couleur de texte sur `--bg`, `--surface`, `--raised`, `--hover` et `--selected`, dans les deux thèmes. Le plus faible mesuré est 4,6.
- **Rayons** de 6 à 8 px pour les champs et les lignes, 999 px pour les boutons d’action.
- **Fenêtre** de 1 370 × 865 à l’ouverture et de 1 080 × 680 au minimum. Sous 1 190 px, les colonnes se resserrent. Le chat se masque à la main.
- **Mouvement** de 150 ms sur les couleurs. Tout s’arrête avec `prefers-reduced-motion`.
- **Clavier.** Chaque action est un vrai bouton ou un vrai champ. Échap ferme un menu, une fiche ou les options. Dans un écran, il ferme les détails un par un, du dernier ouvert au premier, puis l’écran, sauf depuis un champ rempli. Le clavier revient au bouton qui a ouvert l’écran, et un formulaire de **Outils** garde ce qui y est saisi.

## À éviter

- **Une couleur écrite en dur.** Elle casse l’un des deux thèmes. Passer par une variable.
- **Un texte coupé sans recours.** Un chemin peut faire 200 caractères sans espace. Le couper avec des points de suspension et un `title`, ou le laisser aller à la ligne avec `overflow-wrap: anywhere`.
- **Un élément cliquable qui n’est pas un bouton.** Le clavier ne l’atteint pas.
- **Du HTML venu d’un site ou d’un modèle.** Un titre de page reste du texte. Voir [SECURITY.md](SECURITY.md).
- **Une bibliothèque qui ajoute ses propres balises `<style>`.** La politique de sécurité de la page les refuse. Une valeur calculée passe par une variable CSS, comme `--fraction` dans `model-picker.tsx`.
