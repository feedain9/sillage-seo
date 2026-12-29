# Architecture de Sillage

**Le moteur local fait autorité sur les chiffres, les URL et le verdict.** Une question sélectionne un filtre sur un audit ou un contrôle entre deux audits. L’agent facultatif reçoit des compteurs et propose une explication. Il ne choisit ni les lignes du tableau ni le prochain site à explorer.

## Du lancement à la réponse

```mermaid
flowchart LR
  UI[Interface React] <-->|window.sillage| IPC[Preload et IPC]
  IPC <-->|Commandes autorisées| Main[Processus principal Electron]
  Main <--> Engine[Thread de collecte]
  Engine --> Crawl[Exploration HTML et XML]
  Engine <--> Progress[(File SQLite)]
  Engine --> DB
  Main <-->|Rendu facultatif| Render[Chromium isolé]
  CLI[CLI Sillage] --> Crawl
  Crawl <-->|Rendu pour la CLI ou un agent| WebKit[WebKit isolé]
  Crawl -->|GET| Origin[Site en ligne ou serveur choisi]
  Crawl -->|Démonstration| Demo[Site en mémoire]
  Main <-->|Audits et index| DB[(SQLite local)]
  Main --> Audit[Règles et comptage]
  Client[Agent ou client MCP] -->|stdio ou HTTP local| MCP[Serveur Node]
  MCP -->|Lecture des audits du site autorisé| DB
  MCP -->|Sur demande| Crawl
  Audit --> MCP
  Main --> Jobs[(Planifications)]
  Main -->|Après confirmation| Google[API Google]
  Main --> PDF[HTML et PDF hors ligne]
  CLI --> Audit
  Audit -->|Filtre et résultats| Main
  Main --> Diff[Comparaison locale]
  CLI --> Diff
  Diff --> Verdict[Règle et verdict]
  Verdict --> Reports[Rapports JSON et CSV]
  Main -->|Envoi de la question| Agent[CLI Codex ou Claude Code]
  Agent -->|Texte| Main
```

Le choix d’Electron et de TypeScript permet de partager les règles entre la fenêtre, les tests et la ligne de commande. Le processus principal coordonne les fichiers, le travail de collecte et les exécutables installés. Un thread dédié à la visite gère les requêtes HTTP et l’extraction. Aucun serveur HTTP local n’est nécessaire. Le compromis est le poids du moteur Chromium livré avec l’application. Un client Tauri réduirait la dépendance à ce moteur, au prix d’un portage de la couche privilégiée ou de la distribution d’un processus Node séparé.

- [`desktop/bridge.ts`](../desktop/bridge.ts) décrit les commandes. [`preload.ts`](../desktop/preload.ts) expose des fonctions ciblées, sans accès direct à `ipcRenderer`. L’abonnement à la progression renvoie une fonction de désinscription.
- [`desktop/main.ts`](../desktop/main.ts) vérifie la fenêtre, la trame principale et l’URL locale de l’émetteur. Il refuse les navigations, les nouvelles fenêtres et les demandes de permissions. La fenêtre active l’isolation de contexte et le bac à sable, sans intégration Node. La [politique de contenu](../desktop/index.html) limite les ressources de la page. Pour un durcissement ultérieur, étudier un protocole local dédié à la place de `file://` selon les [recommandations Electron](https://www.electronjs.org/docs/latest/tutorial/security).
- Le processus principal sérialise `scan` et `ask`. Un `AbortController` permet d’arrêter le travail en cours. Les événements de progression indiquent le nombre d’URL traitées et l’URL courante. Suspendre une visite laisse un point de reprise. Annuler une demande au fournisseur interrompt le processus associé.
- [`src/cli.ts`](../src/cli.ts) donne accès à la démonstration, au crawl, à l’état des fournisseurs et aux commandes `insights`, `compare` et `check`. Une question passée à `demo` ou `crawl` utilise le moteur local. La CLI travaille sur les fichiers fournis ou sur la démonstration, indépendamment de l’historique de la fenêtre.

## Exploration et couverture

[`src/crawler.ts`](../src/crawler.ts) parcourt les URL en largeur. Une `Map` conserve l’ordre de découverte et déduplique les adresses. L’origine est définie par le schéma, l’hôte et le port. Le fragment est retiré, les paramètres de requête restent significatifs. Un changement de HTTP vers HTTPS ou vers un autre sous-domaine sort du périmètre. Commencer directement à l’URL finale permet d’éviter de s’arrêter à une redirection externe.

[`src/scope.ts`](../src/scope.ts) borne ce parcours avec une liste, des dossiers ou des paramètres à ignorer. Il lit de la même façon ce qu’écrivent la fenêtre, le terminal et un agent. Les moteurs n’en reçoivent que des chemins du site. Le [guide des réglages](crawl.md) dit ce qu’ils changent dans l’audit.

| Décision | Effet observable |
|---|---|
| Explorer uniquement des URL HTTP(S) publiques sans identifiants, ou le [serveur choisi par la personne](#serveur-local-et-préproduction) | Les adresses littérales sont filtrées. Pour chaque connexion, le résolveur de la socket rejette une liste DNS contenant une adresse non publique. Il fournit directement les adresses validées à Node. Les redirections sont examinées avant toute nouvelle requête. Voir les [précautions OWASP contre les requêtes vers des ressources internes](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). |
| Lire `/robots.txt` avant la première page | Les codes 404 et 410 permettent de continuer. Cinq redirections de même origine au maximum sont admises. Une règle inaccessible, une réponse inattendue ou un délai demandé supérieur à 30 secondes suspend le parcours. Cette politique est plus restrictive que certaines possibilités de la [RFC 9309, section 2.3.1](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.3.1). |
| Une requête à la fois avec `SillageBot/0.5` | Départs espacés d’au moins 500 ms, davantage si les règles le demandent. Une requête expire après 12 secondes. Un serveur de ce Mac n’a aucun délai et dispose de 60 secondes. Le parcours des pages s’arrête sur 429 ou 503. En version mobile, le nom de Sillage suit celui d’un téléphone, et l’écran de rendu mesure 390 × 844 points. |
| Analyser le HTML initial avec `parse5` | Le moteur suit les liens internes de `a` et `area`. Il conserve les codes de réponse et les cibles de redirection. Dans ce mode, il n’exécute aucun script du site. Les liens créés uniquement [au rendu JavaScript](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) lui échappent. |
| Sortir du site seulement pour contrôler ses liens, et sur demande | [`link-check.ts`](../src/link-check.ts) ouvre une connexion par site lié, avec son propre robots.txt et son propre délai. Elle n’atteint que des adresses publiques, sur le port habituel. Seul le statut est lu. |

[`src/demo.ts`](../src/demo.ts) remplace le transport réseau par un site en mémoire, y compris pour le fichier de règles. La file, l’extraction et les calculs suivent le même chemin que pour un site public. Les tests de démonstration ne valident donc ni le réseau réel ni les fournisseurs d’IA.

## Serveur local et préproduction

Un audit de serveur porte deux adresses. Le site nomme les pages. Le [serveur](../src/server.ts) reçoit les requêtes. Une [correspondance](../src/urls.ts) traduit l’une vers l’autre avant chaque requête, puis ramène au site les liens, canoniques et redirections écrits par le serveur. Les règles de l’audit et la comparaison ne voient donc que les adresses du site. La capture garde `server`, avec son origine et son réseau.

| Protection | Fichier | Effet |
|---|---|---|
| Réseau verrouillé | [`address.ts`](../src/address.ts), [`server.rs`](../native/src/server.rs) | Le réseau est établi avant la première requête, puis imposé à chaque connexion. Un nom qui change de réponse DNS ne mène pas à un autre réseau. |
| Adresses jamais contactées | [`address.ts`](../src/address.ts), [`http.rs`](../native/src/http.rs) | Les adresses de lien comme `169.254.169.254` et les noms qui mènent à la fois à Internet et à un réseau privé sont refusés. |
| Accord séparé | [`mcp-crawl.ts`](../src/mcp-crawl.ts) | Un agent demande un accord pour les serveurs de ce Mac, puis pour chaque autre serveur. Un vrai nom de domaine a toujours le sien. Dans la fenêtre, saisir l’adresse vaut accord. |
| Redémarrage attendu | [`transport.ts`](../src/transport.ts), [`http.rs`](../native/src/http.rs) | Un serveur local ou privé qui a déjà répondu est attendu 15 secondes, et 5 secondes avant sa première réponse. Chaque adresse a droit à trois essais. S’il ne revient pas, la visite s’arrête sans enregistrer la page en cours et le point de reprise reste valable. |
| Doute explicite | [`technical-server.ts`](../src/technical-server.ts) | Les contrôles qui dépendent de l’hébergement rendent « inconnu », pas « résolu ». |

Le [guide des serveurs](serveurs.md) décrit l’usage et les limites.

## Collecte et reprise

Le [contrôleur](../desktop/runner.ts) lance un [thread Node](../desktop/worker.ts) par visite. Ce thread reçoit les paramètres, écrit sa progression et archive l’audit dans SQLite. Les messages périodiques transportent le nombre de pages et l’adresse courante. L’interface reçoit la capture complète à la fin.

Dans le dossier de données de Sillage, `en-cours.sqlite` contient une seule visite, indépendante de l’historique. Chaque transaction du [point de reprise](../src/checkpoint.ts) associe une fiche à ses nouvelles destinations. Les paramètres et la file sont vérifiés à la reprise. Le crawler relit les règles du site avant de continuer et repart de la première page non validée. Un fichier terminé reste récupérable si le processus s’arrête avant l’archivage. Le moteur réutilise un audit déjà archivé si URL initiale, date et capture JSON sont identiques. La fenêtre retire la progression après confirmation de l’archivage.

Les [sitemaps et index XML](sitemaps.md) complètent la file après les liens de navigation et redirections. Un fichier illisible ou une limite atteinte affecte la couverture. La reprise conserve les URL déjà découvertes. Dans le CLI, `--checkpoint` permet de choisir une base distincte qui demeure sur disque après achèvement. Les deux modes peuvent donc garder des URL sensibles dans les fichiers SQLite. Voir [capacité et reprise](performance.md).

## Rendu JavaScript

Avec cette option, le moteur confie chaque page HTML en 200, déjà téléchargée, à un navigateur isolé. Les deux applications suivent les mêmes règles et passent les [mêmes pages d’essai](../tooling/render-cases.ts).

| | Sillage classique | Sillage Native |
|---|---|---|
| Navigateur | Chromium, livré avec l’application | WebKit, fourni par macOS |
| Où il tourne | [Fenêtre invisible](../desktop/render.ts), sans accès à Node ni au pont de l’application | [Programme séparé](../native/render/main.swift), lancé par le [moteur Rust](../native/src/crawl_render.rs) pour toute la visite. S’il plante, un autre le remplace. Un crawl d’agent ou de la ligne de commande [utilise le même](../src/webkit.ts). |
| Qui répond à la page | [Gestionnaire de protocole de session](https://www.electronjs.org/docs/latest/api/protocol) | [Gestionnaire d’adresses](https://developer.apple.com/documentation/webkit/wkurlschemehandler) de WebKit |

La page garde son adresse d’origine mais n’a aucun accès au réseau, pas même pour chercher l’adresse d’un autre site. Ses scripts et ses lectures GET sur la même origine sont demandés au moteur, avec les mêmes contrôles DNS, règles d’exploration et délais que les documents. Le moteur fixe le [budget de chaque page](performance.md#plafonds-et-couverture-partielle), plus large pour un serveur de développement. Les fenêtres, boîtes de dialogue, impressions, téléchargements, prélectures, envois de formulaire, départs vers une autre page et demandes de permission sont refusés. Ce que la page enregistre disparaît avant la suivante.

Une page peut fabriquer son propre code, comme Alpine ou les gabarits de Vue. Elle peut lire du JSON, du texte ou un morceau de HTML, comme htmx, Turbo ou jQuery. Du HTML reçu à la place d’un script reste une erreur.

Un site n’envoie souvent un morceau que si la demande l’annonce. Sinon, il renvoie la page entière et l’audit compterait ses titres en double. Le moteur transmet donc `Accept`, `X-Requested-With`, `HX-Request`, `HX-Target`, `Turbo-Frame` et `X-PJAX`. Aucun autre en-tête de la page ne part, ni cookie ni jeton.

La page est lue après son chargement, dès que 400 ms passent sans demande, avec au moins 25 images par seconde et jamais plus de 100 ms entre deux. Un script qui l’occupe encore en fait perdre. Un calcul qui revient sans cesse, comme celui d’un carrousel, ne la retient pas. Passé un quart du temps prévu, elle est lue à la première pause. Seul le HTML sérialisé retourne à l’extracteur. Le code HTTP et les directives d’en-tête restent ceux de la réponse originale.

WebKit réserve `http` et `https` à son propre réseau. Le programme de Sillage Native lève cette réserve le temps d’un appel, sans méthode documentée par Apple. Avant chaque visite, il affiche donc une page d’essai. Si une version de macOS changeait ce comportement, la visite ne commencerait pas et un message le dirait.

[Googlebot utilise Chromium](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics). Une page peut s’afficher autrement dans WebKit si elle dépend du navigateur. Ce mode ne reproduit pas non plus une navigation complète. Les scripts tiers, les interactions, les demandes tardives, les feuilles de style distantes et les sessions authentifiées peuvent modifier le résultat d’un navigateur ordinaire. Un script introuvable ou un départ vers une autre page produisent `render`. Une ressource bloquée avant la demande peut laisser un DOM incomplet sans erreur visible. Pour contrôler un site, vérifier quelques pages représentatives avant d’augmenter la limite.

## Modèle de données et sens des chiffres

[`Crawl`](../src/types.ts) contient `seed`, `pages` et `truncated`. Les captures 0.2 ajoutent la date de fin UTC `created`, la limite d’URL `limit`, la version de collecte `rulesVersion` et les motifs de coupure `reasons`. En 0.3, `javascript` précise le mode de rendu et `sitemap` conserve le relevé XML facultatif. En 0.4, le champ facultatif `geo` décrit les [signaux d’accès et de structure](geo.md). En 0.5, les fiches ajoutent les relevés de l’[audit technique](#audit-technique) et les [mots du texte](#liens-à-ajouter), `mobile` et `scope` gardent les réglages de la visite et `started` son début, avant toute pause. D’une liste, `scope` ne retient que le nombre d’adresses, car leurs fiches suivent la page de départ. Chaque `Page` porte une URL, une profondeur de découverte, un statut HTTP éventuellement nul, un type de contenu, une redirection, une erreur, les métadonnées et les liens internes distincts. Un lien découvert peut viser une URL jamais demandée. Le statut de cette cible reste inconnu.

[`audit()`](../src/audit.ts) reconstruit les groupes et un index inversé des liens. Sur un même audit, deux pages qui pointent vers une même 404 donnent **une cible** dans `notFound` et **deux sources** dans `incoming404`. Le filtre `broken` couvre les erreurs HTTP à partir de 400. Les groupes se recouvrent. Les additionner gonflerait le total.

- Les contrôles de titres, descriptions, H1 et canoniques portent sur les pages HTML en 200 sans erreur. Les doublons de titres reposent sur l’égalité du texte extrait, sans rapprochement sémantique.
- Une exclusion `robots` laisse le statut nul. Une erreur de transport ou de lecture est distincte d’une réponse HTTP en erreur. La directive générique `noindex` peut venir du HTML ou de `X-Robots-Tag`. Le booléen ne conserve pas sa provenance. [La présence dans l’index Google](https://developers.google.com/search/docs/crawling-indexing/block-indexing) reste inconnue.
- `truncated` est vrai si le nouveau crawl a enregistré un motif de coupure. Il peut s’agir d’une limite de file ou d’extraction, d’un incident de transport, d’un refus temporaire du serveur ou de règles d’exploration inaccessibles. `linksTruncated` précise qu’une liste de liens a été coupée sur une page donnée. Une exclusion ordinaire par `robots.txt` ne suffit pas à rendre le crawl partiel. Les pages non reliées restent invisibles.

## Maillage, redirections et textes identiques

[`insights()`](../src/insights.ts) reconstruit les liens entrants et sortants. La [carte](../desktop/map.tsx) affiche les voisins directs de la page choisie et permet de parcourir les groupes suivants. Les liens vers la page elle-même sont exclus de ce dessin. Une redirection ne compte pas comme un lien de navigation.

Le calcul des redirections suit les destinations de chaque départ, mémorise les fins déjà parcourues et extrait les cycles uniques. Une chaîne contient au moins deux sauts. Un chemin de plus de 32 sauts est résumé avec sa destination finale et son nombre de sauts. Les réponses manquantes restent inconnues.

Pour chaque document HTML avec du texte, l’extracteur rapproche les espaces et normalise le corps en Unicode NFC. Il écarte les scripts, styles, modèles et blocs `noscript`. Il conserve le nombre de mots et une empreinte SHA-256 du texte. Les groupes réunissent les pages HTML en 200 de même empreinte. Des menus identiques ou des différences de balisage peuvent influencer ce résultat. Les anciens audits sans empreinte restent hors du calcul.

## Liens à ajouter

[`linking()`](../src/linking.ts) trouve les pages qui en citent une autre sans la lier. Le [guide](maillage.md) en donne les règles. Le calcul se fait à la lecture, dans la fenêtre comme pour un agent, et n’ajoute rien à l’historique.

| Étape | Où | Rôle |
|---|---|---|
| Relever | [`prose.ts`](../src/prose.ts), [`prose.rs`](../native/src/prose.rs) | Réduire chaque mot du texte courant à 24 bits, sans les mots courants de six langues. Le champ `prose` d’une fiche les garde dans l’ordre, un point entre deux passages. Absent, il est inconnu. Vide, la page n’a pas deux mots à la suite. |
| Regrouper | [`addresses.ts`](../src/addresses.ts) | Reconnaître la suite, le tri ou le doublon d’une page. Son adresse ne fait qu’ajouter des paramètres, sous les mêmes titres. |
| Nommer | [`subjects.ts`](../src/subjects.ts) | Tirer de chaque page les façons de la citer, d’après son H1, son titre, son adresse et ses recherches Google, puis les chercher dans les relevés. |
| Classer | [`linking.ts`](../src/linking.ts) | Retirer les liens déjà présents, placer chaque page selon les liens qu’elle reçoit, comme le PageRank, et la rapprocher de ses impressions Google. |
| Montrer | [`links.tsx`](../desktop/links.tsx), [`mcp-links.ts`](../src/mcp-links.ts), [`insight-chat.ts`](../src/insight-chat.ts) | Appliquer le tri de la personne, puis afficher, paginer ou compter. |

Deux mots différents ont une chance sur seize millions de recevoir le même code. Une idée en demande au moins deux à la suite. Lire dix mille pages prend [une seconde environ](performance.md#liens-à-ajouter).

## Audit technique

La collecte et le jugement sont séparés. Le crawler relève des faits, les règles les interprètent ensuite. Une règle peut donc évoluer sans relancer un crawl.

| Étape | Où | Rôle |
|---|---|---|
| Relever | [`technical-collect.ts`](../src/technical-collect.ts), [`similarity.ts`](../src/similarity.ts) et leurs équivalents Rust | Compter ou qualifier les balises, les en-têtes et les liens. Le texte du site n’est pas recopié. |
| Contrôler les fichiers | [`resource-check.ts`](../src/resource-check.ts), [`crawl_resources.rs`](../native/src/crawl_resources.rs) | Demander une fois chaque image, CSS ou script de même origine, si l’option est active. Lire les en-têtes, compter les octets si la taille manque, abandonner le contenu. |
| Contrôler les liens externes | [`link-check.ts`](../src/link-check.ts), [`crawl_links.rs`](../native/src/crawl_links.rs) | Demander une fois chaque adresse d’un autre site, si l’option est active. Suivre ses redirections et garder le statut final. |
| Décrire | [`technical-rules.ts`](../src/technical-rules.ts) | Donner à chaque code sa gravité, son périmètre, sa correction et ses seuils. |
| Juger | [`technical-audit.ts`](../src/technical-audit.ts) | Classer chaque couple règle et URL. Le calcul se fait à la lecture, sans enregistrement. |
| Trier | [`triage.ts`](../src/triage.ts), [`own-rules.ts`](../src/own-rules.ts), [`corrections.ts`](../src/corrections.ts) | Écarter ce que la personne ignore, ajouter ses contrôles, dire où en sont ses corrections. La fenêtre garde les réponses des contrôles et ne refait que cette étape à chaque clic. |

Un couple règle et URL prend un seul état parmi quatre. Il est hors périmètre, correct, inconnu ou en défaut. Un défaut observé l’emporte sur une donnée manquante, et une donnée manquante l’emporte sur une observation correcte. Le [suivi](#suivi-dans-le-temps) repose sur ces états. Un contrôle inconnu dans la seconde visite n’est donc jamais annoncé comme résolu.

Une liste ou des dossiers ne montrent pas tout le site. Un contrôle qui conclut d’une absence rend alors « inconnu ».

Le [tri](tri.md) d’un site n’entre dans aucun audit. Il tient dans `tri.json`, à côté de l’historique, et vaut pour toutes les visites de la même origine. [`triage-store.ts`](../src/triage-store.ts) et [`triage.rs`](../native/src/triage.rs) lisent et écrivent le même fichier, le remplacent d’un coup et refusent d’écraser celui qu’ils ne savent pas lire. La fenêtre affiche un changement tout de suite, l’enregistre ensuite, et revient en arrière si l’écriture échoue.

Les fiches portent `technical` pour le HTML, `http` pour la réponse, `similarity` pour le texte, `searchBlocked` pour robots.txt, `resources` pour les fichiers et `outbound` pour les liens externes. La page de départ ajoute `site`. Dans un audit plus ancien, ces champs manquent et les contrôles concernés restent inconnus. Les règles n’existent qu’en TypeScript. Le moteur Rust produit les mêmes relevés, vérifiés par le [banc de parité](native.md#mesurer-la-parité-et-les-performances).

## Agents et serveur MCP

Le [serveur](../src/mcp.ts) partage les règles et le moteur de requêtes avec la fenêtre. Il fonctionne sans elle. Le [guide MCP](mcp.md) décrit son usage.

- **Un lanceur stable.** L’[installation](../src/mcp-install.ts) crée `~/.local/bin/sillage-mcp`, puis appelle la commande officielle de chaque client. Le lanceur retrouve l’application à chaque démarrage. Les mises à jour ne touchent donc pas aux configurations. Dans un terminal Paradev, un relais placé devant `claude` et `codex` impose le compte par défaut. L’installation l’ignore, vise chaque compte, puis relit le fichier avant d’annoncer un succès.
- **Un site par projet, et ses serveurs.** Le [choix](../src/mcp-workspace.ts) est rattaché au dépôt Git, donc commun à ses worktrees. Il est enregistré dans `~/.config/sillage/projects/`, sous une clé dérivée du chemin et de l’identité du dossier. Un dépôt ne peut ni contenir ni copier cette autorisation. Le serveur relit le choix avant chaque réponse.
- **Une capture par connexion.** La [session](../src/mcp-session.ts) garde un audit actif et sa référence en mémoire. Elle s’ouvre sur le dernier audit enregistré du site autorisé, lu [sans écriture ni migration](../src/mcp-history.ts), ou sur la démonstration. La vérification de quelques pages par un agent, ou celle d’un serveur, n’y remplace pas un audit complet du site en ligne. La fenêtre s’ouvre selon la même règle, [`latest()`](../src/reference.ts).
- **Un tri relu dès qu’il change.** La session suit le `tri.json` de l’application qui détient l’audit. Elle l’applique seulement à un audit du site autorisé pour le projet, donc jamais sur l’accord d’un serveur seul. L’agent le lit, aucun outil ne l’écrit.
- **Des crawls rangés dans l’historique.** Avec `--workspace`, `saveVisit()` ajoute chaque crawl fini à la base de Sillage Native, avec le [nom annoncé par le client](../src/agents.ts). Elle crée au besoin un fichier lisible par la personne seule. L’accord est relu juste avant. Une visite arrêtée à la demande n’y entre pas, ni celle dont aucune page n’a répondu 200. Si l’écriture échoue, l’audit reste dans la session et l’agent en est averti. La fenêtre, qui est un autre processus, relit la liste toutes les 5 secondes quand elle est visible.
- **Des crawls suivis.** Codex interrompt par défaut un outil après 60 secondes. `crawl_site` rend donc la main après 45 secondes et `crawl_status` prend le relais. Annuler l’un ou l’autre arrête la visite et conserve les pages lues. Une demande pour un autre site attend la fin du crawl en cours.
- **Un HTTP facultatif.** Le [transport HTTP](../src/mcp-http.ts) écoute sur `127.0.0.1`, vérifie l’hôte, l’origine et un jeton, puis isole chaque session.

## Historique et migration depuis la 0.1

[`History`](../src/history.ts) ouvre `sillage.sqlite` sous `app.getPath('userData')`. L’ouverture et chaque sauvegarde passent par une transaction `BEGIN IMMEDIATE`. Une erreur provoque un retour en arrière. Le schéma porte la version 2. Il passe à 3 avec le premier audit de serveur, qui ajoute une colonne pour son adresse, et à 4 avec le premier audit d’un agent, qui en ajoute une pour son nom. Un schéma plus récent est refusé.

| Table | Contenu et rôle |
|---|---|
| `audits` | Une ligne par audit, avec son identifiant, l’URL de départ, la date, le nombre de pages et le JSON d’origine. La liste ne lit pas le JSON. Le rendu et la version mobile ne sont écrits que là, et **Comparer** les demande à part, pour une seule adresse. |
| `audit_metadata` | Version de collecte, limite, indicateur de coupure et motifs. L’indicateur vaut 2 pour une visite d’après une liste d’adresses, 1 pour toute autre lecture partielle. Pour un ancien audit, la version vaut `0.1` et les limites ou motifs inconnus restent nuls. |
| `audit_links` | Un couple source-cible par audit et par nature de lien, `navigation` ou `redirect`. La clé primaire élimine les répétitions. Un index secondaire permet une recherche par cible. Les visites d’agents n’y écrivent rien, car ces lignes font les quatre cinquièmes du poids d’un audit et aucun écran ne les lit. |

À chaque ouverture, la migration recherche les audits sans métadonnées et reconstitue leurs index un instantané à la fois. Elle préserve les identifiants, les dates et le texte JSON de la 0.1. `get()` renvoie les données d’origine. `read()` les complète avec la version de collecte et la date conservée dans SQLite si elle manque au JSON. La suppression d’un audit entraîne celle des lignes associées par clé étrangère.

La transaction qui enregistre une visite d’agent efface les plus anciennes au-delà de 20 par site en ligne, ou de 20 sur l’ensemble des serveurs. Tant qu’un site compte parmi ces 20, l’audit sur lequel Sillage l’ouvre reste aussi, même suivi de petites vérifications. Aucune autre visite n’est effacée d’office.

L’application recharge encore les instantanés entiers pour les comparer en mémoire. Les index persistants ne remplacent pas le calcul des contrôles. Les mêmes fonctions d’analyse sont appliquées aux deux captures, y compris si elles proviennent de versions différentes. Pour reproduire exactement un diagnostic, conserver les deux captures, la règle et la version de Sillage utilisée.

## Comparaison et non-régression

[`compare()`](../src/compare.ts) exige le même mode de rendu et la même URL de départ, paramètres compris. Un changement d’adresse du sitemap, de pages à lire, de paramètres ignorés ou de version mobile est signalé comme une différence de couverture. Chaque page doit relever de la même origine et n’apparaître qu’une fois par audit. Si les deux dates sont disponibles, le premier audit ne peut pas être plus récent que le second. La fenêtre impose également des identifiants croissants. La paire `-1 → 0` désigne les deux audits fictifs en mémoire.

Les dix contrôles de [`src/contracts.ts`](../src/contracts.ts) utilisent deux unités de comptage.

| Unité | Contrôles | Exemple |
|---|---|---|
| Une page par URL | `notFound`, `broken`, `noindex`, `title`, `description`, `h1`, `canonical`, `redirects` | Une destination 404 apparaît une fois dans `notFound`, même si plusieurs pages y renvoient. |
| Un couple source-cible de navigation interne | `links404` pour les 404, `linksBroken` pour les erreurs 4xx et 5xx | Deux pages pointant vers la même destination en erreur donnent deux liens. Une source pointant vers deux erreurs donne également deux liens. |

Chaque ligne indique l’état, les statuts HTTP disponibles et le motif. `new` désigne une anomalie nouvellement démontrée et `persistent` une anomalie présente dans les deux audits. Pour une ligne `resolved`, le motif différencie le retrait du lien sur une source relue et le rétablissement de la cible. Une redirection ou une autre erreur ne suffit pas à prouver le rétablissement. `unknown` conserve les observations non vérifiables. L’absence d’un lien ne prouve son retrait que si la source a été relue en HTML 200 avec une liste complète. Dans un ancien audit 0.1 tronqué, la complétude de chaque liste reste inconnue.

La comparaison signale une couverture partielle en cas de coupure, d’échec de lecture, d’absence de réponse vérifiée, de changement des exclusions `robots.txt` ou de ligne non vérifiée. Les contrôles de liens et de métadonnées HTML nécessitent aussi une page HTML 200 vérifiée dans chacun des audits. Une date manquante, des limites différentes ou un changement de version de collecte produisent des avertissements sans imposer à eux seuls un verdict incertain.

Une règle JSON de version 1 contient exclusivement `version`, `name`, `check` et `threshold`. Le nom doit être non vide et limité à 120 caractères sans caractères de contrôle. Le seuil est un entier sûr positif ou nul. Le fichier est limité à 64 Kio. [`evaluate()`](../src/compare.ts) applique les décisions suivantes dans cet ordre.

| Condition | Verdict | Code de `check` |
|---|---|---|
| Le nombre de lignes `new` dépasse strictement le seuil, même avec une couverture partielle | `fail` | 1 |
| Le seuil est respecté mais la couverture est partielle ou une ligne reste non vérifiée | `unknown` | 2 |
| Le seuil est respecté et le résultat est vérifiable | `pass` | 0 |
| Entrée invalide, audits incompatibles ou échec de traitement | Aucun verdict valide | 3 |

La commande `compare` renvoie 0 si le rapport a été produit et 3 en cas d’erreur. Employer `check` pour une décision en intégration continue. Les deux commandes lisent des captures JSON de 128 Mio maximum chacune. Un rapport de comparaison ou une réponse de chat ne possède pas le format d’une capture.

## Suivi dans le temps

[`evolve()`](../src/evolution.ts) rapproche deux audits avec les 126 contrôles et ceux de la personne, puis page à page. Le même [tri](tri.md) s’applique aux deux. L’[écran Suivi](suivi.md), le chat, les agents et les visites planifiées partent de ce même calcul. `compare()` reste l’outil d’une règle enregistrée, avec ses dix contrôles et son seuil.

| Question | Réponse |
|---|---|
| Ce défaut est-il nouveau ? | Oui si le contrôle avait conclu sans défaut sur cette page, ou si la page est nouvelle. Sinon, il existait peut-être déjà. |
| Une page absente a-t-elle quitté le site ? | Oui si la seconde visite est allée au bout et a relu toutes les pages qui y menaient. Une limite atteinte, une liste ou une page en panne sur le chemin laisse un doute, et la page reste « non relue ». |
| Un défaut parti avec sa page est-il corrigé ? | Oui si la page était elle-même l’erreur, comme une 404 que plus rien ne lie. Non si elle répondait bien. |
| Une petite visite a-t-elle corrigé un lien ? | Oui si sa page, relue en entier, ne garde que des liens que l’audit précédent avait vérifiés. Les constats des pages qu’elle ne devait pas lire se comptent à part (`outside`). |
| Deux audits vont-ils sur la même courbe ? | [`series()` et `alike()`](../src/measure.ts) exigent la même adresse de départ, le même serveur, les mêmes réglages de lecture et les mêmes contrôles possibles. |

Une mesure se calcule depuis la capture enregistrée et reste en mémoire. L’historique ne change pas de format. La [fiche de mesures](performance.md#courbe-du-suivi) donne le temps que cela prend.

Après une visite planifiée, [`outcome()`](../src/outcome.ts) en tire une ligne de résultat et, s’il le faut, une [alerte](automatisation.md#être-prévenu). La planification garde cette alerte avec les numéros des deux audits, jusqu’à ce que la personne l’ait vue. Les deux applications suivent les mêmes règles, vérifiées par le [banc de parité](native.md#mesurer-la-parité-et-les-performances).

## Du chat au contrôle

[`insightAnswer()`](../src/insight-chat.ts) reconnaît les demandes concernant le graphe, les liens à ajouter, les chaînes, les contenus dupliqués et le sitemap. Le chat peut ouvrir la vue concernée. [`link-questions.ts`](../src/link-questions.ts) distingue les liens à ajouter des liens cassés, sortants ou externes. Si la question vise des pages précises, par leur profondeur ou leur statut, elle obtient ces pages au lieu de l’écran, dans le chat comme dans le terminal. Seule la synthèse chiffrée accompagne la question dans une demande d’explication externe.

[`comparisonIntent()`](../src/comparison-chat.ts) combine le filtre local reconnu et les mots d’évolution, par exemple « Quels liens vers des 404 sont nouveaux ? ». Dans la fenêtre, la référence automatique est le dernier audit en ligne plus ancien, avec exactement la même URL de départ, le même rendu et la même version, mobile ou non. Un audit de serveur sans référence en ligne se compare à la visite précédente du même serveur. La référence peut être partielle. Avec moins de la moitié des pages de l’audit étudié, ou une simple liste d’adresses, elle passe après les autres. La règle est dans [`pickReference()`](../src/reference.ts). Sans référence, Sillage le signale avant tout envoi à un agent.

[`evolutionIntent()`](../src/evolution-chat.ts) reconnaît une question plus large, comme « Qu’est-ce qui a changé ? » ou « Quelles pages ont disparu ? ». La réponse vient du suivi, avec la même référence, et ouvre son écran.

Le chat peut cibler un état précis. [L’écran de comparaison](../desktop/comparison.tsx) permet de changer de référence, de nommer la règle, d’ajuster son seuil et de la sauvegarder. Un audit lu d’une autre façon, avec ou sans scripts, en version mobile ou non, y reste visible, mais grisé. La règle désigne le contrôle et le seuil, indépendamment de la question initiale. La recherche, la page affichée et le filtre d’état modifient seulement l’affichage. Le verdict et l’export s’appliquent à l’ensemble de la comparaison.

## Consentement et limites de confiance

| Action | Ce qui circule et ce qui reste |
|---|---|
| Lancer un crawl réel | Le résolveur DNS et le site reçoivent les requêtes nécessaires. La base conserve notamment les URL, leurs paramètres, les liens et les textes extraits. Sillage n’ajoute pas de chiffrement applicatif. |
| Contrôler les liens vers d’autres sites | Chaque adresse liée est demandée une fois à son site. Il voit `SillageBot` et l’adresse IP de la connexion, pas le site exploré. Un lien qui contient l’adresse du site exploré n’est jamais demandé. |
| Ouvrir un site protégé | L’identifiant reste en mémoire et ne part que vers l’origine saisie, en HTTPS hors du réseau local. Ni l’audit, ni le point de reprise, ni un agent ne le reçoivent. |
| Exporter un audit ou supprimer une entrée | Le JSON brut conserve les URL complètes, y compris les paramètres. Après confirmation, la suppression enlève l’audit et ses index de SQLite. Les exports et les sauvegardes du système restent indépendants. |
| Exporter une comparaison | [`exportComparison()`](../src/exports.ts) masque par défaut les paramètres et fragments après calcul. Deux URL distinctes peuvent alors sembler identiques. Le domaine, les chemins et le nom de règle peuvent toujours contenir des informations sensibles. Désactiver le masquage dans la fenêtre ou passer `--include-query` conserve les URL intégrales. |
| Poser une question locale | Le [moteur de requêtes](../src/query-engine.ts) applique les filtres et classements reconnus par le [parseur français](../src/query.ts). Les résultats GEO et Google proviennent de l’audit et des mesures chargées en mémoire. Aucun modèle n’est requis. |
| Connecter un agent en MCP | Sans site autorisé, l’agent ne lit que la démonstration. Une autorisation ouvre les crawls, les audits enregistrés et le tri d’une seule origine, pour un seul dépôt, avec le contrôle de ses liens externes si l’agent le demande. Les serveurs locaux et les préproductions demandent la leur. Chaque crawl fini s’ajoute à l’historique de Sillage Native, avec les URL complètes et le nom du client. Les paramètres des URL sont masqués par défaut. Les titres et les chemins peuvent parvenir au fournisseur de l’agent. L’inscription persiste pour tous les projets jusqu’à `uninstall`. |
| Charger Google | [Identifiants et mesures](google.md) restent en mémoire dans le processus principal pour la session. Sillage Native les confie à son service Node le temps d’une demande. La fenêtre reçoit les mesures, jamais l’accès. Les statistiques se demandent sans adresse du crawl. L’indexation et PageSpeed envoient celle des pages cochées. Chaque série externe requiert un aperçu et une confirmation. |
| Planifier | Les [visites périodiques](automatisation.md) réutilisent le moteur de crawl avec une progression distincte. Elles ne contactent que le site choisi. Un échec ne détruit pas la visite manuelle suspendue. Une alerte s’affiche dans la fenêtre et par macOS, avec le nom du site et des comptes, sans rien envoyer. Les échéances suivent les mêmes règles en [TypeScript](../src/schedule.ts) et en [Rust](../native/src/schedule.rs). |
| Générer un bilan | Le [rapport](rapports.md) est recalculé dans le processus principal, ou dans le service Node de Sillage Native. Le PDF est ce même document, imprimé par [Chromium](../desktop/print.ts) ou par [WebKit](../native/render/print.swift) sans JavaScript ni réseau. Sa copie de travail est effacée. |
| Utiliser Ollama | Les [appels locaux](../src/ollama.ts) utilisent uniquement la boucle locale sur le port 11434. Le chat envoie la question directement au modèle choisi. |
| Détecter un agent | [`providers()`](../src/providers.ts) appelle les commandes de version et d’état de connexion. Il ne renvoie à la fenêtre que l’identifiant du fournisseur, sa version et deux indicateurs. Cet état ne garantit ni quota ni compatibilité de toutes les options. |
| Demander une explication externe | Le chat indique le destinataire sous le champ de question. Entrée, le bouton d’envoi ou une suggestion déclenchent directement la transmission du texte de `promptFor()`, `insightPrompt()`, `comparisonPrompt()` ou `evolutionPrompt()`. Le texte comporte les consignes, les compteurs, le drapeau de couverture et la question saisie. Pour une comparaison, il précise le contrôle et le nombre d’observations et de cibles distinctes de chaque état. Pour une évolution, il donne la santé et le nombre de pages de chaque changement. Aucune URL, aucun titre ni HTML du crawl n’est ajouté automatiquement. **Tout contenu collé dans la question est transmis.** |

Un rapport de comparaison inclut la règle, le verdict, les observations, les réserves et la méthode de vérification. Le CSV entoure les valeurs de guillemets, double les guillemets internes et préfixe d’une apostrophe les cellules susceptibles d’être traitées comme des formules. Sans différence, une ligne récapitulative conserve le verdict avec des champs d’observation vides. Préférer le JSON pour les traitements automatisés.

[`desktop/ui.tsx`](../desktop/ui.tsx) conserve les échanges en mémoire et sépare l’explication de l’agent du constat local. Chaque demande externe est autonome. Les messages précédents ne sont ni joints au texte envoyé ni sauvegardés dans la table des audits. L’exécution locale d’un programme de chat peut entraîner un traitement distant et consommer un quota. Les réglages de conservation du service et les politiques gérées de l’organisation sont distincts de l’historique de Sillage.

Le [sélecteur de session](../src/session.ts) choisit un fournisseur uniquement à partir de la disponibilité annoncée par son CLI. La [préférence](../desktop/sessions.tsx) est un identifiant de mode enregistré sous `sillage.assistant` dans le stockage local de la fenêtre. Elle ne contient aucune donnée de compte. L’état est revérifié avant chaque génération. Un échec ne provoque aucune nouvelle soumission à un autre compte. Les profils personnalisés utilisent uniquement la variable de chemin du CLI correspondant.

Le [sélecteur de modèle](../desktop/model-picker.tsx) conserve le modèle et le niveau d’effort par logiciel dans le stockage local. Les favoris associent un logiciel à un identifiant de modèle. Le thème est enregistré séparément. Les [réglages](../src/model-options.ts) sont validés par le processus principal avant l’envoi. Il conserve le catalogue filtré en mémoire pendant cinq minutes, avec actualisation manuelle. La présence d’un modèle ne prouve ni la connexion ni le droit d’utiliser le modèle.

- [Codex](../src/codex-models.ts) reçoit une demande d’initialisation et des requêtes `model/list` via l’entrée standard de son serveur local. La lecture du catalogue ne crée aucune conversation. Les réglages de génération explicites utilisent `--model` et `-c model_reasoning_effort`.
- [Claude Code](../src/claude-models.ts) reçoit une seule demande de contrôle `initialize`. Sillage extrait les noms publics et les niveaux reconnus, puis écarte les données de compte et les autres métadonnées. La génération explicite utilise `--model` et `--effort`. La lecture de la [sortie en flux](https://code.claude.com/docs/en/headless) permet de rapprocher les événements de limitation et le résultat final.

Le choix automatique omet l’option correspondante. Une préférence explicite absente du catalogue requiert une nouvelle sélection. Changer de modèle ou de fournisseur ne déclenche aucune génération. Un échec de lecture du catalogue permet toujours d’utiliser les valeurs par défaut des logiciels.

Les agents sont lancés sans shell, dans un répertoire temporaire, avec un environnement réduit. La demande passe par l’entrée standard. Les exécutables résolus dans le `PATH` sont une dépendance de confiance. La fenêtre limite la question à 1 500 caractères. L’adaptateur plafonne la demande à 64 Kio, la sortie à 256 Kio et la réponse à 90 secondes. Pour les niveaux explicites `xhigh`, `max`, `ultra` et `persistent`, le délai passe à 10 minutes. La demande reste annulable. Le [diagnostic des erreurs](../src/provider-errors.ts) examine les échecs structurés et au plus les 16 384 derniers caractères du canal d’erreur. Une génération réussie reste valide si un avertissement a précédé la réponse. La fenêtre reçoit uniquement une catégorie et un message prédéfini, éventuellement complété par un délai ou un horaire validé. Les sorties brutes du CLI restent hors de l’interface et de la base des audits. Une réponse incomplète ou invalide doit échouer sans introduire de résultat inventé.

- [Codex en mode non interactif](https://learn.chatgpt.com/docs/non-interactive-mode) utilise `exec` avec session éphémère, bac à sable en lecture seule et sortie JSON par ligne. Le lancement ignore la configuration utilisateur et désactive explicitement plusieurs outils. En cas de besoin de conversations persistantes ou d’approbations interactives, réévaluer [Codex App Server](https://learn.chatgpt.com/docs/app-server) avec son transport local.
- [Claude Code sans interface](https://code.claude.com/docs/en/headless) utilise `-p`, le mode sûr, le mode restreint, une liste vide d’outils intégrés et des restrictions MCP. Les [options du CLI](https://code.claude.com/docs/en/cli-reference) dépendent de la version. L’authentification appartient au binaire installé par l’utilisateur. Avant toute redistribution ou offre hébergée, revoir les [conditions publiées par Anthropic](https://code.claude.com/docs/en/legal-and-compliance).

Ces options réduisent les capacités déléguées. Un programme local tiers dépend encore de son installation et des règles administratives. Traiter toute réponse comme du texte non fiable. Pour ajouter l’analyse de contenu, prévoir une confirmation portant sur les extraits exacts, limiter les outils en dehors du modèle et tester des pages contenant des instructions hostiles. Voir les [mesures OWASP contre l’injection d’instructions](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).

## Capacité et évolution

La limite est réglable de 1 à 10 000 URL. La [fiche de mesures](performance.md) détaille les plafonds de données, de liens et de temps. La fenêtre affiche 100 pages à la fois, la comparaison 50 lignes et la carte des groupes de six voisins par côté. Le processus principal relit encore des captures complètes. Ouvrir et comparer deux gros audits simultanément peut occuper davantage de mémoire que la collecte seule. Les prochains essais devront mesurer le coût des transferts et de la sérialisation sur des sites denses.

## Construction et vérification

[`tooling/build.mjs`](../tooling/build.mjs) utilise esbuild pour produire le processus principal, le thread de collecte et le preload en CommonJS, l’interface navigateur et le manifeste sous `dist/app`. [`tooling/package.mjs`](../tooling/package.mjs) prépare l’icône, les licences des dépendances, celles d’Electron et de Chromium, puis le paquet ASAR et le DMG Apple Silicon. La signature ad hoc est destinée aux essais locaux. Une diffusion Mac signée avec Developer ID et notariée demanderait une chaîne de publication distincte.

Après installation des dépendances, `npm run check` vérifie le format, les types et les tests sans appel à un modèle. `npm run test:desktop` exécute [le parcours de démonstration](../tooling/smoke.mjs) et [la migration d’un profil fictif 0.1](../tooling/migration-smoke.mjs). Les deux tests suivants contrôlent [le rendu dans Chromium](../tooling/test-render.ts), que `npm run test:native` contrôle aussi [dans WebKit](../tooling/native-render-smoke.mjs) et que la CI rejoue sur macOS 15, et [la reprise suivie d’une visite de 10 000 URL](../tooling/scan-smoke.mjs) sur un transport fictif, injecté uniquement dans une copie temporaire. Un autre explore un [vrai serveur HTTP de ce Mac](../tooling/server-smoke.mjs). Le dernier [trie un site](../tooling/triage-smoke.mjs), le revisite et abîme son fichier. Laisser `SILLAGE_LIVE_TEST` désactivé pour éviter un crawl réel. Le [guide de contribution](../CONTRIBUTING.md) précise les scénarios à couvrir.
