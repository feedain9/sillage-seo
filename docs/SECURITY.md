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
| Rendu JavaScript isolé, hors ligne, GET de même origine relayés par le crawler avec six en-têtes au plus, ni cookie ni jeton. Stockage effacé. Ni boîte de dialogue, ni impression, ni téléchargement | [`render.ts`](../desktop/render.ts), [`main.swift`](../native/render/main.swift), [`crawl_render.rs`](../native/src/crawl_render.rs), [`webkit.ts`](../src/webkit.ts) | Un script qui viserait le disque, un autre site ou une permission du Mac, ou qui ouvrirait une boîte devant la personne | Le script s’exécute quand même, avec le code qu’il fabrique, dans le bac à sable de Chromium ou de WebKit |
| Fenêtre sans accès à Node, politique de contenu stricte, origine de chaque commande vérifiée | [`main.ts`](../desktop/main.ts), [`index.html`](../desktop/index.html), [`main.rs`](../native/desktop/src/main.rs), [`tauri.conf.json`](../native/desktop/tauri.conf.json) | Du HTML caché dans un titre ou une réponse de modèle | Le texte, affiché tel quel |
| Accord par projet, enregistré hors du dépôt, relu avant chaque réponse et avant d’enregistrer un crawl. Il annonce les demandes des scripts. Un ancien accord, qui les taisait, ne les couvre pas. L’audit fait par un agent sur un serveur demande aussi l’accord de ce serveur | [`mcp-workspace.ts`](../src/mcp-workspace.ts), [`mcp-crawl.ts`](../src/mcp-crawl.ts) | Un agent ou un dépôt qui s’ouvrirait un site ou un audit par les outils | Un agent qui a un terminal peut lancer `sillage-mcp site` lui-même |
| Un agent n’écrit que ses crawls finis, dans l’historique de Sillage Native. 20 gardés par site en ligne et 20 pour les serveurs, plus le dernier audit complet, nom du client coupé à 64 caractères et sans caractère invisible | [`mcp-history.ts`](../src/mcp-history.ts), [`history.ts`](../src/history.ts), [`agents.ts`](../src/agents.ts) | Un disque rempli par des visites en boucle, un audit de la personne effacé ou remplacé | Le client choisit le nom qu’il annonce |
| Serveur HTTP sur `127.0.0.1`, jeton de 32 caractères au moins, `Host` et `Origin` contrôlés | [`mcp-http.ts`](../src/mcp-http.ts) | Une page web qui viserait ce port | Un programme qui connaît le jeton |
| Paramètres d’URL masqués pour les agents, les comparaisons et les rapports | [`query-engine.ts`](../src/query-engine.ts), [`exports.ts`](../src/exports.ts), [`report.ts`](../src/report.ts) | Un jeton placé dans une adresse | Les chemins et les titres. Les exports JSON bruts et SQLite gardent tout |
| Formules neutralisées dans les CSV | [`exports.ts`](../src/exports.ts), [`google.ts`](../src/google.ts) | Un titre qui s’exécuterait dans un tableur | — |
| Assistants lancés sans shell, dans un dossier vide, avec un environnement réduit et des compteurs seulement | [`providers.ts`](../src/providers.ts), [`audit.ts`](../src/audit.ts) | L’envoi d’adresses ou de titres au fournisseur | Ce que la personne écrit dans sa question |
| Accès Google en mémoire, jamais rendus à la fenêtre, portées en lecture seule. Chaque envoi est confirmé dans une boîte de dialogue du Mac | [`google-session.ts`](../src/google-session.ts), [`google-api.ts`](../src/google-api.ts), [`google-main.ts`](../desktop/google-main.ts), [`google.rs`](../native/desktop/src/google.rs) | Un accès retrouvé dans les fichiers de Sillage, lu ou utilisé en silence par du code glissé dans la fenêtre | Le fichier importé, qui reste à sa place |
| Exports et accords lisibles par la personne seule | [`private-file.ts`](../src/private-file.ts), [`private_file.rs`](../native/src/private_file.rs), [`mcp-workspace.ts`](../src/mcp-workspace.ts) | Un autre compte du Mac, même si l’export remplace un fichier ouvert à tous. Le fichier d’un autre compte est refusé | La base classique ne compte que sur les droits de son dossier. Un disque externe ignore souvent les droits, et un dossier partagé par une liste d’accès la transmet à l’export |
| Dépendances figées, actions de la CI épinglées | [`package-lock.json`](../package-lock.json), [`Cargo.lock`](../native/Cargo.lock), [`ci.yml`](../.github/workflows/ci.yml) | Une version modifiée après coup | Une version déjà compromise à son ajout |

## Risques acceptés

- **Un crawl suit chaque lien.** Un service local qui supprime ou envoie quelque chose sur un simple GET le fera. L’accord pour `localhost` vaut pour tous les ports de ce Mac. La demande le dit et la [documentation](serveurs.md#avant-de-lancer) conseille une base de test.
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
