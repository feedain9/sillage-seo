# Sillage

**Sillage 0.4.7 est un crawler SEO open source pour Mac Apple Silicon.** Explorez un site public, interrogez les données en français et retrouvez les pages qui justifient chaque diagnostic. Programmez une nouvelle visite pour vérifier les corrections. Sillage peut utiliser la session de Codex ou de Claude Code déjà ouverte sur le Mac. Le moteur, les rapports et la démonstration fonctionnent sans compte.

[**Télécharger la version Mac et les sources**](https://github.com/feedain9/sillage-seo/releases/latest) · [Vérifications GitHub Actions](https://github.com/feedain9/sillage-seo/actions/workflows/ci.yml)

**Essayer [Sillage Native 0.5.0-beta.9](https://github.com/feedain9/sillage-seo/releases/tag/v0.5.0-beta.9)** sur Mac Apple Silicon. Elle fait tout ce que fait la version classique. Elle ajoute un [audit technique de 126 contrôles](docs/audit.md) que l’on [trie](docs/tri.md), le [suivi d’un site dans le temps](docs/suivi.md) et les [liens internes à ajouter](docs/maillage.md). Elle explore aussi un [serveur local ou une préproduction](docs/serveurs.md) et s’installe en une commande dans [Codex, Claude Code et Paradev](docs/mcp.md), pour tous les projets. Le crawl HTML de la fenêtre Tauri tourne en Rust, de la première requête HTTPS à l’enregistrement de l’audit. Le chat, les rapports et le serveur MCP utilisent le service Node.js fourni. Elle peut cohabiter avec Sillage classique et importer une copie de ses audits. Consulter le [guide de la bêta et les mesures sur 10 000 URL](docs/native.md).

Le DMG est une version de test signée localement, sans notarisation Apple. macOS peut bloquer son ouverture après téléchargement. La [compilation locale](#démarrer-depuis-le-dépôt) est disponible. Terminez les visites suspendues avec leur version d’origine avant la mise à jour. Les audits archivés sont conservés.

[Démarrer](#démarrer-depuis-le-dépôt) · [Analyse produit](docs/produit.md) · [Architecture et confidentialité](docs/architecture.md) · [Mesures](docs/performance.md) · [Feuille de route](docs/roadmap.md) · [Contribuer](CONTRIBUTING.md)

![La fiche collection au centre du maillage, avec sa source et six liens sortants dont une erreur 404](docs/maillage.png)

## Essayer en une minute

Ouvrir **Sillage** et choisir **Démonstration**. Pour un essai sans appel à un modèle, choisir **Mode de réponse → Analyse locale** dans le menu du chat. Le bouton soleil ou lune en haut à droite permet de passer du thème sombre au thème clair. Le Mac mémorise ce choix. Les deux visites fictives du même site comportent chacune 24 URL et fonctionnent sans connexion.

1. Choisir **Maillage**, puis `/collection`. Sélectionner la cible rouge `/lampe-iris` pour voir les deux pages qui pointent vers elle. **Inspecter la page** ouvre sa fiche.
2. Ouvrir **Chaînes et boucles**. La première chaîne passe par `/boutique` avant d’arriver sur `/collection`. La boucle relie `/soldes` à `/promotions`.
3. Ouvrir **Sitemap → Sans lien entrant**. La page `/livraison-impression` a été découverte dans le XML. **Contenus dupliqués** permet de vérifier que son texte est identique à celui de `/livraison`.
4. Revenir au crawl et choisir **Quels liens vers des 404 sont nouveaux ?** dans le chat. Ouvrir **Voir la comparaison**. Les pages `/collection` et `/luminaires` pointent vers `/lampe-iris`, passée de 200 à 404. Il y a deux liens à corriger et une seule destination.
5. Cliquer sur **Tout voir**. La démo compte deux liens nouveaux, deux persistants et deux résolus. Passer le seuil de 0 à 2 pour voir le contrôle réussir. **Enregistrer la règle** crée un JSON réutilisable dans la fenêtre ou en ligne de commande.

## Les outils de la version 0.4

Ouvrir **Outils** en haut de la fenêtre. La démonstration permet de tester les diagnostics, le tableau Google et les exports sur des données fictives. Pour essayer le chat, saisir **Quelles pages 200 sans description à plus de 1 clic ?**. Les résultats sont `/assises` et `/banc-aube`.

| Objectif | Parcours |
|---|---|
| Interroger les données | [Chat, Codex et Claude Code](docs/chat.md) · combiner un statut, une profondeur et des défauts SEO. Demander une explication avec la session de son choix. |
| Trouver les problèmes techniques | [Audit technique](docs/audit.md) · 126 contrôles classés par gravité, avec les URL en preuve et la correction. Disponible dans Sillage Native 0.5.0-beta.9. |
| Trier ces problèmes | [Tri](docs/tri.md) · écarter un constat, une page ou un contrôle, cocher une correction que le crawl suivant confirme, la copier en ticket et créer ses propres contrôles. Demande Sillage Native. |
| Trouver les liens à ajouter | [Maillage](docs/maillage.md) · les pages qui en citent une autre sans la lier, et celles que Google affiche beaucoup alors que le site les relie peu. Demande Sillage Native. |
| Vérifier avant la mise en ligne | [Serveur local ou préproduction](docs/serveurs.md) · saisir `localhost:3000`, puis comparer au site en ligne. Disponible dans Sillage Native 0.5.0-beta.9. |
| Auditer depuis un agent | [Serveur MCP](docs/mcp.md) · Codex, Claude Code, Paradev ou un autre client audite le site du projet et vérifie les corrections. Chaque site demande une autorisation. Les crawls de l’agent rejoignent l’historique. Disponible dans Sillage Native 0.5.0-beta.9. |
| Croiser trafic et technique | [Google](docs/google.md) · trouver les pages qui perdent des clics, se font concurrence, apparaissent dans les réponses des IA ou manquent à l’index, avec Search Console, GA4 et PageSpeed Insights. |
| Examiner l’accès des robots IA | [Audit GEO](docs/geo.md) · voir les décisions de robots.txt, les données structurées et les références externes observées. Ces signaux ne prédisent aucune citation. |
| Suivre un site | [Suivi](docs/suivi.md) · santé d’un audit à l’autre, problèmes apparus ou résolus, pages ajoutées, retirées ou modifiées. Une [visite planifiée](docs/automatisation.md), quotidienne ou hebdomadaire lorsque Sillage est ouvert, avertit d’une nouvelle erreur. Le suivi et les alertes demandent Sillage Native. |
| Remettre un bilan | [Rapports](docs/rapports.md) · sélectionner le client, les sections, la priorité et les URL puis exporter en HTML ou PDF. |

![Huit tableaux tirés de Search Console, GA4 et PageSpeed, sur des données fictives](docs/google.png)

Les archives SQLite restent sur le Mac. Les requêtes Google nécessitent une confirmation. Le chat envoie directement les questions au fournisseur affiché. Pour garder les échanges sur le Mac, choisir **Mode de réponse → Analyse locale** avant de poser une question. Autoriser un site dans MCP donne aux agents du projet un accès durable à ses audits. Lire les [limites de confidentialité](docs/architecture.md#consentement-et-limites-de-confiance) avant de connecter un compte ou un audit réel.

## Auditer un site

Saisir l’adresse HTTPS finale d’un site public que l’on est autorisé à explorer, ou celle d’un [serveur de développement](docs/serveurs.md) comme `localhost:3000`. Choisir un maximum de 1 à 10 000 URL, puis cliquer sur **Lancer le crawl**. Le bouton **Options du crawl**, à côté du sélecteur de limite, ouvre les [réglages](docs/crawl.md) · pages à lire, sitemap XML, version mobile, rendu JavaScript.

| Besoin | Fonctionnement |
|---|---|
| Interrompre la visite | **Suspendre** enregistre la progression sur le Mac. **Reprendre** reste disponible après fermeture. Une seule visite peut être en pause. L’icône de corbeille permet d’en abandonner la progression après confirmation. |
| Explorer une partie du site | Sillage Native accepte une [liste d’adresses ou des dossiers](docs/crawl.md#choisir-les-pages), et des paramètres d’URL à ignorer. L’audit ne conclut pas sur les pages laissées de côté. |
| Explorer un site dynamique | Avec **Rendu JavaScript**, Chromium exécute les scripts dans une session isolée. Sillage Native utilise WebKit, le moteur de Safari, y compris pour les agents. Les scripts et requêtes de données GET de même origine passent par le crawler. Les ressources tierces et les interactions sont exclues. Une application qui en dépend peut rester incomplète. |
| Trouver des pages peu reliées | Saisir un chemin comme `/sitemap.xml` ou l’adresse du sitemap sur la même origine. Le crawler traite en priorité les liens, puis les URL supplémentaires du sitemap. Les index XML et les sitemaps gzip (`.xml.gz`) sont acceptés, dans la limite de 2 Mio avant et après décompression. |
| Contrôler les images et les scripts | Avec **Images, CSS et JavaScript**, Sillage Native demande une fois chaque fichier du site, 500 au plus. Les fichiers introuvables, lourds ou mal servis rejoignent l’[audit technique](docs/audit.md#images-css-et-javascript). |
| Contrôler les liens vers d’autres sites | Avec **Liens vers d’autres sites**, Sillage Native demande une fois chaque adresse liée, 500 au plus, et signale celles qui sont [cassées](docs/crawl.md#liens-vers-dautres-sites). |
| Ouvrir une préproduction protégée | **Identifiant** et **Mot de passe** ouvrent un site en [authentification HTTP simple](docs/crawl.md#site-protégé-par-un-mot-de-passe). Sillage Native ne les enregistre jamais et ne les donne pas aux agents. |
| Contrôler une livraison | Relancer le crawl depuis la même URL, paramètres compris, avec les mêmes réglages. **Comparer** permet de choisir la référence. Le chat prend la dernière visite antérieure de cette adresse avec le même rendu et la même version, mobile ou non. Une visite plus large passe devant si celle-ci compte moins de la moitié des pages ou n’a lu qu’une liste d’adresses. |

Les audits terminés sont stockés dans SQLite. Ils peuvent être rouverts ou supprimés depuis l’historique. Les captures des versions 0.1 à 0.3 restent lisibles. Un nouveau crawl est nécessaire pour obtenir les signaux GEO absents de ces captures.

![Deux liens vers la même URL passée de 200 à 404, avec leurs sources et le verdict de la règle](docs/comparaison.png)

## Lire un contrôle

| Unité | Contrôles et identifiants des règles |
|---|---|
| Couple source et cible distinct | Liens vers des 404 (`links404`), liens vers des erreurs 4xx ou 5xx (`linksBroken`) |
| URL | Pages 404 (`notFound`), erreurs 4xx ou 5xx (`broken`), redirections (`redirects`), directive `noindex` (`noindex`) |
| Page HTML en 200 | Titre (`title`), description (`description`), H1 (`h1`) ou canonique (`canonical`) manquants |

**Seules les nouvelles anomalies établies comptent pour le seuil.** Les persistantes restent visibles. Pour un lien, le rapport distingue le retrait du lien sur une source relue intégralement et le rétablissement de la cible en 2xx. Une source absente ou une cible toujours liée dont le statut manque ne prouve aucune correction.

Un dépassement prouvé déclenche une régression même si une partie du site reste à vérifier. Sinon, une couverture partielle ou des observations non vérifiées donnent un résultat incertain. Un contrôle réussi vaut pour le périmètre observé.

**Partager un rapport** — Dans **Comparer**, les exports CSV et JSON contiennent toutes les lignes du contrôle, y compris celles cachées par un filtre. Les paramètres et fragments des URL sont masqués par défaut après le calcul. Le domaine, les chemins et le nom de règle restent visibles. Vérifier le fichier avant de le transmettre. **Exporter** depuis un audit individuel conserve les URL intégrales et les textes extraits.

![Le chat ouvre le filtre des pages sources et la fiche affiche la destination en erreur](docs/demonstration.png)

## Choisir le mode de réponse

Les assistants peuvent répondre en Markdown. Le chat affiche les listes, tableaux et extraits de code dans les deux thèmes. Utiliser le bouton de copie pour conserver le formatage de la réponse ou récupérer un bloc de code. [Voir un exemple sur la démonstration](docs/chat.md#lire-et-copier-les-réponses).

Le bouton en bas à gauche du champ de question affiche le modèle actif ou **Analyse locale**. Cliquer dessus puis sur **Mode de réponse** pour accéder aux sessions. Au premier lancement, **Automatique** demande aux deux logiciels installés leur état de connexion. Il choisit Codex si sa session est active, puis Claude Code si seul celui-ci est connecté. Sans session, le chat utilise **Analyse locale**. Le [guide de connexion](docs/chat.md#utiliser-sa-session-sur-le-mac) détaille les profils et le dépannage.

| Mode | Fonctionnement |
|---|---|
| Analyse locale | Des règles reconnaissent certaines questions en français et ouvrent le filtre associé, sans appel à un modèle. Essayer « bilan », « quels titres sont dupliqués ? » ou « quelles pages sont en noindex ? ». |
| Codex | Utilise le [CLI officiel](https://learn.chatgpt.com/docs/non-interactive-mode) installé séparément. Connexion dans le Terminal avec `codex login`. |
| Claude Code | Utilise le [CLI officiel](https://code.claude.com/docs/en/headless) installé séparément. Connexion dans le Terminal avec `claude auth login`. Consulter les [conditions d’Anthropic](https://code.claude.com/docs/en/legal-and-compliance) pour la mise à disposition dans un produit tiers. |

Avec **Codex** ou **Claude Code**, un seul menu regroupe les fournisseurs, les favoris, la recherche de modèle et le curseur de réflexion. Sillage retient les réglages par logiciel. En cas de quota atteint, le chat garde la question et indique l’heure de reprise si le fournisseur la communique. **Analyse locale** répond sans nouvel envoi. [Utiliser le menu et comprendre les erreurs](docs/chat.md#choisir-le-modèle-et-la-réflexion).

![Le menu des modèles avec recherche, raccourcis et curseur de réflexion dans la démonstration](docs/modeles.png)

Sillage mémorise le mode choisi. Si le logiciel sélectionné se déconnecte, le chat repasse en local et permet de vérifier la reconnexion. L’option **Autres modèles** donne accès à [Ollama](docs/chat.md#utiliser-ollama) sur demande. Les deux CLI sont facultatifs. Ils gardent la gestion de leurs identifiants. Le projet ne les redistribue pas. Les options utilisées ont été préparées pour Codex 0.179.0 et Claude Code 2.1.353. Le compte, la version du CLI et les politiques de l’organisation peuvent limiter leur utilisation.

**Entrée**, la flèche d’envoi ou un clic sur une question suggérée transmettent directement la question et les compteurs au fournisseur indiqué sous le champ. **Maj + Entrée** insère un saut de ligne. Pour éviter de consommer du quota, sélectionner **Analyse locale** avant l’envoi. Le texte saisi est transmis intégralement, y compris les informations que l’on y colle. Sillage n’ajoute automatiquement ni le nom de domaine, ni les URL, ni le HTML. Chaque question est indépendante. L’explication IA reste distincte des lignes sélectionnées par les règles locales.

## Périmètre du crawl

- Sillage visite une seule origine. Il ne contacte d’autres sites que pour contrôler les liens qui y mènent, si l’option est active. Il lit `robots.txt` et espace les requêtes d’au moins 500 ms, sauf vers un serveur du Mac. Prévoir **au moins 1 h 23 min** pour 10 000 requêtes de page, davantage pour les scripts et un site lent. Les [mesures sur données fictives](docs/performance.md) isolent le coût local.
- Le HTML initial est le mode par défaut. Les contrôles portent sur les statuts HTTP, les liens, les redirections, les titres, descriptions, H1, canoniques et directives génériques `noindex`. Une URL exclue garde un statut inconnu. Le crawl ne dit pas si Google a indexé une page. [Search Console](docs/google.md) le dit.
- L’[audit technique](docs/audit.md) applique 126 contrôles aux mêmes pages, sans requête supplémentaire. Deux contrôles facultatifs en ajoutent une par adresse, pour les images, CSS et JavaScript et pour les liens vers d’autres sites.
- Les doublons correspondent à des textes identiques après normalisation des espaces et des caractères Unicode. Les menus et pieds de page peuvent influencer ce résultat. Une URL sans lien entrant observé reste une candidate à vérifier.
- Les principaux plafonds sont de 2 Mio par document, 64 Mio de fiches par audit et 100 000 liens internes au maximum. Une analyse partielle reste visible et limite les conclusions du contrôle.

## Démarrer depuis le dépôt

Sur Mac Apple Silicon avec Node.js 24.13+ et npm, depuis la racine du dépôt, exécuter les commandes suivantes. Le premier lancement télécharge les dépendances et la distribution Electron.

```sh
npm ci
npm exec -- install-electron
npm run check
npm start
```

Le terminal donne aussi accès au moteur sans ouvrir la fenêtre.

```sh
npm run --silent cli -- demo "Quelles pages pointent vers des 404 ?"
npm run --silent cli -- crawl https://www.iana.org/ 1 "bilan"
npm run --silent cli -- insights --demo
npm run --silent cli -- links --demo
npm run --silent cli -- mcp call audit_overview
npm run --silent cli -- providers
```

### Reprendre un crawl depuis le terminal

Remplacer l’adresse d’exemple par celle du site autorisé. Le CLI lit le HTML initial. Pour exécuter d’abord les scripts de chaque page dans WebKit, lancer une fois `node tooling/build-render.mjs`, puis ajouter `--javascript`. Le [guide des réglages](docs/crawl.md) donne les autres options.

```sh
node src/cli.ts crawl https://example.org/ 1000 --sitemap /sitemap.xml --checkpoint visite.sqlite > visite.json
node src/cli.ts insights visite.json > diagnostics.json
```

Après une interruption avec Ctrl+C, rejouer la première commande à l’identique. Le CLI conserve le point de reprise après succès. Pour une nouvelle visite, choisir un autre fichier SQLite. Les captures brutes et les diagnostics incluent les URL complètes. Garder ces fichiers hors du dépôt.

## Produire un rapport depuis le terminal

```sh
node src/cli.ts demo 'Montre les 301'
node src/cli.ts geo --demo > geo.json
node src/cli.ts report --demo > rapport.html
```

Remplacer `--demo` par le fichier JSON d’un audit pour analyser une capture enregistrée. L’export GEO contient les URL intégrales. Pour confier ces audits à un agent, suivre le [guide MCP](docs/mcp.md).

## Automatiser un contrôle

Pour essayer hors ligne, utiliser la [règle fournie](examples/aucune-nouvelle-404.json). La première commande produit un rapport. La seconde renvoie volontairement le code 1, car la démo contient deux nouveaux liens vers une 404 et la règle en autorise zéro.

```sh
node src/cli.ts compare --demo --csv > comparaison.csv
node src/cli.ts check --demo examples/aucune-nouvelle-404.json > verdict.json
```

Pour un site réel, créer les deux fichiers avec **Exporter** dans chaque audit, ou rediriger la sortie de `node src/cli.ts crawl URL 100` avant et après le déploiement. Pour vérifier avant de déployer, ajouter `--server http://localhost:3000` à la seconde commande. Omettre la question pour conserver la capture complète. Placer les deux fichiers dans l’ordre chronologique.

```sh
node src/cli.ts compare avant.json apres.json > rapport.json
node src/cli.ts check avant.json apres.json examples/aucune-nouvelle-404.json
```

| Code de sortie de `check` | Sens |
|---|---|
| 0 | Seuil respecté, observations suffisantes |
| 1 | Régression prouvée |
| 2 | Données insuffisantes pour conclure |
| 3 | Entrée invalide ou erreur de traitement |

`compare` renvoie 0 si le rapport est produit et 3 en cas d’erreur. Les deux commandes acceptent `--csv` et `--include-query`. Sans fichier de règle, elles contrôlent les nouveaux liens vers des 404 avec un seuil de zéro. Les comparaisons de fichiers s’exécutent localement et sans modèle.

## Créer un paquet Mac

```sh
npm run test:desktop
npm run package:mac
```

La commande produit `dist/Sillage-darwin-arm64/Sillage.app` et `dist/Sillage-arm64.dmg`. Elle utilise les outils macOS `iconutil`, `codesign`, `ditto` et `hdiutil`. Le DMG contient l’application et un raccourci vers Applications. La signature ad hoc est destinée aux essais locaux. Pour une installation vérifiée par Apple, il reste à préparer la [signature Developer ID et la notarisation](https://www.electronjs.org/docs/latest/tutorial/code-signing). Le dépôt ne contient aucune identité de signature.

## Licence

Sillage a été écrit indépendamment à partir de standards du Web, de bibliothèques open source et de données de test fictives. Son code original est sous [Apache-2.0](LICENSE). Les composants tiers conservent leurs licences. Le paquet Mac embarque les [mentions des dépendances](third-party/README.md) dans `Contents/Resources/Licenses`. La propriété npm `private` empêche une publication accidentelle sur le registre npm.

[Historique des versions](CHANGELOG.md) · [Signaler un problème de sécurité](SECURITY.md) · [Préparer une version](docs/distribution.md)
