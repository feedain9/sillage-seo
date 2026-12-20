# Sillage Native 0.5.0-beta.1 sur Mac

**Sillage Native s’installe à côté de Sillage classique 0.4.6.** La bêta permet de visiter un site à partir du HTML envoyé par le serveur, d’examiner les résultats et d’interroger le crawl. Les deux applications ont des historiques distincts.

| Besoin | Application à utiliser |
|---|---|
| Crawl du HTML initial, sitemap XML, pause et reprise | Les deux versions. Reprendre une visite dans l’application qui l’a commencée. |
| Maillage, redirections, contenus dupliqués, audit GEO, comparaison et rapports HTML | Les deux versions |
| Chat local, Codex ou Claude Code avec sélection du modèle et du niveau de réflexion | Les deux versions |
| Pages dont le contenu apparaît après exécution du JavaScript | Sillage classique |
| Rapports PDF, Search Console, GA4, PageSpeed Insights et visites planifiées | Sillage classique |

## Installer la bêta

Sur un Mac Apple Silicon (arm64) sous macOS 14.5 ou version ultérieure, télécharger `Sillage-Native-0.5.0-beta.1-arm64.dmg` depuis la [liste des versions](https://github.com/feedain9/sillage-seo/releases). Ouvrir le DMG, faire glisser **Sillage Native.app** dans **Applications**, éjecter l’image puis ouvrir **Sillage Native**. Le repère **Rust · Bêta locale** se trouve en bas de la barre latérale.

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

## Répartition du travail

- **React et Tauri** affichent l’interface dans la vue web du Mac. Les actions passent par le [pont de commandes](../desktop/native-bridge.ts).
- **Rust** gère la [file des URL](../native/src/frontier.rs), le dédoublonnage des cibles, les limites de découverte, l’[historique SQLite](../native/src/history.rs) et les [analyses du maillage](../native/src/insights.rs). Il calcule notamment les chaînes et boucles de redirection, les groupes de textes identiques et la couverture du sitemap.
- **Node.js 24**, fourni avec la bêta, exécute le [service local](../desktop/native-service.ts) dans un processus séparé. Il conserve le transport HTTP, la lecture du HTML et des sitemaps, les points de reprise, les règles du chat et les connexions aux assistants. Le [processus Rust](../native/desktop/src/service.rs) échange des messages JSON avec ce service par des tubes privés, sans ouvrir de port réseau local.

Le [transport partagé](../src/crawler.ts) vérifie les adresses publiques au moment de la résolution DNS utilisée par la connexion, limite les requêtes à l’origine du site et consulte `robots.txt`. Il espace les départs de requêtes d’au moins 500 ms et respecte un délai supérieur demandé par le site. Les [limites du crawl](performance.md#estimer-la-durée-dun-audit) s’appliquent aussi à la bêta.

## Compiler et tester

Prévoir les outils de développement Apple, Node.js 24 (à partir de 24.13) avec npm et Rust stable avec Cargo. La version Rust utilisée pour les essais est 1.98.1. À la racine du dépôt, exécuter les commandes suivantes.

```sh
npm ci
npm run test:native
npm run package:native
```

Le paquet produit contient le programme Rust, l’interface React, le service Node et leurs licences. Le script écrit l’application dans `dist/native/Sillage Native.app` et l’image disque dans `dist/Sillage-Native-0.5.0-beta.1-arm64.dmg`.

## Mesurer la parité et les performances

Exécuter `npm run benchmark:native` trois fois pour reproduire le protocole. Le [pilote de parité](../tooling/native-parity.mjs) travaille sur des données fictives et des bases temporaires. Il vérifie l’ordre des URL de la démonstration, la reprise après sept pages, la lecture croisée des bases et l’égalité des analyses. Le test de volume utilise **10 000 pages HTML et 19 999 liens** sans réseau, sans attente entre requêtes et sans interface graphique.

Les durées suivantes sont les médianes de trois exécutions consécutives du binaire final, en millisecondes.

| Opération | Node seul | Temps interne Rust | Aller-retour complet vers Rust |
|---|---:|---:|---:|
| Analyses | 5,57 | 4,08 | 53,91 |
| Archivage et indexation | 45,06 | 51,29 | 100,72 |
| Lecture de l’audit | 16,18 | 38,29 | 66,57 |

Le [chronomètre Rust](../native/src/bin/parity.rs) démarre après le décodage de la requête JSON et s’arrête à la fin de l’opération. Pour SQLite, l’ouverture de la base et les conversions de la capture font partie de l’opération. La dernière colonne inclut aussi l’encodage, le passage par les tubes et le décodage aux deux extrémités. Elle comprend déjà le temps interne Rust.

| Crawl simulé | Médiane | Étendue des trois essais |
|---|---:|---:|
| Node seul | 225,87 ms | 218 à 241 ms |
| Node avec file Rust | 366,26 ms | 363 à 368 ms |

Les 10 001 commandes de la file Rust ont demandé au total 14,92 ms de traitement interne en médiane. Le calcul des analyses est plus rapide en Rust sur ce jeu de données, mais le coût des échanges entre processus dépasse le gain mesuré. **La bêta ne démontre pas d’accélération globale du crawl.** Ces essais isolent le traitement local. La latence du site, les règles de visite et le volume des documents influencent la durée d’un audit réel.
