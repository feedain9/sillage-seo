# Interface de Sillage

Sillage reprend les tons chauds et la hiérarchie visuelle décrits dans [l’analyse du système de design de Cursor par GetDesignMD](https://getdesignmd.org/design/cursor). Le menu des modèles s’inspire de ParaDev. Les contrôles et les libellés correspondent aux fonctions du crawler.

## Couleurs et lisibilité

Les [variables CSS](../desktop/ui.css) sont communes au crawl, aux outils, à la comparaison, au maillage et au chat. Le thème sombre est activé au premier démarrage. Le bouton soleil ou lune enregistre la préférence sous `sillage.theme`. Les documents imprimables gardent un fond blanc.

| Rôle | Variable | Sombre | Clair |
|---|---|---|---|
| Plan de travail | `--bg` | `#141211` | `#f2f1ed` |
| Panneaux | `--surface` | `#191716` | `#ebeae5` |
| Menu | `--raised` | `#1e1d1b` | `#e6e5e0` |
| Texte | `--ink` | `#eae8e6` | `#26251e` |
| Accent et curseur | `--accent` | `#e07a51` | `#a93600` |

La police système du Mac assure la lecture des tableaux. Les nombres utilisent des chiffres tabulaires. La sélection conserve un repère de forme, comme la coche du modèle actif. Une couleur de statut s’accompagne d’un code HTTP, d’un libellé ou d’une icône.

## Vérification d’une modification

Ouvrir la démonstration à 1 080 × 680 puis à 1 370 × 865 dans les deux thèmes. Contrôler les chemins longs, les libellés français, le défilement et l’accès au champ de question. Vérifier la [navigation dans le menu](chat.md#choisir-le-modèle-et-la-réflexion) avec la souris, Tab, les flèches, Entrée et Échap. Les tests de sessions utilisent des logiciels simulés et des profils temporaires.
