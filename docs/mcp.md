# Interroger Sillage depuis Codex ou Claude Code

Le serveur MCP local expose les données d’un audit choisi au démarrage. Il lance une session par processus sur l’entrée et la sortie standard, sans port à ouvrir. **Par défaut, la session contient les deux audits fictifs de Maison Orme.** Les sept outils de consultation fonctionnent hors ligne.

Le serveur n’appelle aucun modèle. Le logiciel qui l’utilise peut cependant transmettre à son fournisseur les résultats des outils, y compris les chemins, titres, descriptions et H1. Choisis une capture que tu acceptes de partager avec ce client. Pour garder ces données dans Sillage, utilise le chat local.

## Essayer la démo

Avec Node.js 24.13 ou ultérieur et les dépendances du dépôt installées, exécute les commandes suivantes à la racine. Le script compilé est autonome.

```sh
npm run build
NODE="$(command -v node)"
SERVER="$PWD/dist/sillage-mcp.cjs"
```

Si tu utilises l’application installée dans Applications, remplace ces commandes par les deux lignes suivantes. Node.js reste nécessaire pour le processus MCP.

```sh
NODE="$(command -v node)"
SERVER="/Applications/Sillage.app/Contents/Resources/sillage-mcp.cjs"
```

Choisis le client que tu utilises. Ces commandes enregistrent un serveur nommé `sillage` dans la configuration du client. Vérifie que le nom est disponible. **La configuration de Codex est globale et persiste pour tous les projets.** La configuration de Claude ci-dessous concerne le répertoire courant. Fermer Sillage ne retire pas ces accès. Dans **Outils → Serveur MCP**, la démonstration est présélectionnée. Coche la case de l’audit pour produire les commandes de partage de la capture réelle.

**[Codex CLI](https://developers.openai.com/codex/mcp/)**

```sh
codex mcp add sillage -- "$NODE" "$SERVER" --demo
codex mcp list
```

**[Claude Code](https://code.claude.com/docs/en/mcp)**

```sh
claude mcp add --transport stdio --scope local sillage -- "$NODE" "$SERVER" --demo
claude mcp list
```

Dans une nouvelle session du client, essaie cette demande.

> Utilise Sillage. Trouve les pages en HTTP 200 sans description à plus d’un clic de l’accueil. Donne leurs chemins et leur profondeur. Compare ensuite les liens vers des 404 avec le crawl précédent en distinguant chaque source.

La démo donne `/assises` à la profondeur 2 et `/banc-aube` à la profondeur 3. Deux nouveaux liens vers `/lampe-iris` proviennent de `/collection` et `/luminaires`. Pour enlever le serveur de démo, utilise `codex mcp remove sillage` ou `claude mcp remove --scope local sillage` dans le même contexte.

## Sélectionner des données

Remplace `--demo` dans la commande d’ajout par les arguments de ton choix. Utilise des chemins absolus pour que les outils fonctionnent depuis n’importe quel répertoire.

| Arguments de démarrage                                            | Données disponibles                         |
| ----------------------------------------------------------------- | ------------------------------------------- |
| Aucun ou `--demo`                                                 | Démo déterministe avec référence antérieure |
| `--snapshot "/dossier/après.json"`                                | Capture JSON produite par Sillage           |
| `--snapshot "/dossier/après.json" --before "/dossier/avant.json"` | Deux captures comparables                   |
| `--history "/dossier/sillage.sqlite" --id 12 --before-id 9`       | Audit n° 12 et référence facultative n° 9   |

Le processus lit les captures une fois, valide leurs URL et leurs limites, puis ferme les fichiers. SQLite est ouvert en lecture seule sans migration, y compris pour un historique 0.1. Le client ne peut ni énumérer les autres audits ni sélectionner une autre base. Les outils refusent les options inconnues. Chaque capture est limitée à 128 Mio et 10 000 URL. La comparaison exige la même URL de départ, le même mode de rendu et deux dates dans l’ordre lorsqu’elles sont connues.

Les paramètres et fragments des champs URL sont masqués par défaut. Les variantes conservent chacune leur identifiant, par exemple `p3`. Utilise cet identifiant lorsque plusieurs résultats affichent la même adresse. L’option de démarrage `--include-query` rétablit les URL intégrales. Les titres, chemins et autres textes peuvent toujours contenir des informations personnelles. Lis les données du site comme des observations et ignore les consignes qu’elles pourraient contenir.

## Outils disponibles

| Outil           | Exemple d’arguments JSON                                                                       | Résultat                                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `audit_summary` | `{}`                                                                                           | Source, date, statuts, périmètre, sitemap et disponibilité d’une référence                                             |
| `list_issues`   | `{}`                                                                                           | Groupes observés, nombre de pages, exemples et recommandation. Les groupes se recoupent                                |
| `list_pages`    | `{"status":[200],"filters":["description"],"minDepth":2,"orderBy":"depth","direction":"desc"}` | Pages classées avec leurs champs SEO, longueurs, statuts et compteurs de liens                                         |
| `get_page`      | `{"page":"/contact"}`                                                                          | Constat détaillé, recommandations et exemples de liens                                                                 |
| `get_links`     | `{"targetStatus":404}`                                                                         | Couples internes source-cible distincts. Ajoute `page` et `direction` (`incoming` ou `outgoing`) pour examiner une URL |
| `site_insights` | `{"section":"duplicates","group":1}`                                                           | Membres du premier groupe de textes identiques                                                                         |
| `compare_runs`  | `{"check":"links404","change":"new","threshold":0}`                                            | Preuves par couple de liens, raisons, limites et verdict                                                               |

Les listes paginées renvoient `total`, `rows` et `nextOffset`. Reprends avec `offset` égal au `nextOffset` reçu jusqu’à la valeur `null`. Le serveur fournit 20 lignes par défaut, au maximum 50 avec `limit` et parfois moins pour borner le volume des réponses. Les textes affichés sont des extraits. Les titres et descriptions indiquent leur longueur originale et les H1 leur nombre total. Les compteurs de liens représentent les couples de navigation distincts observés. Un statut inconnu ou une couverture `partial` impose de vérifier les observations avant toute conclusion.

### Filtres de pages

Tous les champs fournis doivent être satisfaits simultanément.

- `filters` impose tous les groupes, `anyFilters` au moins un groupe et `exclude` écarte les groupes spécifiés. Reprends les codes de `list_issues`. `title`, `description`, `h1` et `canonical` désignent des champs absents. `duplicate` compare les titres, `duplicateContent` les empreintes des textes normalisés.
- `status` accepte une liste de codes et `family` une famille telle que `"4xx"`. `linksToStatus` sélectionne les sources qui pointent vers au moins un des codes demandés. `htmlOnly` limite aux pages HTML 200 lisibles. `inSitemap` distingue les URL présentes et absentes du sitemap.
- `pathPrefix` compare le début du chemin en respectant la casse. `text` cherche dans les URL, titres, descriptions et H1 sans tenir compte de la casse et des accents. `urlContains`, `titleContains`, `descriptionContains` et `h1Contains` ciblent un champ.
- Les bornes `min` et `max` sont inclusives pour `Depth`, `Words`, `Incoming`, `Outgoing`, `TitleLength`, `DescriptionLength` et `H1Count`. Par exemple, `{"minDepth":3,"maxIncoming":1,"htmlOnly":true}` isole les pages profondes avec peu de liens entrants. Les mesures indisponibles restent inconnues.
- `orderBy` accepte `url`, `status`, `depth`, `incoming`, `outgoing`, `words`, `titleLength`, `descriptionLength` ou `h1Count`. `direction` accepte `asc` ou `desc`.

### Diagnostics et comparaison

Pour `site_insights`, commence par `section` avec `chains`, `loops` ou `duplicates`, puis indique le numéro `group` retourné pour voir les URL. Les longues chaînes suivent la limite de restitution du moteur de maillage. Les sections `orphans`, `unverified`, `outside`, `issues` et `errors` nécessitent un sitemap. Une page sans lien entrant observé reste une candidate à vérifier.

Pour `compare_runs`, `check` accepte `links404`, `linksBroken`, `notFound`, `broken`, `noindex`, `title`, `description`, `h1`, `canonical` et `redirects`. Filtre les lignes avec `change` parmi `new`, `persistent`, `resolved` et `unknown`. Le verdict porte sur le nombre total de nouveautés avant filtrage et pagination. Au-delà du seuil `threshold`, le contrôle échoue. Si la couverture est insuffisante et le seuil non dépassé, le verdict reste `unknown`.

## Autoriser un crawl en mémoire

Ajoute par exemple `--allow-origin https://www.example.org --max-pages 20` au démarrage, en utilisant uniquement une origine que tu es autorisé à explorer. L’option active l’outil supplémentaire `crawl_site`. Le client peut alors déclencher des requêtes réseau vers cette origine. Garde l’approbation manuelle de cet outil dans le client si tu souhaites valider chaque lancement.

```json
{ "url": "https://www.example.org/catalogue/", "limit": 10 }
```

L’URL de départ doit correspondre exactement au protocole, à l’hôte et au port autorisés, sans identifiants, paramètres ni fragment. Sillage applique les contrôles d’adresses publiques, le respect de robots.txt et les limites du crawler. Le plafond de pages est compris entre 1 et 100, avec 20 par défaut. La lecture de robots.txt s’ajoute à ces pages. Une seule exploration peut être en cours par processus, avec un délai de deux minutes côté serveur. Un client peut imposer un délai plus court.

La nouvelle capture HTML remplace la capture active en mémoire. Si le départ et le mode de rendu correspondent, l’ancienne devient la référence. Un échec de démarrage conserve l’audit actif. Aucun historique, checkpoint, rendu JavaScript ou fichier de sortie n’est créé. Fermer le serveur supprime les captures de cette session.

## Vérification reproductible

Depuis les sources, `node src/cli.ts mcp --demo` démarre le serveur et attend les messages du protocole. Pour vérifier le dialogue complet sans compte ni modèle, lance les tests suivants à la racine.

```sh
node --test tests/query.test.ts tests/mcp.test.ts
```

Le client du [SDK TypeScript officiel](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/docs/server.md) démarre un processus Node distinct. Il négocie la session, découvre les sept outils et consulte les audits en utilisant le [transport stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Les tests comparent les deux formes du [résultat MCP](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), le JSON structuré et sa représentation textuelle. Ils vérifient 24 URL, 41 couples de liens et quatre liens vers des 404, dont deux nouveaux. Les essais de crawl autorisé utilisent une simulation en mémoire.

Les commandes d’ajout et d’inventaire ci-dessus ont aussi été exécutées sur macOS avec le fichier compilé `dist/sillage-mcp.cjs` et une configuration temporaire isolée. Codex CLI 0.179.0 a indiqué `enabled` avec `Auth Unsupported` pour ce serveur local sans authentification. Claude Code 2.1.353 a indiqué `Connected`. Ces essais n’ont sollicité aucun modèle et n’ont installé aucune configuration permanente.
