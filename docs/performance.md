# Capacité et reprise dans Sillage 0.4

**Prévoir au moins 1 h 23 min 20 s pour 10 000 requêtes de page sur un site réel** avec la cadence par défaut, après prise en compte de la lecture initiale de `robots.txt`. Ce minimum suppose des réponses rapides, un HTML simple et aucune requête supplémentaire. Les mesures locales ci-dessous isolent le coût de traitement et d’écriture sur disque.

## Estimer la durée d’un audit

Le [moteur](../src/crawler.ts) exécute les requêtes en série. Il espace leurs départs d’au moins 500 ms, sauf vers un serveur de ce Mac, et respecte un `Crawl-delay` plus long. Si le site demande plus de 30 s entre deux requêtes, le moteur s’arrête. Pour une estimation, multiplier le nombre de requêtes par le plus grand de ces deux temps, l’intervalle imposé et le temps moyen de réponse et de traitement. La durée réelle varie selon les pages.

| Départs espacés en moyenne de | 1 000 requêtes de page | 10 000 requêtes de page |
|---|---:|---:|
| 500 ms | 8 min 20 s | 1 h 23 min 20 s |
| 1 s | 16 min 40 s | 2 h 46 min 40 s |
| 2 s | 33 min 20 s | 5 h 33 min 20 s |

Ces ordres de grandeur supposent une requête par page et une lecture initiale des règles. Les URL interdites par le site figurent dans les résultats sans demande de page. Les fichiers XML, les redirections et les ressources JavaScript peuvent augmenter le nombre de requêtes. Deux lectures de scripts supplémentaires pour chacune des 10 000 pages portent déjà le minimum à environ 4 h 10. Le [rendu lui-même](native.md#durée-du-rendu-javascript) demande une demi-seconde par page, davantage si ses scripts sont longs.

## Mesure reproductible hors ligne

Depuis la racine du dépôt, après installation des dépendances, lancer trois fois la même commande.

```sh
for i in 1 2 3; do node tooling/benchmark.mjs; done
```

Le [script de mesure](../tooling/benchmark.mjs) génère en mémoire un arbre binaire de pages HTML courtes. Chaque page contient un titre, un H1, un paragraphe, un lien vers l’accueil et au plus deux liens enfants. Le moteur utilise son véritable parseur, calcule les empreintes du texte et valide chaque page dans une base de reprise SQLite. Le test arrête le crawl à mi-parcours, ferme la base puis reprend la file. Il vérifie l’absence de revisite, le nombre de pages et de liens, puis l’identité des données après archivage et relecture. Les fichiers temporaires sont supprimés à la fin.

Les mesures suivantes proviennent de trois processus Node.js 24.24.0, chacun traitant successivement les deux volumes sur un Mac Apple M4 de 24 Gio sous macOS 27.3. Les durées sont des médianes par ligne, arrondies à la milliseconde.

| Étape | 1 000 pages, 1 999 liens | 10 000 pages, 19 999 liens |
|---|---:|---:|
| Collecte jusqu’à la pause | 202 ms | 615 ms |
| Reprise et seconde moitié | 135 ms | 428 ms |
| Collecte complète avec reprise | 337 ms | 1 043 ms |
| Archivage et indexation des liens | 6 ms | 58 ms |
| Relecture après réouverture | 3 ms | 25 ms |
| Graphe et analyses | 2 ms | 15 ms |
| **Total du début de la collecte à la fin des analyses** | **352 ms** | **1 129 ms** |
| Étendue des trois totaux | 192 à 448 ms | 1 008 à 1 860 ms |
| Pic médian de mémoire résidente du processus | 129 Mio | 240 Mio |
| Fichier de reprise après fermeture | 880 640 octets | 8 617 984 octets |
| Fichier d’historique après fermeture | 1 028 096 octets | 10 219 520 octets |

Le total inclut les ouvertures et fermetures de bases et certains contrôles intermédiaires. Les médianes sont indépendantes et ne s’additionnent donc pas nécessairement. Le pic mémoire est le maximum du processus depuis son démarrage, incluant la série précédente pour le second volume. Les tailles sur disque sont relevées hors journaux temporaires.

Ce test n’inclut ni réseau, ni temporisation de politesse, ni rendu JavaScript, ni sitemap, ni affichage Electron. Les réponses synthétiques sont toutes en 200 et le graphe est peu dense. De grands documents, des menus contenant des centaines de liens et des URL longues augmentent fortement les coûts. Le temps local de 1,129 s ne prédit pas la durée d’un audit sur Internet.

## Courbe du suivi

La courbe du [suivi](suivi.md) relit chaque audit enregistré et refait les 126 contrôles. Elle commence par les deux audits comparés, puis se complète par lots de dix. Mesures du 29 décembre 2026 sur le même Mac M4, avec des audits fictifs.

| Pages par audit | Lecture | Contrôles |
|---:|---:|---:|
| 100 | 1 ms | 8 ms |
| 1 000 | 7 ms | 37 ms |
| 5 000 | 31 ms | 105 ms |
| 10 000 | 58 ms | 160 ms |

| 180 audits de 1 000 pages, 653 Mio | Sillage classique | Sillage Native |
|---|---:|---:|
| Première valeur | 0,1 à 0,3 s | 1,6 à 2,4 s |
| Courbe entière | 4,5 s | 9,0 s |

Sillage Native confie chaque lot à un processus Node et en lance trois à la fois. Un par un, la courbe demandait 14,3 s. Au-delà de 2 000 pages par audit, les lots se suivent, pour ménager la mémoire. Les mesures se gardent jusqu’à la fermeture de l’application, sans copie sur le disque. Une règle modifiée s’applique donc aussi aux anciens audits.

## Liens à ajouter

Les [liens à ajouter](maillage.md) se calculent à l’ouverture de leur écran, puis restent en mémoire. Mesures du 29 décembre 2026 sur le même Mac M4, dans Node. WebKit, le moteur de Sillage Native, ne demande pas plus de temps.

| Audit | Durée | Pages à relier |
|---|---:|---:|
| 227 pages de documentation, 860 mots chacune | 0,04 à 0,05 s | 59 |
| 1 154 pages de documentation, 400 mots chacune | 0,10 à 0,12 s | 311 |
| 10 000 pages fictives, 400 mots chacune | 1,2 à 1,5 s | 9 458 |

Les mots gardés pèsent quatre octets chacun. Ils ajoutent 1,6 Ko par page au deuxième audit, soit les deux cinquièmes de son poids.

## Tauri et Rust sur Mac

Le [banc d’essai](../experiments/shells/README.md) compile la même interface React pour deux fenêtres minimales. Elles ouvrent la démonstration de 24 URL avec des données en mémoire. Le test démarre un processus, attend le tableau et deux cycles d’affichage, puis ferme la fenêtre. Chaque moteur bénéficie d’un lancement de préchauffage avant les cinq mesures alternées.

Tauri utilise [WKWebView fourni par macOS](https://v2.tauri.app/reference/webview-versions/). Electron livre sa copie de Chromium. Ce choix explique une grande partie de la différence de taille. Le test exclut l’installateur, le moteur de crawl, les connecteurs et l’impression. Il ne permet de déduire ni l’empreinte mémoire d’une version complète, ni le temps gagné sur un crawl.

Sur le Mac M4 de 24 Gio sous macOS 27.3, les prototypes avec l’interface Markdown occupent environ **14,1 Mo pour Tauri 2.11.5 et 265,7 Mo pour Electron 45.8.2**, en taille logique hors liens symboliques. Ce sont les tailles des deux prototypes seuls. Le DMG compressé de Sillage contient d’autres composants.

Pour donner un point de comparaison avec l’application complète, sur ce même Mac, cinq lancements de Sillage 0.4.5 sous Playwright avec des profils vierges et des assistants simulés ont donné une médiane de 564 ms entre le lancement et l’apparition des 24 lignes et des commandes actives. Deux secondes plus tard, la somme des empreintes physiques des quatre processus déclarés par Electron atteignait 202 Mio en médiane selon l’outil macOS `footprint`. Ce protocole est distinct de celui des fenêtres minimales. Mesurer aussi les processus WebKit serait nécessaire pour comparer la mémoire.

### État de la migration

Les mesures des prototypes ci-dessus sont historiques. La [bêta installable de Sillage Native](native.md) inclut désormais un moteur de crawl Rust et le service Node.js des assistants. Son [banc d’essai](native.md#mesurer-la-parité-et-les-performances) mesure séparément le crawl simulé, l’analyse et le stockage.

### Contrôles pour les prochaines étapes

1. **Mesurer sur un audit de 10 000 URL.** Comparer le délai d’ouverture, le coût de transfert d’une capture entière vers l’interface et la mémoire de tous les processus, y compris les processus de rendu. Essayer de retourner uniquement les lignes visibles et les compteurs. Mesurer aussi la relecture du même audit pour plusieurs questions.
2. **Conserver le contrat de l’interface.** Le [pont Tauri](../desktop/native-bridge.ts) et le [contrat React](../desktop/bridge.ts) partagent les mêmes fonctions de consultation. Maintenir les contrôles de lecture croisée des historiques Rust et Node. Mesurer aussi le coût du processus Node pendant le chat.
3. **Vérifier la parité avant de changer de moteur.** Les deux applications impriment le même rapport, avec [Chromium](../desktop/print.ts) ou [WebKit](../native/render/print.swift). WebKit prend moins d’une seconde pour 500 URL, soit 125 pages. Le [banc de parité](native.md#mesurer-la-parité-et-les-performances) compare aussi les visites planifiées.

Sillage 0.4.6 conserve Electron. La cadence minimale de 500 ms entre deux départs de requête reste la même dans les deux architectures.

## Plafonds et couverture partielle

| Ressource | Comportement en 0.4 |
|---|---|
| URL | 1 à 10 000 par audit. Les redirections suivies et les URL exclues utilisent aussi une place dans la file. Une URL supplémentaire écartée produit le motif `limit`. |
| Réponse | 12 s par requête, 60 s sur un serveur de ce Mac, et 2 Mio de corps traité. Les erreurs de lecture et les problèmes de certificat sont signalés par `fetch` et `tls`. Un échec de vérification TLS sur `robots.txt` interrompt l’opération. |
| Serveur | Les réponses 429 et 503 arrêtent la collecte avec `rate-limit` ou `unavailable`. Des règles inaccessibles ou une attente exigée trop longue empêchent la visite. Un [serveur local ou privé](serveurs.md) qui cesse de répondre est attendu 15 s, puis la visite s’arrête et peut reprendre. |
| Liens | 1 000 liens internes distincts par page, motif `links`. Pour l’ensemble du crawl, 100 fois la limite d’URL choisie, avec un minimum de 10 000 liens et un maximum de 100 000, motif `link-budget`. Une liste écourtée porte `linksTruncated: true`. |
| Métadonnées | Au plus 50 H1 par page, motif `headings`. Titre, description et chaque H1 sont limités à 2 048 unités UTF-16. Les adresses de plus de 4 096 caractères sont écartées. |
| Liens vers d’autres sites | Sur demande, 500 par crawl. Six sites à la fois, une requête à la fois et 500 ms au moins entre deux pour chacun, 12 s d’attente, cinq redirections. Un site muet n’est plus demandé. Les liens restants gardent un état inconnu. Un domaine introuvable ajoute une demande au site exploré, pour vérifier la connexion. |
| Données de page | 64 Mio au total pour les fiches sérialisées en JSON UTF-8. La fiche qui dépasserait cette limite est écartée et le crawl s’arrête avec `storage-budget`. Le DOM en cours, les index, le sitemap et l’interface occupent de la mémoire supplémentaire. |
| Mots du texte | 2 000 par page, sans les mots courants, et 16 Mio par audit, en plus des 64. Au-delà, les pages suivantes n’en gardent plus et l’écran des [liens à ajouter](maillage.md#ce-qui-reste-inconnu) les compte. Le crawl continue. |
| JavaScript | 24 s, 12 fichiers et 8 Mio par page au maximum. Un [serveur local ou privé](serveurs.md#applications-en-javascript) dispose de 60 s, 2 000 fichiers, 128 Mio et 16 Mio par fichier. Les moteurs [TypeScript](../src/crawler.ts) et [Rust](../native/src/crawl_render.rs) fixent les mêmes limites. Un échec produit le motif `render`. |
| Sitemap | Après le parcours naturel, jusqu’à 25 documents et 10 000 adresses déclarées. Le même budget de pages s’applique aux nouvelles URL. Voir les [limites du lecteur XML](sitemaps.md). |

Un crawl partiel conserve les observations disponibles. `truncated` et `reasons` indiquent les causes de couverture incomplète. Une URL jamais visitée a un état inconnu. Pour comparer deux audits, conserver si possible les mêmes limites et les mêmes réglages. Vérifier la couverture avant de conclure à la disparition d’un lien cassé.

## Ce que conserve la reprise

Le [point de reprise](../src/checkpoint.ts) contient les paramètres, la file ordonnée, les fiches déjà collectées, les motifs de couverture et le relevé du sitemap quand sa lecture est terminée. Chaque page et ses nouvelles destinations sont écrites dans une même transaction SQLite avant l’annonce de la progression. Le texte complet et le HTML ne sont pas stockés. Les URL, leurs paramètres et les métadonnées peuvent contenir des informations confidentielles.

- Après une suspension ou un arrêt brutal, la reprise vérifie l’URL initiale, la limite, le sitemap, le mode JavaScript, les [autres réglages](crawl.md) et la version des règles. Pour un site protégé, elle redemande l’identifiant. Elle contrôle l’origine des destinations enregistrées et relit `robots.txt` avant de poursuivre les requêtes.
- Une page interrompue avant sa validation peut être redemandée. Les pages déjà validées conservent leurs données initiales. Une reprise effectuée beaucoup plus tard peut donc combiner différents états du site.
- Quand la lecture du sitemap est interrompue avant validation, le document peut être relu. Une fois la liste enregistrée avec les nouvelles destinations, les pages restantes reprennent sans nouvelle lecture du XML.
- Un arrêt sur une limite ou sur une réponse 429 ou 503 fournit un résultat partiel. Pour poursuivre avec un autre budget ou après rétablissement du serveur, lancer un nouvel audit.
- L’application retire le fichier de reprise après archivage réussi. Ne pas supprimer séparément ses fichiers SQLite annexes pendant une opération.

Pour vérifier hors ligne le comportement après interruption, y compris l’arrêt immédiat d’un processus enfant, lancer `node --test tests/checkpoint.test.ts tests/crawler.test.ts`.
