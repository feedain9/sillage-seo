# Sillage

**Sillage 0.3.0 est un crawler SEO open source pour Mac Apple Silicon.** Explorez un site public, suivez ses liens sur une carte interactive et vérifiez les corrections après déploiement. Le chat en français relie ses réponses aux pages observées. Les audits restent sur le Mac. Les connexions à Codex et Claude Code sont facultatives.

[Démarrer](#démarrer-depuis-le-dépôt) · [Analyse produit](docs/produit.md) · [Architecture et confidentialité](docs/architecture.md) · [Mesures](docs/performance.md) · [Feuille de route](docs/roadmap.md) · [Contribuer](CONTRIBUTING.md)

![La fiche collection au centre du maillage, avec sa source et six liens sortants dont une erreur 404](docs/maillage.png)

## Essayer en une minute

Ouvrir **Sillage** et choisir **Démonstration**. Les deux visites fictives du même site comportent chacune 24 URL et fonctionnent sans connexion.

1. Choisir **Maillage**, puis `/collection`. Sélectionner la cible rouge `/lampe-iris` pour voir les deux pages qui pointent vers elle. **Inspecter la page** ouvre sa fiche.
2. Ouvrir **Chaînes et boucles**. La première chaîne passe par `/boutique` avant d’arriver sur `/collection`. La boucle relie `/soldes` à `/promotions`.
3. Ouvrir **Sitemap → Sans lien entrant**. La page `/livraison-impression` a été découverte dans le XML. **Contenus dupliqués** permet de vérifier que son texte est identique à celui de `/livraison`.
4. Revenir au crawl et choisir **Quels liens vers des 404 sont nouveaux ?** dans le chat. Ouvrir **Voir la comparaison**. Les pages `/collection` et `/luminaires` pointent vers `/lampe-iris`, passée de 200 à 404. Il y a deux liens à corriger et une seule destination.
5. Cliquer sur **Tout voir**. La démo compte deux liens nouveaux, deux persistants et deux résolus. Passer le seuil de 0 à 2 pour voir le contrôle réussir. **Enregistrer la règle** crée un JSON réutilisable dans la fenêtre ou en ligne de commande.

## Auditer un site

Saisir l’adresse HTTPS finale d’un site public que l’on est autorisé à explorer. Choisir un maximum de 1 à 10 000 URL. Le bouton **Options du crawl**, à côté du sélecteur de limite, permet de renseigner un [sitemap XML](docs/sitemaps.md) et d’activer le rendu JavaScript. Cliquer sur **Lancer le crawl**.

| Besoin | Fonctionnement |
|---|---|
| Interrompre la visite | **Suspendre** enregistre la progression sur le Mac. **Reprendre** reste disponible après fermeture. Une seule visite peut être en pause. L’icône de corbeille permet d’en abandonner la progression après confirmation. |
| Explorer un site dynamique | Avec **Rendu JavaScript**, Chromium exécute les scripts dans une session isolée. Les scripts et requêtes de données GET de même origine passent par le crawler. Les ressources tierces et les interactions sont exclues. Une application qui en dépend peut rester incomplète. |
| Trouver des pages peu reliées | Saisir un chemin comme `/sitemap.xml` ou l’adresse du sitemap sur la même origine. Le crawler traite en priorité les liens, puis les URL supplémentaires du sitemap. Les index XML et les sitemaps gzip (`.xml.gz`) sont acceptés, dans la limite de 2 Mio avant et après décompression. |
| Contrôler une livraison | Relancer le crawl depuis la même URL, paramètres compris, avec le même mode de rendu. **Comparer** permet de choisir la référence. Le chat prend la dernière visite antérieure de cette adresse. |

Les audits terminés sont stockés dans SQLite. Ils peuvent être rouverts ou supprimés depuis l’historique. Les captures des versions 0.1 et 0.2 restent lisibles. Un nouveau crawl est nécessaire pour obtenir les empreintes des contenus et les données de sitemap.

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

Le bouton **Analyse locale** se trouve sous le champ de question.

| Mode | Fonctionnement |
|---|---|
| Analyse locale | Des règles reconnaissent certaines questions en français et ouvrent le filtre associé, sans appel à un modèle. Essayer « bilan », « quels titres sont dupliqués ? » ou « quelles pages sont en noindex ? ». |
| Codex | Utilise le [CLI officiel](https://learn.chatgpt.com/docs/non-interactive-mode) installé séparément. Connexion dans le Terminal avec `codex login`. |
| Claude Code | Utilise le [CLI officiel](https://code.claude.com/docs/en/headless) installé séparément. Connexion dans le Terminal avec `claude auth login`. Consulter les [conditions d’Anthropic](https://code.claude.com/docs/en/legal-and-compliance) pour la mise à disposition dans un produit tiers. |

Le menu permet d’actualiser les connexions. Les deux CLI sont facultatifs. Ils gardent la gestion de leurs identifiants. Le projet ne les redistribue pas. Les options utilisées ont été préparées pour Codex 0.179.0 et Claude Code 2.1.353. Le compte, la version du CLI et les politiques de l’organisation peuvent limiter leur utilisation.

**Avant chaque envoi**, une boîte de dialogue affiche la question, les consignes et les compteurs. L’appel au fournisseur peut consommer son quota. Le texte saisi est transmis intégralement, y compris les informations que l’on y colle. Sillage n’ajoute automatiquement ni le nom de domaine, ni les URL, ni le HTML. Chaque question est indépendante. L’explication IA reste distincte des lignes sélectionnées par les règles locales.

## Périmètre du crawl

- Sillage visite une seule origine publique, lit `robots.txt` et espace les requêtes d’au moins 500 ms. Prévoir **au moins 1 h 23 min** pour 10 000 requêtes de page, davantage pour les scripts et un site lent. Les [mesures sur données fictives](docs/performance.md) isolent le coût local.
- Le HTML initial est le mode par défaut. Les contrôles portent sur les statuts HTTP, les liens, les redirections, les titres, descriptions, H1, canoniques et directives génériques `noindex`. Une URL exclue garde un statut inconnu. Sillage ne mesure pas l’indexation réelle dans un moteur de recherche.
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
npm run --silent cli -- providers
```

### Reprendre un crawl depuis le terminal

Remplacer l’adresse d’exemple par celle du site autorisé. Le CLI utilise le HTML initial. La commande `insights` accepte aussi une capture JavaScript exportée depuis l’application.

```sh
node src/cli.ts crawl https://example.org/ 1000 --sitemap /sitemap.xml --checkpoint visite.sqlite > visite.json
node src/cli.ts insights visite.json > diagnostics.json
```

Après une interruption avec Ctrl+C, rejouer la première commande à l’identique. Le CLI conserve le point de reprise après succès. Pour une nouvelle visite, choisir un autre fichier SQLite. Les captures brutes et les diagnostics incluent les URL complètes. Garder ces fichiers hors du dépôt.

## Automatiser un contrôle

Pour essayer hors ligne, utiliser la [règle fournie](examples/aucune-nouvelle-404.json). La première commande produit un rapport. La seconde renvoie volontairement le code 1, car la démo contient deux nouveaux liens vers une 404 et la règle en autorise zéro.

```sh
node src/cli.ts compare --demo --csv > comparaison.csv
node src/cli.ts check --demo examples/aucune-nouvelle-404.json > verdict.json
```

Pour un site réel, créer les deux fichiers avec **Exporter** dans chaque audit, ou rediriger la sortie de `node src/cli.ts crawl URL 100` avant et après le déploiement. Omettre la question pour conserver la capture complète. Placer les deux fichiers dans l’ordre chronologique.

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

La commande produit `dist/Sillage-darwin-arm64/Sillage.app` et `dist/Sillage-arm64.dmg`. Elle utilise les outils macOS `iconutil`, `codesign`, `ditto` et `hdiutil`. Le DMG contient l’application et un raccourci vers Applications. La signature ad hoc est destinée aux essais locaux. Une diffusion publique nécessite de préparer la [signature Developer ID et la notarisation](https://www.electronjs.org/docs/latest/tutorial/code-signing). Le dépôt ne contient aucune identité de signature.

## Licence

Sillage a été écrit indépendamment à partir de standards du Web, de bibliothèques open source et de données de test fictives. Son code original est sous [Apache-2.0](LICENSE). Les composants tiers conservent leurs licences. Le paquet Mac embarque les [mentions des dépendances](third-party/README.md) dans `Contents/Resources/Licenses`. La propriété npm `private` empêche une publication accidentelle sur le registre npm.

[Historique des versions](CHANGELOG.md) · [Signaler un problème de sécurité](SECURITY.md) · [Préparer une version](docs/distribution.md)
