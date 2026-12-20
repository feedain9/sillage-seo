# Sillage Native 0.5.0-beta.3 sur Mac

**Sillage Native s’installe à côté de Sillage classique 0.4.6.** La bêta permet de visiter un site à partir du HTML envoyé par le serveur, d’examiner les résultats et d’interroger le crawl. Les deux applications ont des historiques distincts. La bêta 3 peut reprendre une visite mise en pause dans la bêta 2.

| Besoin | Application à utiliser |
|---|---|
| Crawl du HTML initial, sitemap XML, pause et reprise | Les deux versions. Reprendre une visite dans l’application qui l’a commencée. |
| Maillage, redirections, contenus dupliqués, audit GEO, comparaison et rapports HTML | Les deux versions |
| Chat local, Codex ou Claude Code avec sélection du modèle et du niveau de réflexion | Les deux versions |
| Pages dont le contenu apparaît après exécution du JavaScript | Sillage classique |
| Rapports PDF, Search Console, GA4, PageSpeed Insights et visites planifiées | Sillage classique |

## Installer la bêta

Sur un Mac Apple Silicon (arm64) sous macOS 14.5 ou version ultérieure, télécharger `Sillage-Native-0.5.0-beta.3-arm64.dmg` depuis la [liste des versions](https://github.com/feedain9/sillage-seo/releases). Ouvrir le DMG, faire glisser **Sillage Native.app** dans **Applications**, éjecter l’image puis ouvrir **Sillage Native**. Le repère **Rust · Bêta locale** se trouve en bas de la barre latérale.

La signature est locale et la bêta ne bénéficie pas de la notarisation Apple. Si macOS bloque l’ouverture de l’application téléchargée, la [compilation locale](#compiler-et-tester) permet de construire l’application depuis les sources.

## Essayer la démonstration sans quota IA

1. Dans **Historique**, ouvrir **Démonstration**. Le site fictif Maison Orme compte 24 URL.
2. En bas du chat, ouvrir le sélecteur puis choisir **Mode de réponse → Analyse locale** avant d’envoyer une question. Vérifier la mention **Sans IA**.
3. Saisir « Montre les 301 » et appuyer sur Entrée. Les deux résultats sont `/boutique` et `/soldes`. Ouvrir une ligne pour voir la cible de la redirection.
4. Dans **Contenus dupliqués**, retrouver `/livraison` et `/livraison-impression`. La seconde page figure aussi dans **Sitemap → Sans lien entrant**. Les deux constats proviennent du même audit.
5. Pour essayer un site réel, revenir au crawl, saisir son adresse publique, choisir une limite d’URL puis cliquer sur **Lancer le crawl**. Si la limite est atteinte, les résultats portent seulement sur la partie explorée.

### Utiliser un assistant

Codex et Claude Code utilisent les sessions de leurs logiciels respectifs sur le Mac. Dans le [menu du chat](chat.md#choisir-le-modèle-et-la-réflexion), vérifier le logiciel actif, le modèle et la réflexion avant l’envoi. Le contrôle de connexion ne génère aucune réponse.

**Entrée, la flèche d’envoi ou un clic sur une suggestion transmettent directement la demande au mode affiché.** Avec un assistant externe, la question et les compteurs du diagnostic peuvent consommer du quota. Le texte saisi est transmis intégralement, y compris les informations que l’on y colle. En cas de refus, le chat conserve la question et propose une reprise locale.

## Importer les audits de Sillage classique

Dans **Sillage Native**, choisir **Historique → Importer les audits** puis confirmer avec **Importer**. L’application lit la base d’origine en lecture seule et copie les audits archivés dans sa propre base SQLite. Après l’import, vérifier le nombre d’audits ajoutés puis ouvrir une visite depuis l’historique de la bêta.

L’import est volontaire et ponctuel. La copie exclut les réglages, les comptes, les planifications et les visites en pause. Répéter l’import après de nouvelles visites si nécessaire. La bêta traite les audits un par un. En cas d’interruption, les copies terminées restent disponibles. Un nouvel import reconnaît les captures déjà présentes à l’identique.

Supprimer un audit importé dans la bêta retire uniquement sa copie locale. L’original reste consultable dans Sillage classique. Pour revenir à la version classique, ouvrir **Sillage.app**. Les nouvelles visites effectuées dans la bêta restent dans son historique. Pour garder une copie indépendante, ouvrir un audit puis choisir **Exporter** pour enregistrer son fichier JSON.

## Fonctionnement du crawl

La fenêtre React envoie une commande à Tauri. Le [moteur Rust](../native/src/crawl.rs) prend en charge toute la visite sur un fil de travail séparé. L’interface lit la progression toutes les 200 ms et reçoit l’audit complet à la fin. Les pages HTML restent en mémoire le temps de l’extraction.

1. Le [client HTTP et HTTPS](../native/src/http.rs) limite les requêtes à l’origine du site. Il contrôle toutes les adresses de la réponse DNS avant de les confier à la connexion, refuse les adresses privées et vérifie le certificat avec le service TLS du Mac. Il ignore les proxys d’environnement et ne suit aucune redirection automatiquement.
2. Le moteur consulte [robots.txt](../native/src/robots.rs) avant toute page, y compris à la reprise. Deux départs de requêtes sont espacés d’au moins 500 ms. Une directive plus longue est respectée jusqu’à 30 s. Au-delà, le moteur interrompt la visite. Une réponse 429 ou 503 suspend les requêtes restantes et l’audit indique sa couverture partielle.
3. Le [lecteur HTML](../native/src/html.rs) extrait les titres, descriptions, H1, directives d’indexation, liens, URL canoniques et [indicateurs GEO](../native/src/html_geo.rs). Les groupes de textes identiques reposent sur une empreinte SHA-256 du texte normalisé. Les liens externes et les cibles de redirection hors origine ne sont jamais visités.
4. La [file](../native/src/frontier.rs) parcourt les liens du site par profondeur avant d’ajouter les adresses du [sitemap](../native/src/sitemap.rs). La taille maximale d’un document est de 2 Mio, y compris après décompression. Le lecteur XML refuse les DTD et la compression imbriquée. Il limite les index à 25 documents sur trois niveaux, avec 10 000 URL au maximum. Il borne aussi la profondeur du XML à 64 et le nombre de nœuds à 262 144.
5. Le [point de reprise](../native/src/checkpoint.rs) conserve chaque page et ses nouvelles destinations dans une transaction SQLite avant de signaler la progression. Après enregistrement dans [l’historique](../native/src/history.rs), le moteur supprime le point de reprise et calcule les [analyses du maillage](../native/src/insights.rs).

Le [service Node.js 24](../desktop/native-service.ts) fourni avec Sillage Native gère le chat, les assistants, les comparaisons de visites et les rapports. Il communique avec [Tauri](../native/desktop/src/service.rs) par des tubes privés. Le [serveur MCP](mcp.md) est un programme Node distinct. Un crawl lancé par MCP ou par la CLI utilise encore le moteur TypeScript de Sillage classique.

## Compiler et tester

Prévoir les outils de développement Apple, Node.js 24 (à partir de 24.13) avec npm et Rust stable avec Cargo. La version Rust utilisée pour les essais est 1.98.1. À la racine du dépôt, exécuter les commandes suivantes.

```sh
npm ci
npm run test:native
npm run package:native
```

Le paquet produit contient le programme Rust, l’interface React, le service Node et leurs licences. Le script écrit l’application dans `dist/native/Sillage Native.app` et l’image disque dans `dist/Sillage-Native-0.5.0-beta.3-arm64.dmg`.

## Mesurer la parité et les performances

Exécuter `npm run benchmark:native` cinq fois sur le même Mac. Le [pilote de parité](../tooling/native-parity.mjs) utilise des données fictives et des bases temporaires. Il compare deux visites de la démonstration, vérifie la lecture croisée des historiques et reprend après sept pages dans les deux sens entre les moteurs Node et Rust. Le banc de volume compare chaque page, les 19 999 liens et les résultats des analyses.

### Durée du crawl simulé de 10 000 pages

Les mesures du 20 décembre 2026 utilisent Node 24.24.0 sur Mac Apple Silicon. Le même arbre de pages HTML est généré en mémoire dans chaque langage. Le chronomètre inclut la production des réponses, la lecture HTML, le calcul des empreintes, les signaux GEO et la gestion des URL. Le banc désactive le réseau, les attentes, l’affichage et les écritures de reprise. Il utilise un exécutable de test séparé pour comparer le résultat Rust à la référence Node.

| Moteur | Médiane des cinq essais | Minimum à maximum |
|---|---:|---:|
| Node de Sillage classique | 244,22 ms | 230,34 à 506,34 ms |
| Node avec file Rust, architecture de la bêta 2 | 393,65 ms | 356,00 à 942,67 ms |
| Rust de la bêta 3, retour du résultat au pilote inclus | **120,58 ms** | 111,06 à 238,72 ms |
| Dont le traitement interne Rust | 84,34 ms | 80,73 à 164,99 ms |

La durée médiane du test complet baisse de **69 %** par rapport à la file hybride et de **51 %** par rapport à Node seul. Dans la bêta 2, le pilote échange 10 001 commandes avec la file Rust. Dans la bêta 3, il transmet une commande et récupère la capture en une fois. Le temps interne est déjà compris dans la ligne précédente.

**Un site réel conserve son rythme de visite.** La durée dépend notamment des attentes entre requêtes, de la latence, de la taille des pages et des écritures SQLite. Ces pourcentages mesurent le traitement hors réseau de ce jeu de données. Ils ne prédisent pas le temps gagné sur un site en production.

### Analyse et historique

Les autres opérations sont chronométrées séparément sur le même audit. Les médianes incluent l’ouverture des bases pour SQLite. La dernière colonne inclut aussi le passage de la capture par les tubes JSON du banc d’essai, utilisés pour vérifier la parité entre les langages. La fenêtre Tauri appelle directement les fonctions Rust d’analyse et d’archivage.

| Opération | Node seul | Temps interne Rust | Aller-retour du pilote vers Rust |
|---|---:|---:|---:|
| Analyses | 11,18 ms | 5,51 ms | 70,10 ms |
| Archivage et indexation | 71,49 ms | 98,67 ms | 165,10 ms |
| Lecture de l’audit | 31,14 ms | 61,18 ms | 96,10 ms |

Sur ces cinq essais, le calcul des analyses est plus rapide en Rust. L’archivage et la lecture restent plus rapides en Node.
