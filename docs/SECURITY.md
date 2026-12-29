# Modèle de menace

À lire avant de toucher au réseau, aux agents, au rendu JavaScript, aux fichiers écrits ou à un envoi vers l’extérieur. Pour signaler une faille, suivre [SECURITY.md à la racine](../SECURITY.md). Le [tableau des flux](architecture.md#consentement-et-limites-de-confiance) dit ce que chaque action envoie et garde.

## Ce qu’on protège

1. **Les audits de la personne.** Adresses avec leurs paramètres, liens et titres, parfois ceux d’un site privé ou d’un client.
2. **Son réseau.** Ce Mac, son réseau privé et les adresses réservées des hébergeurs.
3. **Ses accès.** Jetons Google, sessions Codex et Claude Code, jeton du serveur MCP.
4. **La justesse d’un audit.** Une page ne dicte ni ce que Sillage en dit, ni ce que fait un agent.

## Qui peut attaquer, et par où

- **Le site exploré**, par ses pages, ses en-têtes, ses redirections, son DNS, ses scripts ou son sitemap.
- **Une page web ouverte dans un navigateur**, qui viserait le serveur MCP local.
- **Un agent trompé** par le texte d’une page, qui demanderait trop.
- **Un dépôt inconnu**, dont un fichier voudrait accorder un accès ou faire lancer un programme.
- **Une dépendance compromise.**

## Protections en place

| Protection | Fichier | Couvre | Laisse passer |
|---|---|---|---|
| Réseau verrouillé par visite, réponse DNS contrôlée dans la connexion même | [`address.ts`](../src/address.ts), [`http.rs`](../native/src/http.rs) | Un site en ligne qui mène à ce Mac, au réseau privé ou à `169.254.…`, même s’il change de réponse DNS | Les serveurs que la personne a choisis |
| Une seule origine, redirections jamais suivies d’office, 2 Mio par page, au moins 500 ms entre deux requêtes en ligne | [`transport.ts`](../src/transport.ts), [`crawl.rs`](../native/src/crawl.rs), [`http.rs`](../native/src/http.rs) | La sortie du site, les réponses géantes, la surcharge | Un GET vers chaque lien du site |
| Liens vers d’autres sites demandés sur option seulement, une fois chacun, 500 au plus, après le robots.txt de leur site. Ni port, ni adresse IP, ni nom de réseau local, même après une redirection. Statut seul | [`link-check.ts`](../src/link-check.ts), [`crawl_links.rs`](../native/src/crawl_links.rs) | Une page qui ferait sonder le réseau privé ou surcharger un autre site. L’adresse du site exploré, qu’un lien de partage enverrait ailleurs | Chaque site lié voit `SillageBot` et l’adresse IP de la connexion |
| Identifiant d’un site protégé gardé en mémoire et envoyé à la seule origine saisie, en HTTPS hors du réseau local. Un audit ou une visite en pause ne le contient pas | [`server.ts`](../src/server.ts), [`transport.ts`](../src/transport.ts), [`server.rs`](../native/src/server.rs), [`http.rs`](../native/src/http.rs) | Un mot de passe lu dans un fichier de Sillage, demandé par un agent, ou envoyé ailleurs par un lien, une redirection ou un script | Le site exploré le reçoit à chaque demande, scripts de ses pages compris |
| Visites planifiées vers un site en ligne seulement, sans mot de passe, une à la fois. Celles reprises de Sillage classique arrivent en pause | [`schedule.ts`](../src/schedule.ts), [`schedule.rs`](../native/src/schedule.rs), [`planner.rs`](../native/desktop/src/planner.rs) | Une visite qui viserait le réseau privé en l’absence de la personne, ou un site visité deux fois | Elles partent sans nouvelle question, jusqu’à leur mise en pause |
| Alerte d’une visite planifiée faite de comptes et de noms de contrôles, sans adresse de page ni titre. Rien ne quitte le Mac | [`outcome.ts`](../src/outcome.ts), [`main.ts`](../desktop/main.ts), [`planner.rs`](../native/desktop/src/planner.rs), [`dialogs.rs`](../native/desktop/src/dialogs.rs) | Un texte du site affiché par macOS, y compris sur un écran verrouillé | Le nom du site, celui d’un contrôle créé par la personne et la raison d’un échec |
| Rendu JavaScript isolé, hors ligne, GET de même origine relayés par le crawler avec six en-têtes au plus, ni cookie ni jeton. Stockage effacé. Ni boîte de dialogue, ni impression, ni téléchargement | [`render.ts`](../desktop/render.ts), [`main.swift`](../native/render/main.swift), [`crawl_render.rs`](../native/src/crawl_render.rs), [`webkit.ts`](../src/webkit.ts) | Un script qui viserait le disque, un autre site ou une permission du Mac, ou qui ouvrirait une boîte devant la personne | Le script s’exécute quand même, avec le code qu’il fabrique, dans le bac à sable de Chromium ou de WebKit |
| Rapport PDF imprimé hors ligne, sans script ni ressource à charger. Copie de travail dans un dossier privé, effacé ensuite | [`report.ts`](../src/report.ts), [`print.ts`](../desktop/print.ts), [`print.swift`](../native/render/print.swift), [`print.rs`](../native/src/print.rs) | Un nom de client ou une adresse qui ferait exécuter ou charger quelque chose | Ce que le rapport affiche, chemins compris |
| Fenêtre sans accès à Node, politique de contenu stricte, origine de chaque commande vérifiée | [`main.ts`](../desktop/main.ts), [`index.html`](../desktop/index.html), [`main.rs`](../native/desktop/src/main.rs), [`tauri.conf.json`](../native/desktop/tauri.conf.json) | Du HTML caché dans un titre ou une réponse de modèle | Le texte, affiché tel quel |
| Accord par projet, enregistré hors du dépôt, relu avant chaque réponse et avant d’enregistrer un crawl. Il annonce les demandes des scripts et les liens vers d’autres sites. Un ancien accord, qui les taisait, ne les couvre pas. L’audit fait par un agent sur un serveur demande aussi l’accord de ce serveur | [`mcp-workspace.ts`](../src/mcp-workspace.ts), [`mcp-crawl.ts`](../src/mcp-crawl.ts) | Un agent ou un dépôt qui s’ouvrirait un site ou un audit par les outils | Un agent qui a un terminal peut lancer `sillage-mcp site` lui-même |
| Un agent n’écrit que ses crawls finis, dans l’historique de Sillage Native. 20 gardés par site en ligne et 20 pour les serveurs, plus le dernier audit complet, nom du client coupé à 64 caractères et sans caractère invisible | [`mcp-history.ts`](../src/mcp-history.ts), [`history.ts`](../src/history.ts), [`agents.ts`](../src/agents.ts) | Un disque rempli par des visites en boucle, un audit de la personne effacé ou remplacé | Le client choisit le nom qu’il annonce |
| Tri de chaque site dans un fichier lisible par la personne seule, remplacé d’un coup, jamais s’il est illisible. Un agent le lit sans pouvoir le changer, pour le site autorisé de son projet. L’accord d’un serveur n’y donne pas accès | [`triage-store.ts`](../src/triage-store.ts), [`triage.rs`](../native/src/triage.rs), [`mcp-session.ts`](../src/mcp-session.ts) | Un agent qui cacherait un problème au lieu de le corriger. Le tri d’un projet lu depuis un autre, par un port local qu’ils partagent | Le nom et la consigne de chaque contrôle créé, et la date des corrections annoncées, qui parviennent au fournisseur de l’agent |
| Serveur HTTP sur `127.0.0.1`, jeton de 32 caractères au moins, `Host` et `Origin` contrôlés | [`mcp-http.ts`](../src/mcp-http.ts) | Une page web qui viserait ce port | Un programme qui connaît le jeton |
| Paramètres d’URL masqués pour les agents, les comparaisons, les rapports et les mesures Google exportées | [`query-engine.ts`](../src/query-engine.ts), [`exports.ts`](../src/exports.ts), [`report.ts`](../src/report.ts), [`google-export.ts`](../src/google-export.ts) | Un jeton placé dans une adresse | Les chemins et les titres. Les exports JSON bruts et SQLite gardent tout |
| Texte des pages jamais enregistré. Pour trouver les liens à ajouter, l’audit garde chaque mot sous forme d’un code de 24 bits. Une idée cite le titre, le H1 ou l’adresse de la page à relier, ou une recherche Google, sans leur ponctuation | [`prose.ts`](../src/prose.ts), [`prose.rs`](../native/src/prose.rs), [`subjects.ts`](../src/subjects.ts) | La lecture d’une page dans le fichier d’un audit. Une consigne cachée dans un texte et recopiée vers un agent | Un dictionnaire essayé sur ces codes retrouve des mots. Un ticket ou un tableau copié peut contenir une recherche venue de Search Console |
| Formules neutralisées dans les CSV | [`exports.ts`](../src/exports.ts), [`google-export.ts`](../src/google-export.ts) | Un titre qui s’exécuterait dans un tableur | — |
| Assistants lancés sans shell, dans un dossier vide, avec un environnement réduit et des compteurs seulement | [`providers.ts`](../src/providers.ts), [`audit.ts`](../src/audit.ts) | L’envoi d’adresses ou de titres au fournisseur | Ce que la personne écrit dans sa question |
| Accès Google en mémoire, jamais rendus à la fenêtre, portées en lecture seule. Chaque envoi est confirmé dans une boîte de dialogue du Mac. Seules partent les adresses des pages cochées, sans paramètres | [`google.ts`](../src/google.ts), [`google-session.ts`](../src/google-session.ts), [`google-api.ts`](../src/google-api.ts), [`google-main.ts`](../desktop/google-main.ts), [`google.rs`](../native/desktop/src/google.rs) | Un accès retrouvé dans les fichiers de Sillage, lu ou utilisé en silence par du code glissé dans la fenêtre. Un jeton placé dans une adresse | Le fichier importé, qui reste à sa place. Le chemin des pages cochées |
| Exports et accords lisibles par la personne seule | [`private-file.ts`](../src/private-file.ts), [`private_file.rs`](../native/src/private_file.rs), [`mcp-workspace.ts`](../src/mcp-workspace.ts) | Un autre compte du Mac, même si l’export remplace un fichier ouvert à tous. Le fichier d’un autre compte est refusé | La base classique ne compte que sur les droits de son dossier. Un disque externe ignore souvent les droits, et un dossier partagé par une liste d’accès la transmet à l’export |
| Dépendances figées, actions de la CI épinglées | [`package-lock.json`](../package-lock.json), [`Cargo.lock`](../native/Cargo.lock), [`ci.yml`](../.github/workflows/ci.yml) | Une version modifiée après coup | Une version déjà compromise à son ajout |

## Risques acceptés

- **Un crawl suit chaque lien.** Un service local qui supprime ou envoie quelque chose sur un simple GET le fera. L’accord pour `localhost` vaut pour tous les ports de ce Mac. La demande le dit et la [documentation](serveurs.md#avant-de-lancer) conseille une base de test. Avec l’option des liens externes, un lien de désinscription ou de validation affiché par une page est demandé lui aussi.
- **Un titre peut contenir une consigne pour l’agent.** Les instructions du serveur MCP disent de l’ignorer. Un modèle peut quand même s’y laisser prendre.
- **Sillage ne chiffre pas les audits.** Ils comptent sur le chiffrement du disque et les droits de `~/Library`.
- **Le certificat d’un serveur de ce Mac n’est pas vérifié.** La connexion ne quitte pas l’ordinateur.
- **Un programme lancé sous le même compte peut tout lire.** Sillage ne s’en défend pas.

## Ce qui demande un humain

- Élargir ce qu’autorise un réseau, une politique de contenu ou un accord.
- Envoyer une donnée de plus, ou vers un nouveau destinataire.
- Montrer des paramètres d’URL par défaut.
- Publier une version.

## Ce qui n’inquiète pas

- Les domaines en `.example` et `.test`, et les jetons comme `SECRET-FICTIF`. Tout y est inventé.
- Un robots.txt fermé, ignoré sur un serveur local ou privé. Ce serveur est à la personne.
- Le canal qui pilote la fenêtre native, et le Google simulé qu’elle peut charger. Ils ne sont compilés qu’avec `test-webview`, jamais dans l’application livrée.

## À trancher

- À partir de quelle version signer avec un certificat Developer ID et faire notariser l’application ? La signature est locale et macOS peut bloquer le fichier téléchargé.
- Faut-il limiter aussi les audits lancés par la personne ? Aujourd’hui, seuls ceux des agents s’effacent tout seuls, au-delà de 20 par site.
