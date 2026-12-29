# Sillage Native 0.5.0-beta.9 sur Mac

**Sillage Native s’installe à côté de Sillage classique 0.4.7.** La bêta permet de visiter un site, avec ou sans ses scripts, d’examiner les résultats et d’interroger le crawl. Les deux applications ont des historiques distincts. Les [crawls des agents](mcp.md#retrouver-ses-crawls) rejoignent celui de Sillage Native. Sillage Native fait maintenant tout ce que fait la version classique. Elle la remplacera une fois [vérifiée par Apple](roadmap.md#distribution-et-maintenance). **Une visite mise en pause avant la bêta 4 ne peut plus être reprise.** La terminer avant la mise à jour. Les audits enregistrés restent lisibles.

| Besoin | Application à utiliser |
|---|---|
| Crawl du HTML initial, sitemap XML, pause et reprise | Les deux versions. Reprendre une visite dans l’application qui l’a commencée. |
| Maillage, redirections, contenus dupliqués, audit GEO, comparaison et rapports HTML ou PDF | Les deux versions |
| [Audit technique de 126 contrôles](audit.md), contrôle des images, CSS et JavaScript, [agents par projet](mcp.md), [serveur local ou préproduction](serveurs.md) | Sillage Native. La version classique 0.4.7 ne les propose pas encore. |
| [Réglages du crawl](crawl.md) · liste d’adresses, dossiers, paramètres à ignorer, version mobile, liens vers d’autres sites, site protégé | Sillage Native |
| Chat local, Codex ou Claude Code avec sélection du modèle et du niveau de réflexion | Les deux versions |
| Pages dont le contenu apparaît après exécution du JavaScript | Les deux versions. Sillage Native les affiche dans WebKit, la version classique dans Chromium. |
| [Mesures Google](google.md) en face de chaque URL, avec Search Console, GA4 et PageSpeed Insights | Les deux versions |
| [Tableaux](google.md#les-huit-tableaux) tirés de ces mesures, réponses des IA et indexation | Sillage Native |
| [Visites planifiées](automatisation.md) | Les deux versions. Sillage Native y reprend tous les réglages du crawl. |
| [Tri des problèmes](tri.md), contrôles créés par la personne, tickets | Sillage Native |
| [Liens internes à ajouter](maillage.md) | Sillage Native |
| [Suivi dans le temps](suivi.md), [alertes](automatisation.md#être-prévenu) des visites planifiées | Sillage Native |

## Installer la bêta

Sur un Mac Apple Silicon (arm64) sous macOS 14.5 ou version ultérieure, télécharger `Sillage-Native-0.5.0-beta.9-arm64.dmg` depuis la [liste des versions](https://github.com/feedain9/sillage-seo/releases). Ouvrir le DMG, faire glisser **Sillage Native.app** dans **Applications**, éjecter l’image puis ouvrir **Sillage Native**. Le repère **Rust · Bêta locale** se trouve en bas de la barre latérale.

Le rendu JavaScript est vérifié sur macOS 15, 26 et 27. Il n’a pas été essayé sur macOS 14.

La signature est locale et la bêta ne bénéficie pas de la notarisation Apple. Si macOS bloque l’ouverture de l’application téléchargée, la [compilation locale](#compiler-et-tester) permet de construire l’application depuis les sources.

## Essayer la démonstration sans quota IA

1. Dans **Historique**, ouvrir **Démonstration**. Le site fictif Maison Orme compte 24 URL.
2. En bas du chat, ouvrir le sélecteur puis choisir **Mode de réponse → Analyse locale** avant d’envoyer une question. Vérifier la mention **Sans IA**.
3. Saisir « Montre les 301 » et appuyer sur Entrée. Les deux résultats sont `/boutique` et `/soldes`. Ouvrir une ligne pour voir la cible de la redirection.
4. Dans **Contenus dupliqués**, retrouver `/livraison` et `/livraison-impression`. La seconde page figure aussi dans **Sitemap → Sans lien entrant**. Les deux constats proviennent du même audit.
5. Ouvrir **Outils → Audit technique**. Choisir **Liens** pour retrouver les liens vers `/lampe-iris` et leur correction.
6. Pour essayer un site réel, revenir au crawl, saisir son adresse, choisir une limite d’URL puis cliquer sur **Lancer le crawl**. Un [serveur de développement](serveurs.md) s’explore de la même façon, avec `localhost:3000`. Si la limite est atteinte, les résultats portent seulement sur la partie explorée.

### Utiliser un assistant

Codex et Claude Code utilisent les sessions de leurs logiciels respectifs sur le Mac. Dans le [menu du chat](chat.md#choisir-le-modèle-et-la-réflexion), vérifier le logiciel actif, le modèle et la réflexion avant l’envoi. Le contrôle de connexion ne génère aucune réponse.

**Entrée, la flèche d’envoi ou un clic sur une suggestion transmettent directement la demande au mode affiché.** Avec un assistant externe, la question et les compteurs du diagnostic peuvent consommer du quota. Le texte saisi est transmis intégralement, y compris les informations que l’on y colle. En cas de refus, le chat conserve la question et propose une reprise locale.

## Importer les données de Sillage classique

Dans **Sillage Native**, choisir **Historique → Importer les audits** puis confirmer avec **Importer**. L’application lit la base d’origine en lecture seule et copie les audits archivés dans sa propre base SQLite, avec les [visites planifiées](automatisation.md#reprendre-les-visites-de-sillage-classique), en pause, et le [tri](tri.md#où-il-est-enregistré) des sites que la bêta ne connaît pas encore. Après l’import, vérifier le nombre d’audits ajoutés puis ouvrir une visite depuis l’historique de la bêta.

L’import est volontaire et ponctuel. La copie exclut les réglages, les comptes et les crawls suspendus. Répéter l’import après de nouvelles visites si nécessaire. La bêta traite les audits un par un. En cas d’interruption, les copies terminées restent disponibles. Un nouvel import reconnaît les captures déjà présentes à l’identique.

Supprimer un audit importé dans la bêta retire uniquement sa copie locale. L’original reste consultable dans Sillage classique. Pour revenir à la version classique, ouvrir **Sillage.app**. Les nouvelles visites effectuées dans la bêta restent dans son historique. Pour garder une copie indépendante, ouvrir un audit puis choisir **Exporter** pour enregistrer son fichier JSON.

Dès qu’un crawl d’agent est enregistré, la bêta 5 ne peut plus ouvrir cet historique. Pour garder la possibilité d’y revenir, fermer Sillage Native et copier son dossier `~/Library/Application Support/org.sillage.native` avant la mise à jour.

## Fonctionnement du crawl

La fenêtre React envoie une commande à Tauri. Le [moteur Rust](../native/src/crawl.rs) prend en charge toute la visite sur un fil de travail séparé. L’interface lit la progression toutes les 200 ms et reçoit l’audit complet à la fin. Les pages HTML restent en mémoire le temps de l’extraction.

1. Le [client HTTP et HTTPS](../native/src/http.rs) limite les requêtes à l’origine du site. Il contrôle toutes les adresses de la réponse DNS avant de les confier à la connexion. Un site en ligne qui mène à une adresse privée est refusé. Un [serveur choisi par la personne](../native/src/server.rs) garde le réseau où il a été trouvé. Le certificat est vérifié avec le service TLS du Mac, sauf sur ce Mac même. Il ignore les proxys d’environnement et ne suit aucune redirection automatiquement.
2. Le moteur consulte [robots.txt](../native/src/robots.rs) avant toute page, y compris à la reprise. Deux départs de requêtes sont espacés d’au moins 500 ms, sauf vers un serveur de ce Mac. Une directive plus longue est respectée jusqu’à 30 s. Au-delà, le moteur interrompt la visite. Une réponse 429 ou 503 suspend les requêtes restantes et l’audit indique sa couverture partielle. Un serveur local ou privé qui redémarre est attendu 15 s, ou 5 s avant sa première réponse.
3. Le [lecteur HTML](../native/src/html.rs) extrait les titres, descriptions, H1, directives d’indexation, liens, URL canoniques, [indicateurs GEO](../native/src/html_geo.rs) et [signaux de l’audit technique](../native/src/html_technical.rs). Les groupes de textes identiques reposent sur une empreinte SHA-256 du texte normalisé, les textes proches sur une [empreinte SimHash](../native/src/similarity.rs). Les pages d’autres sites, liées ou redirigées, ne sont jamais visitées.
4. Avec l’option **Rendu JavaScript**, le moteur confie chaque page HTML en 200 à un [programme séparé](../native/render/main.swift), qui l’exécute dans WebKit sans accès au réseau. La page demande ses scripts au [moteur](../native/src/crawl_render.rs), qui leur applique les mêmes règles qu’aux pages. Le HTML obtenu remplace celui du serveur pour toute l’analyse. L’[architecture](architecture.md#rendu-javascript) détaille ce mode et ses limites.
5. Avec l’option **Images, CSS et JavaScript**, le moteur [demande une fois chaque fichier du site](../native/src/crawl_resources.rs), juste après la première page qui l’appelle. Il relève le statut, le poids et les en-têtes, sans conserver le contenu. Avec **Liens vers d’autres sites**, il [demande de même chaque adresse externe](../native/src/crawl_links.rs) et n’en garde que le statut.
6. La [file](../native/src/frontier.rs) parcourt les liens du site par profondeur avant d’ajouter les adresses du [sitemap](../native/src/sitemap.rs). Les [pages choisies](../native/src/scope.rs) dans les réglages la bornent. La taille maximale d’un document est de 2 Mio, y compris après décompression. Le lecteur XML refuse les DTD et la compression imbriquée. Il limite les index à 25 documents sur trois niveaux, avec 10 000 URL au maximum. Il borne aussi la profondeur du XML à 64 et le nombre de nœuds à 262 144.
7. Le [point de reprise](../native/src/checkpoint.rs) conserve chaque page et ses nouvelles destinations dans une transaction SQLite avant de signaler la progression. Après enregistrement dans [l’historique](../native/src/history.rs), le moteur supprime le point de reprise et calcule les [analyses du maillage](../native/src/insights.rs).

Le [service Node.js 24](../desktop/native-service.ts) fourni avec Sillage Native gère le chat, les assistants, les mesures Google, les comparaisons de visites et les rapports. Il communique avec [Tauri](../native/desktop/src/service.rs) par des tubes privés. Un rapport PDF est [imprimé par WebKit](../native/render/print.swift), sans réseau ni script. La fenêtre applique elle-même les [règles de l’audit technique](../src/technical-rules.ts) aux signaux relevés par Rust. Le [serveur MCP](mcp.md) est un programme Node distinct. Un crawl lancé par MCP ou par la CLI utilise le moteur TypeScript de Sillage classique, qui relève les mêmes signaux et [lance le même programme](../src/webkit.ts) pour exécuter les scripts. Celui d’un agent est ensuite enregistré dans la base de Sillage Native.

## Compiler et tester

Prévoir les outils de développement Apple avec Swift 6, Node.js 24 (à partir de 24.13) avec npm et Rust stable avec Cargo. La version Rust utilisée pour les essais est 1.98.1. À la racine du dépôt, exécuter les commandes suivantes.

```sh
npm ci
npm run test:native
npm run package:native
```

Le paquet produit contient le programme Rust, celui du rendu JavaScript, l’interface React, le service Node et leurs licences. Le script écrit l’application dans `dist/native/Sillage Native.app` et l’image disque dans `dist/Sillage-Native-0.5.0-beta.9-arm64.dmg`.

## Mesurer la parité et les performances

Exécuter `npm run benchmark:native` plusieurs fois sur le même Mac. Le [pilote de parité](../tooling/native-parity.mjs) utilise des données fictives et des bases temporaires. Il compare deux visites de la démonstration et les signaux d’une [quarantaine de documents difficiles](../tests/fixtures/technical.json), vérifie la lecture croisée des historiques et reprend après sept pages dans les deux sens entre les moteurs Node et Rust, avec et sans contrôle des fichiers. Il rejoue aussi 90 visites de serveurs locaux, privés et publics, y compris en panne ou fermés, et 128 visites aux [réglages](crawl.md) variés. Il lit ensuite un site dont les liens viennent de ses scripts. Les deux moteurs le lisent dans WebKit et une visite suspendue par l’un est finie par l’autre. Les visites planifiées suivent les mêmes étapes des deux côtés, et leurs échéances tombent à la même heure dans cinq fuseaux, changements d’heure compris. Le banc de volume compare chaque page, les 19 999 liens et les résultats des analyses.

Les deux lecteurs HTML, parse5 et html5ever, suivent la même norme à des versions différentes. Sur des balises très mal formées, ils peuvent diverger. C’est le cas d’un `template` non fermé dans un tableau ou d’une balise inattendue dans un `select`.

### Durée du crawl simulé de 10 000 pages

Les mesures du 26 décembre 2026 utilisent Node 24.24.0 sur Mac Apple Silicon. Le même arbre de pages HTML est généré en mémoire dans chaque langage. Le chronomètre inclut la production des réponses, la lecture HTML, le calcul des empreintes, les signaux GEO, les relevés de l’audit technique et la gestion des URL. Le banc désactive le réseau, les attentes, l’affichage et les écritures de reprise. Il utilise un exécutable de test séparé pour comparer le résultat Rust à la référence Node.

Les essais des deux bêtas alternent. Le Mac effectuait d’autres travaux pendant la mesure, ce qui ne peut qu’allonger une durée. Le tableau retient donc le meilleur de quatorze essais par version. La bêta 3 y retrouve ses valeurs du 20 décembre à environ 5 % près.

| Moteur | Bêta 3 | Bêta 4 |
|---|---:|---:|
| Node de Sillage classique | 229 ms | 293 ms |
| Node avec file Rust, architecture de la bêta 2 | 357 ms | 418 ms |
| Rust, retour du résultat au pilote inclus | **105 ms** | **181 ms** |
| Dont le traitement interne Rust | 77 ms | 124 ms |

Dans la bêta 4, le moteur Rust demande **38 %** de temps en moins que Node seul et **57 %** de moins que la file hybride. Les relevés de l’audit technique lui coûtent 76 ms pour 10 000 pages, soit moins d’un centième de milliseconde par page. L’audit enregistré passe de 7,0 à 15,1 Mo pour ces 10 000 petites pages, et de 3,6 à 4,6 Mo pour 1 000 pages de taille courante.

La bêta 5 garde ces durées. En alternant six essais de chaque version, l’écart est de 4 ms pour Node et de 7 ms pour le traitement interne Rust, sur 10 000 pages.

La bêta 6 ne modifie aucun des deux moteurs de crawl. Pour montrer les visites des agents, la fenêtre relit la liste de l’historique toutes les 5 secondes. Sur une base fictive de 50 audits et 762 Mo, cette lecture prend 0,2 ms, et 3,4 ms au pire sur 30 essais.

La bêta 7 garde les durées d’une visite sans rendu. En alternant dix essais de chaque version, l’écart est de 0,5 ms pour Node et de 6 ms pour le traitement interne Rust, sur 10 000 pages.

### Durée du rendu JavaScript

Une page rendue demande environ une demi-seconde de plus, dont 400 ms pour s’assurer qu’elle a fini. Chromium va au bout de ces 400 ms, puis recommence si des données sont arrivées entre-temps. Le démarrage de WebKit ajoute une seconde ou deux par visite. Ces médianes portent sur 20 rendus par page, au plus calme de trois passages, le 28 décembre 2026, avec des réponses immédiates. Les attentes entre requêtes s’y ajoutent sur un site en ligne.

| Page | WebKit, Sillage Native | Chromium, Sillage classique |
|---|---:|---:|
| Sans script | 0,48 s | 0,48 s |
| Deux modules, puis des données JSON | 0,50 s | 0,88 s |

**Un site réel conserve son rythme de visite.** La durée dépend notamment des attentes entre requêtes, de la latence, de la taille des pages et des écritures SQLite. Ces pourcentages mesurent le traitement hors réseau de ce jeu de données. Ils ne prédisent pas le temps gagné sur un site en production.

### Analyse et historique

Les autres opérations sont chronométrées séparément sur le même audit de la bêta 4, avec la même règle du meilleur essai. Les durées incluent l’ouverture des bases pour SQLite. La dernière colonne inclut aussi le passage de la capture par les tubes JSON du banc d’essai, utilisés pour vérifier la parité entre les langages. La fenêtre Tauri appelle directement les fonctions Rust d’analyse et d’archivage.

| Opération | Node seul | Temps interne Rust | Aller-retour du pilote vers Rust |
|---|---:|---:|---:|
| Analyses | 7 ms | 4 ms | 117 ms |
| Archivage et indexation | 66 ms | 79 ms | 172 ms |
| Lecture de l’audit | 30 ms | 88 ms | 140 ms |

Le calcul des analyses est plus rapide en Rust. L’archivage et la lecture restent plus rapides en Node.

Les 126 contrôles de l’audit sont calculés en TypeScript, dans la fenêtre comme dans le serveur MCP. Sur 10 000 pages de 250 mots, dont 150 communs à toutes, ils demandent **0,6 s** au meilleur essai. La recherche des textes proches en occupe un peu plus de la moitié.
