# Poser une question au crawl

Dans le champ de l’assistant, essayer les formulations suivantes sur la démonstration.

| Question | Ce que l’on peut vérifier |
|---|---|
| Quelles pages 200 sans description à plus de 1 clic ? | Deux URL, `/assises` et `/banc-aube`, aux profondeurs 2 et 3 |
| Qui pointe vers /lampe-iris ? | Les deux pages sources de ce lien cassé |
| Top 3 des pages avec le plus de liens entrants | Les trois premiers résultats dans l’ordre du classement |
| Montre les 301 | Les deux redirections permanentes correspondantes |
| Quelles pages ont des erreurs JSON-LD ? | Le signal sur `/le-bois` |
| Quelles sont les opportunités SEO ? | Les lignes de la démonstration après avoir ouvert **Outils → Google** |

![Deux questions sur la démonstration et le classement des trois premières pages](requete.png)

Chaque réponse conserve son propre bouton de résultats. L’utiliser pour retrouver les lignes après une autre question. La recherche réduit ces lignes, la croix retire la sélection et un clic sur une ligne ouvre les détails. Les règles reconnaissent des constructions françaises et des critères précis. Chaque question est analysée séparément. Vérifier les filtres interprétés, surtout avec une formulation ambiguë ou des données partielles.

## Utiliser sa session sur le Mac

Au premier démarrage, le chat interroge les logiciels installés sur le Mac. Cette vérification ne demande aucune génération. L’application n’a pas de formulaire de clé ou de mot de passe. Elle lance le programme officiel qui gère sa propre connexion. Le fournisseur reçoit les demandes confirmées et les décompte selon le compte utilisé.

| Mode choisi | Au prochain démarrage |
|---|---|
| Automatique | Codex si connecté, sinon Claude Code si connecté. Sans session disponible, les règles locales répondent. |
| Codex ou Claude Code | Le logiciel choisi est conservé. Si sa session est indisponible, le chat reste en local jusqu’à la reconnexion. |
| Analyse locale | Aucun modèle requis. Les états des logiciels sont vérifiés seulement si on ouvre le menu. |

Le menu sous le champ de question permet de changer de mode et d’actualiser les connexions. Si un logiciel installé est déconnecté, le sélectionner, copier sa commande de connexion, la lancer dans le Terminal et suivre les indications du logiciel. Revenir dans Sillage puis cliquer sur **Vérifier** si nécessaire. Pour changer de compte, effectuer l’opération dans le logiciel concerné.

| Programme | Vérifier dans le Terminal | Ouvrir une session |
|---|---|---|
| [Codex](https://developers.openai.com/codex/auth/) | `codex login status` | `codex login` |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude auth status` | `claude auth login` |

Ne jamais publier la sortie brute des commandes d’état, qui peut contenir des informations de compte. Le menu expose uniquement le nom et la version du logiciel, sa détection et son état de connexion. Un logiciel connecté peut encore refuser une demande selon son quota, sa version ou la politique de l’organisation. Les [conditions d’Anthropic](https://code.claude.com/docs/en/legal-and-compliance) s’appliquent à l’utilisation de Claude Code.

### Si le Terminal et Sillage affichent des états différents

Si `claude auth status` confirme la connexion dans le Terminal, garder la session existante. Avec la version 0.4.2 ou ultérieure, ouvrir le sélecteur et actualiser les connexions. Sur macOS, Sillage transmet à Claude Code la variable système `USER` nécessaire à la reconnaissance du compte. Aucun jeton ni nom de compte n’est renvoyé à la fenêtre.

Vérifier l’emplacement du CLI avec `command -v codex` ou `command -v claude`. Depuis le Finder, Sillage cherche dans les emplacements habituels de macOS, Homebrew, `~/.local/bin`, `~/.npm-global/bin`, Volta, Bun et les liens courants NVM ou fnm. Un alias défini dans le shell n’est pas un exécutable. Pour un profil personnalisé, lancer l’exécutable de Sillage depuis un environnement qui définit `CODEX_HOME` ou `CLAUDE_CONFIG_DIR` avec un chemin absolu. Seul le logiciel concerné reçoit son propre chemin de profil. Les clés d’API ou jetons du shell ne sont pas transmis aux processus.

## Choisir le modèle et la réflexion

1. Dans le menu sous le champ de question, sélectionner **Claude Code** ou **Codex**. En mode **Automatique**, les réglages correspondent au logiciel qui a été retenu. Avec **Analyse locale**, aucun modèle n’est utilisé.
2. Au-dessus du champ, ouvrir **Modèle** et choisir une entrée. Le repère **Auto** indique la valeur par défaut annoncée par le logiciel. Laisser ce réglage sur la première entrée pour que le CLI choisisse le modèle à chaque demande.
3. Ouvrir **Réflexion** pour choisir le niveau d’effort. La liste dépend du modèle. Un changement de modèle rétablit l’effort par défaut. Si le logiciel ne fournit aucun niveau pour cette entrée, la liste est désactivée.
4. Essayer **Montre les 301** sur la démonstration. Dans l’aperçu, vérifier le modèle et l’effort demandés. Choisir **Analyse locale** pour obtenir les deux URL sans envoyer la question au fournisseur.

Sillage garde les choix de chaque logiciel sur ce Mac, même après redémarrage. La flèche circulaire **Actualiser les modèles** relit la liste, par exemple après un changement de compte. La flèche de retour **Rétablir les réglages du CLI** retire les deux réglages pour le logiciel actif. Si un choix enregistré disparaît, l’envoi reste bloqué jusqu’à l’actualisation, la sélection d’une autre valeur ou la réinitialisation.

Un effort plus élevé peut allonger l’attente et consommer davantage de quota. L’option **Réflexion** règle l’effort demandé au modèle. Sillage affiche la réponse finale et les réglages demandés. Le service peut adapter ou refuser une demande selon le modèle, le compte et les politiques de l’organisation. Le raisonnement interne reste privé.

Les modèles viennent du [catalogue Codex](https://developers.openai.com/codex/app-server/) ou des [informations de modèle de Claude Code](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo). Sillage filtre les noms de passerelles privées et les identifiants personnalisés. En cas d’indisponibilité du catalogue, les valeurs par défaut restent utilisables. Pour Claude Code, des alias génériques sont aussi proposés, avec un avertissement. Les niveaux de réflexion restent désactivés jusqu’au retour du catalogue. Voir les [paramètres de Codex](https://developers.openai.com/codex/config-reference/) et les [niveaux d’effort de Claude Code](https://code.claude.com/docs/en/model-config#adjust-effort-level).

### Confirmer une question

L’aperçu indique le fournisseur, les réglages demandés, les consignes, les compteurs et la question. Vérifier tout contenu collé dans le texte. **Annuler** ferme l’aperçu sans envoi et rend la question modifiable. **Analyse locale** utilise les règles locales pour ce tour. **Envoyer** appelle le programme sélectionné et affiche son commentaire après les observations locales. Une demande refusée ou interrompue n’est jamais rejouée chez un autre fournisseur.

## Utiliser Ollama

Installer [Ollama](https://ollama.com/download/mac) séparément. Avec le service local actif, télécharger un modèle compatible avec la mémoire disponible. Par exemple, pour un essai léger dans le Terminal, lancer `ollama pull qwen2.5:0.5b`. Ce petit modèle convient à un essai de connexion. Vérifier ses explications avec les observations locales avant d’agir.

1. Sous le champ de question, ouvrir **Autres modèles → Ollama**. Le mode automatique ne teste pas le serveur Ollama.
2. Sélectionner un modèle installé, poser une question et lire l’aperçu.
3. Après confirmation, comparer le commentaire fourni par le modèle aux URL sélectionnées par Sillage.

Le connecteur interroge [la liste des modèles](https://docs.ollama.com/api/tags) sur `127.0.0.1:11434`. Il écarte les modèles marqués distants ou cloud et vérifie à nouveau la sélection avant [l’appel de chat](https://docs.ollama.com/api/chat). Aucun outil n’est fourni au modèle. Sillage ne suit pas les redirections. Il faut faire confiance au service qui écoute sur ce port. Pour désactiver les fonctions cloud du service, consulter la [configuration d’Ollama](https://docs.ollama.com/faq) et le réglage `OLLAMA_NO_CLOUD=1`.

Pour permettre à un client externe de consulter directement les données d’un audit, lire le [guide MCP](mcp.md). Cette opération distincte peut donner au client accès aux chemins et aux textes des pages.
