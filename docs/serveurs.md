# Auditer un site avant sa mise en ligne

**Sillage explore ton serveur de développement ou ta préproduction, puis compare le résultat au site en ligne.** Tu vérifies une correction avant de la publier.

Disponible à partir de [Sillage Native](native.md) 0.5.0-beta.5, dans la fenêtre, pour les [agents](mcp.md) et en ligne de commande. Sillage classique ne la propose pas encore.

## Lancer un audit

| Où | Comment |
|---|---|
| Fenêtre | Saisir `localhost:3000` à la place de l’adresse du site, puis **Lancer le crawl**. |
| Agent | « Audite mon serveur local sur le port 3000 et compare-le au site en ligne. » |
| Terminal, depuis le projet | `sillage-mcp call audit_changes --crawl --server localhost:3000` |
| Terminal, depuis les sources | `node src/cli.ts crawl localhost:3000 100 > apres.json` |

Pour une préproduction en ligne, indiquer aussi le site qu’elle prépare. Dans la fenêtre, saisir l’adresse du site, puis celle de la préproduction dans **Options du crawl → Serveur à explorer**. En ligne de commande :

```sh
node src/cli.ts crawl https://www.example.org 100 --server https://preprod.example.org > apres.json
```

Pour ne relire que les pages corrigées, donne leur [liste](crawl.md#une-liste-dadresses). Si la préproduction demande un mot de passe, [Sillage peut l’envoyer](crawl.md#site-protégé-par-un-mot-de-passe).

## Les pages gardent l’adresse du site

Deux audits se comparent seulement si leurs pages portent les mêmes adresses. Sillage demande donc chaque page au serveur, mais l’enregistre sous son adresse publique. Il la trouve dans cet ordre :

1. **Le site indiqué**, dans la fenêtre, dans la commande ou dans l’autorisation du projet.
2. **La canonique de la page de départ**, si elle désigne cette même page sur un domaine public. L’audit précise que cette adresse n’a pas d’autre preuve.
3. **L’adresse du serveur**, à défaut. L’audit se compare alors à la visite précédente du même serveur.

La référence proposée est toujours un audit du site en ligne, s’il en existe un. Sillage prend le dernier. S’il compte moins de la moitié des pages à comparer, ou s’il n’a lu qu’une liste d’adresses, un audit plus large passe devant. À l’inverse, un audit de serveur n’est jamais proposé comme référence du site en ligne. Tu peux toujours en choisir une autre dans la comparaison. Dans le [suivi](suivi.md), les audits d’un serveur ont leur propre courbe. Le tableau, l’historique et les rapports indiquent quel serveur a répondu.

## Trois sortes de serveurs

| Serveur | Reconnu à | Règles de visite |
|---|---|---|
| Local | `localhost`, `127.0.0.1`, `[::1]`, `*.localhost` ou un nom qui mène à ce Mac, comme `monsite.test` ou `monsite.ddev.site` | Aucun délai entre les requêtes, 60 s par page, certificat non contrôlé |
| Réseau privé | `10.…`, `172.16.…` à `172.31.…`, `192.168.…`, Tailscale ou un nom qui y mène | 500 ms entre les requêtes, 12 s par page, autorités du trousseau acceptées |
| Préproduction en ligne | Toute adresse publique | Les mêmes que pour le site en ligne |

- **Un robots.txt qui ferme tout un serveur local ou privé est ignoré**, car ce serveur est le tien. Une règle partielle reste appliquée.
- **Un serveur local ou privé peut redémarrer pendant la visite.** Sillage l’attend 15 secondes, puis continue. S’il ne revient pas, la visite s’arrête et les pages restantes ne comptent pas comme des échecs. Avant la toute première réponse, l’attente est de 5 secondes, pour signaler vite une adresse fausse.
- **Sur une préproduction en ligne, robots.txt est toujours respecté.** Pour l’ouvrir à Sillage, ajoute `User-agent: SillageBot`, puis `Allow: /` à la ligne suivante.
- Les adresses `169.254.…` sont refusées, y compris celle où les hébergeurs rangent leurs clés d’accès.

## Ce qu’un serveur ne permet pas d’affirmer

Certains défauts disparaissent à la mise en ligne. Les contrôles concernés passent en « inconnu », ce qui n’annonce ni un problème, ni une correction.

| Contrôle | Pourquoi |
|---|---|
| Temps de réponse | Une seule machine, qui compile parfois la page à la demande. |
| En-têtes de sécurité, compression, cache, poids, HTTPS | Ils dépendent de l’hébergement. Un résultat correct est conservé. |
| robots.txt, noindex et nofollow posés sur tout le serveur | Ils protègent la préproduction. Le site en ligne a les siens. Si l’audit ne contient qu’une page, son noindex reste un problème. |
| Canonique, `og:url` et hreflang écrits avec l’adresse du serveur | Le site publié peut écrire la sienne. |
| Canonique vers un autre domaine, quand l’adresse publique du site n’est pas connue | Elle désigne peut-être la même page en ligne. Indiquer le site lève le doute. |

Les [mesures Google](google.md) portent toujours sur la version en ligne. Elles sont indisponibles si l’audit ne connaît pas l’adresse publique du site.

## Applications en JavaScript

Sillage lit d’abord le HTML envoyé par le serveur. Une application affichée par le navigateur, comme un projet Vite sans rendu serveur, y paraît presque vide (`js_dependent`). Next, Nuxt, Astro ou un CMS envoient déjà le contenu.

Pour une telle application, coche **Rendu JavaScript** dans les **Options du crawl**. Un agent utilise l’option `javascript` de [`crawl_site`](mcp.md#outils), et la ligne de commande `--javascript`. Pour un serveur local ou privé, Sillage accepte alors jusqu’à 2 000 fichiers et 128 Mio par page, car les outils de développement livrent chaque module à part. Il ignore les connexions de rechargement automatique de Vite, webpack, Next et BrowserSync. Une API placée sur un autre port n’est pas lue. Les données qu’elle fournit manquent alors dans la page.

## Avant de lancer

- **Un crawl suit chaque lien.** Si un simple lien supprime une donnée ou déclenche un envoi, le crawl le fera aussi. Utilise une base de test.
- **Une page de connexion arrête Sillage.** C’est le cas de la protection de Vercel et de Cloudflare Access. Seul le mot de passe que demande la boîte du navigateur est [pris en charge](crawl.md#site-protégé-par-un-mot-de-passe).
- Les visites planifiées restent réservées aux sites en ligne.

## Si le serveur ne répond pas

| Message | Que faire |
|---|---|
| « ne répond pas » | Démarrer le serveur. Vérifier le port, puis le choix entre `http` et `https`. |
| « ne répond plus depuis /page » | Lire le journal du serveur, car cette page l’a peut-être fait tomber. Le redémarrer, puis cliquer sur **Reprendre**. Un agent relance son crawl. |
| « redirige vers… » | Indiquer cette adresse, ou corriger l’adresse du site dans la configuration du serveur. |
| « demande un mot de passe (HTTP 401) » | Cliquer sur **Indiquer le mot de passe**, puis relancer le crawl. |
| « refuse cet identifiant ou ce mot de passe (HTTP 401) » | Corriger la saisie dans les **Options du crawl**. |
| « refuse l’accès à la page de départ (HTTP 403) » | Autoriser l’adresse IP de ce Mac ou `SillageBot`, ou auditer la version locale. |
| « Réseau local », demandé par macOS | Accepter pour un serveur du réseau privé. Le choix se modifie dans **Réglages Système → Confidentialité et sécurité → Réseau local**. |
