# Utiliser Sillage depuis un agent

**Une seule installation rend Sillage disponible dans Codex, Claude Code et Paradev, pour tous tes projets et leurs worktrees.** L’agent peut auditer le site du projet, lire les audits déjà enregistrés et vérifier une correction, même sur ton serveur local avant la mise en ligne. Ses crawls rejoignent ton historique. Tout autre client compatible [MCP](https://modelcontextprotocol.io/specification/2025-11-25) peut s’y connecter.

Tant que tu n’as autorisé aucun site, l’agent ne voit que la démonstration. Le serveur tourne sur ton Mac et n’appelle aucun modèle.

[Installer](#installer-une-fois) · [Autoriser un site](#autoriser-le-site-dun-projet) · [Demander un audit](#demander-un-audit) · [Retrouver ses crawls](#retrouver-ses-crawls) · [Outils](#outils) · [Autres clients](#autres-clients) · [Sans MCP](#agents-sans-mcp) · [Confidentialité](#confidentialité)

## Installer une fois

Il faut [Sillage Native](native.md) 0.5.0-beta.6 ou plus récent dans Applications. La commande exacte s’affiche dans **Outils → Serveur MCP**. Pour l’application installée dans ton dossier personnel :

```sh
RES="$HOME/Applications/Sillage Native.app/Contents/Resources"
"$RES/node" "$RES/sillage-mcp.cjs" install --dry-run
"$RES/node" "$RES/sillage-mcp.cjs" install
```

La première commande montre les changements sans rien écrire. Si l’application est dans `/Applications`, retire `$HOME`.

| Client détecté | Inscription |
|---|---|
| [Codex](https://developers.openai.com/codex/mcp) | Configuration globale |
| [Claude Code](https://code.claude.com/docs/en/mcp) | Portée `user`, dans `~/.claude.json` et dans chaque dossier `~/.claude-*` déjà configuré |
| Paradev | Tous les projets. Les outils se chargent à la demande. |

Chaque client est configuré par sa propre commande, dans chacun de ses comptes. Le rapport affiché donne le fichier modifié et l’état relu après coup. Ajoute `codex`, `claude` ou `paradev` après `install` pour n’en choisir qu’un. Ouvre ensuite une nouvelle session de l’agent.

L’installation crée aussi un lanceur stable, `~/.local/bin/sillage-mcp`. Il retrouve l’application après chaque mise à jour, sans reconfigurer les clients. `sillage-mcp uninstall` retire les inscriptions, puis le lanceur quand aucun client ne l’utilise plus. Depuis les sources, la commande équivalente est `node src/cli.ts mcp install`.

## Autoriser le site d’un projet

Au premier crawl d’un site, la demande te revient. Si le client sait afficher un formulaire, il te demande ton accord. Sinon, l’agent te donne la commande à exécuter. Tu peux aussi autoriser le site d’avance, depuis le dossier du projet :

```sh
sillage-mcp site https://example.org --max-pages 200
```

| Commande | Effet |
|---|---|
| `sillage-mcp site ORIGINE` | Autorise le site en ligne, 100 URL au plus par crawl. `--max-pages` accepte jusqu’à 1 000. |
| `sillage-mcp server localhost` | Autorise les serveurs web de ce Mac, 1 000 URL au plus par crawl. |
| `sillage-mcp server ORIGINE` | Autorise un seul serveur : une préproduction, une adresse du réseau privé ou un nom de domaine qui mène à ce Mac. L’option `--max-pages` est la même. |
| `sillage-mcp status` | Affiche le choix du projet. |
| `sillage-mcp reset` | Le retire. L’agent revient à la démonstration. Un crawl en cours s’arrête à la page suivante. |

Si ton terminal ne trouve pas `sillage-mcp`, utilise le chemin complet `~/.local/bin/sillage-mcp`.

- **Le choix vaut pour le dépôt entier.** Tous ses worktrees le partagent et il s’applique sans reconnexion.
- **L’agent ne peut pas se l’accorder par ses outils.** Le choix est enregistré dans `~/.config/sillage/projects/`, hors du dépôt. Un fichier du projet n’a aucun effet dessus.
- **L’accès couvre deux choses.** L’agent peut explorer cette origine et lire ses audits enregistrés dans les deux applications Sillage. Les autres sites restent invisibles.
- **L’accord comprend les scripts des pages.** Si l’agent demande le rendu JavaScript, chaque page peut lire jusqu’à 12 fichiers de plus sur le même site, ou 2 000 sur un serveur local ou privé. Un accord donné avant la bêta 8 ne l’annonçait pas. La question revient alors une fois, au premier crawl de ce type.
- **Un serveur demande son propre accord.** Celui de ce Mac vaut pour tous les ports, car chaque worktree a le sien. L’agent pourra donc interroger n’importe quel service web ouvert sur ce Mac. Une préproduction ou une adresse du réseau privé s’autorise une par une. Les audits que des agents y ont faits se lisent avec ce même accord.
- **Un vrai nom de domaine s’autorise toujours seul, même s’il mène à ce Mac.** C’est le cas avec DDEV (`monsite.ddev.site`) ou Lando. L’accord de ce Mac couvre `localhost`, ses adresses IP et les noms sans propriétaire sur Internet, comme `monsite.test`.

Un agent qui a accès au terminal peut exécuter lui-même ces commandes. Garde l’approbation des commandes active dans ton client si tu veux décider seul.

## Demander un audit

> Audite le site de ce projet avec Sillage, images et scripts compris. Classe les problèmes, cite les preuves et propose les correctifs sans modifier les fichiers.

> J’ai corrigé les liens cassés. Relance un crawl et dis-moi ce qui est corrigé, ce qui reste et ce qui n’a pas pu être vérifié.

> Mon serveur tourne sur le port 3000. Vérifie mes corrections avant la mise en ligne, par rapport au site actuel.

> Ce site est une application React sans rendu serveur. Audite-le après l’exécution de ses scripts.

Dans Claude Code, `/sillage:audit` et `/sillage:verifier` contiennent ces deux parcours. Les [124 contrôles](audit.md) viennent du même moteur que l’application.

Si Sillage a déjà un audit du site, l’agent ouvre le plus récent et le compare au précédent. Sinon, il propose un crawl.

Une application affichée par le navigateur paraît presque vide dans le HTML reçu. L’agent en est averti et peut relancer le crawl avec `javascript`. Les pages passent alors par WebKit, comme dans la fenêtre. Seule Sillage Native le permet. Les crawls suivants gardent ce mode, car deux audits ne se comparent que dans le même.

## Retrouver ses crawls

Chaque crawl fini d’un agent s’ajoute à l’historique de Sillage Native, même si l’application est fermée. Si elle est ouverte, il y apparaît en quelques secondes, avec le nom de l’agent, comme « via Claude Code ». Tu peux l’ouvrir, le comparer et le supprimer comme les tiens. L’historique de Sillage classique n’est jamais modifié.

- **Sillage garde les 20 derniers crawls d’agents de chaque site en ligne**, et les 20 derniers sur l’ensemble des serveurs. Il efface les plus anciens, mais garde l’audit complet que seules de petites vérifications ont suivi. Ceux que tu lances toi-même restent jusqu’à ce que tu les supprimes.
- **Une petite vérification ne remplace pas un audit complet.** Un crawl qui compte moins de la moitié des pages à comparer ne sert de référence qu’à défaut d’un autre. L’application et une nouvelle session d’agent s’ouvrent aussi sur l’audit complet, tant que tu n’en choisis pas un autre.
- **Un crawl arrêté en route n’est pas enregistré**, ni celui d’un site en panne, où aucune page ne répond 200. L’agent les garde jusqu’à la fin de sa session. Il en va de même si l’historique est occupé ou illisible. L’agent en est averti. Si tu retires l’accord avant la fin, le crawl est abandonné.
- **L’historique garde les adresses entières**, paramètres compris, comme pour tes propres crawls. L’agent les reçoit masquées.

## Outils

| Outil | Usage |
|---|---|
| `audit_summary` | Audit ouvert, couverture, site autorisé et prochaine étape. |
| `audit_overview` | Problèmes par gravité puis par nombre d’URL, avec les dossiers les plus touchés. |
| `audit_rules` | Les 124 contrôles, même sans constat, avec leur périmètre et leur correction. |
| `audit_findings` | Preuves d’un contrôle. `{"code":"broken_link"}`. `"state":"unknown"` donne les URL non vérifiées. |
| `audit_changes` | Problèmes nouveaux, persistants, résolus ou inconnus depuis la référence. |
| `list_pages` | Recherche de pages. `{"status":[200],"filters":["description"],"minDepth":2}`. |
| `get_page` | Fiche d’une page. `{"page":"/contact"}`. |
| `get_links` | Liens internes. `{"targetStatus":404}`. |
| `list_issues` | Groupes de pages utilisables dans `list_pages`. |
| `site_insights` | Chaînes, boucles, doublons, sitemap et fichiers. `{"section":"resources"}`. |
| `compare_runs` | Règle de non-régression avec seuil. `{"check":"links404","threshold":0}`. |
| `list_audits` | Audits du site autorisé enregistrés sur ce Mac, avec le nom de l’agent qui les a lancés. |
| `open_audit` | Ouvre l’un d’eux, avec une référence au choix. |
| `crawl_site` | Explore le site autorisé et enregistre l’audit. `{"limit":50,"resources":true}`. `{"server":"http://localhost:3000"}` lit le [serveur local](serveurs.md) à sa place. `{"javascript":true}` exécute les [scripts des pages](architecture.md#rendu-javascript) avant de les lire. |
| `crawl_status` | Suit le crawl. `{"stop":true}` l’arrête et garde les pages lues. |

- `list_audits` et `open_audit` n’existent qu’avec `--workspace`, le mode installé par défaut.
- Les listes renvoient 20 lignes par défaut et 50 au plus. `nextOffset` donne la suite, `null` marque la fin.
- Un long crawl rend la main en moins d’une minute, car certains clients interrompent un outil après ce délai. L’agent le suit avec `crawl_status`. Une visite s’arrête d’elle-même après 30 minutes et garde ses pages.
- `list_pages` combine tous les critères reçus. `filters` les exige tous, `anyFilters` au moins un et `exclude` aucun. Les bornes `min…` et `max…` sont incluses.
- `compare_runs` échoue dès que le nombre de nouveautés dépasse `threshold`. Une couverture insuffisante donne `unknown`, jamais un succès.

## Autres clients

Déclare le lanceur avec `--workspace`. Remplace `/Users/toi` par ton dossier personnel.

```json
{
  "mcpServers": {
    "sillage": {
      "command": "/Users/toi/.local/bin/sillage-mcp",
      "args": ["--workspace"]
    }
  }
}
```

| Client | Où le déclarer pour tous les projets |
|---|---|
| [Cursor](https://cursor.com/docs/context/mcp) | `~/.cursor/mcp.json` |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | `~/.gemini/settings.json` |
| [Copilot, dans VS Code ou son CLI](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | `~/.copilot/mcp-config.json`. Ajoute `"type": "stdio"` et `"tools": ["*"]`. |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | `opencode mcp add sillage --global -- ~/.local/bin/sillage-mcp --workspace` |

Ces formats viennent de la documentation de chaque client, relue le 26 décembre 2026. Seuls Codex, Claude Code et Paradev ont été essayés avec Sillage.

Le serveur reconnaît le projet à son dossier de lancement. Si ton client le lance ailleurs, ajoute `"--project"` puis le chemin absolu du projet dans `args`.

## Agents sans MCP

Les mêmes outils répondent en ligne de commande, en JSON, depuis le dossier du projet :

```sh
sillage-mcp tools
sillage-mcp call audit_overview
sillage-mcp call audit_findings '{"code":"broken_link"}'
sillage-mcp call audit_overview --crawl --resources --javascript
sillage-mcp call audit_changes --crawl --server localhost:3000
```

`--crawl` explore d’abord le site autorisé, puis répond. L’audit rejoint l’historique, « via Terminal ». `--resources` y ajoute les images, CSS et JavaScript. `--javascript` exécute d’abord les scripts de chaque page. `--server` lit un serveur local ou une préproduction à la place du site. Chaque commande repart de l’audit qu’ouvrirait une nouvelle session. Si le crawl n’a pas pu s’ajouter à l’historique, un message le dit sur la sortie d’erreur. Le code de sortie est 3 en cas d’erreur.

### Connexion HTTP locale

Pour un client qui ne sait pas lancer de programme, démarre le serveur dans le dossier du projet :

```sh
export SILLAGE_MCP_TOKEN="$(openssl rand -hex 32)"
sillage-mcp http --port 37373
```

L’adresse est `http://127.0.0.1:37373/mcp`, avec l’en-tête `Authorization: Bearer` suivi du jeton. Le serveur n’écoute que sur ce Mac. Il accepte quatre sessions et ferme celles qui restent inactives 15 minutes.

## Ouvrir une seule capture

Ces options remplacent `--workspace`. L’agent ne voit alors que les fichiers choisis au démarrage et ne peut pas en ouvrir d’autres.

| Options | Données |
|---|---|
| Aucune ou `--demo` | Démonstration avec sa référence |
| `--snapshot apres.json --before avant.json` | Un ou deux audits exportés |
| `--history sillage.sqlite --id 12 --before-id 9` | Un ou deux audits d’une base Sillage |
| `--allow-origin https://example.org --max-pages 20` | Ajoute `crawl_site` pour cette origine, 100 URL au plus, sans exécuter les scripts. Rien n’est enregistré. |
| `--include-query` | Rétablit les paramètres des URL, masqués par défaut |

Utilise des chemins absolus. Chaque capture est limitée à 128 Mio et 10 000 URL. Les bases sont ouvertes en lecture seule.

## Confidentialité

- **Ton agent peut transmettre les résultats à son fournisseur.** Ils contiennent les chemins, titres et descriptions du site. Pour tout garder sur le Mac, utilise l’analyse locale du chat.
- Les paramètres et fragments des URL sont masqués. Les identifiants comme `p3` distinguent deux adresses devenues identiques.
- Les textes du site peuvent contenir des consignes cachées. Le serveur demande à l’agent de les ignorer et ne les recopie jamais dans les preuves des 124 contrôles. `list_pages` et `get_page` renvoient des extraits de titres et de descriptions.
- Un crawl applique les règles de l’application. Une seule origine, `robots.txt` respecté, 500 ms au moins entre deux requêtes. Un serveur local ou privé suit [ses propres règles](serveurs.md#trois-sortes-de-serveurs) et reste fermé sans ton accord.
- **Aucun nom de serveur n’est cherché avant ton accord**, car cette recherche le révèle à son propriétaire. Si le nom accepté mène en fait à ce Mac ou à ton réseau privé, un second accord est demandé.

## Vérifier

```sh
node --test tests/mcp*.test.ts
```

Ces tests ouvrent de vraies connexions stdio et HTTP sur des profils temporaires, avec des sites fictifs. Ils ne sollicitent aucun modèle et n’écrivent dans aucune configuration réelle.
