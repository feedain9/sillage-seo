# Poser une question au crawl

Pour essayer la démonstration sans appel à un modèle, choisir **Mode de réponse → Analyse locale** en bas à gauche du champ de question. Essayer ensuite les formulations suivantes.

| Question | Ce que l’on peut vérifier |
|---|---|
| Quelles pages 200 sans description à plus de 1 clic ? | Deux URL, `/assises` et `/banc-aube`, aux profondeurs 2 et 3 |
| Qui pointe vers /lampe-iris ? | Les deux pages sources de ce lien cassé |
| Top 3 des pages avec le plus de liens entrants | Les trois premiers résultats dans l’ordre du classement |
| Montre les 301 | Les deux redirections permanentes correspondantes |
| Quelles pages ont des erreurs JSON-LD ? | Le signal sur `/le-bois` |
| Qu’est-ce qui a changé ? | La santé, à 61 %, puis les problèmes et les pages qui ont changé depuis l’audit précédent. **Voir le suivi** ouvre l’[écran correspondant](suivi.md) |
| Quels liens internes ajouter ? | Six liens vers trois pages. **Voir les liens à ajouter** ouvre [la liste](maillage.md) |
| Quelles sont les opportunités SEO ? | Les lignes de la démonstration après avoir ouvert **Outils → Google** |

![Deux questions sur la démonstration et le classement des trois premières pages](requete.png)

La santé, les problèmes apparus ou résolus et les liens à ajouter suivent le [tri](tri.md) du site. Les réponses sur les pages donnent toutes les lignes, même celles que l’on ignore.

Chaque réponse conserve son propre bouton de résultats. L’utiliser pour retrouver les lignes après une autre question. La recherche réduit ces lignes, la croix retire la sélection et un clic sur une ligne ouvre les détails. Les règles reconnaissent des constructions françaises et des critères précis. Chaque question est analysée séparément. Vérifier les filtres interprétés, surtout avec une formulation ambiguë ou des données partielles.

## Lire et copier les réponses

Sous **Interprétation IA**, le chat affiche le Markdown de la réponse. Les titres, listes, cases à cocher, citations, tableaux et extraits de code restent lisibles dans le volet latéral. Faire défiler un tableau large ou une longue ligne de code horizontalement dans son cadre.

Le bouton de copie à droite du nom de l’assistant conserve le Markdown d’origine. Celui d’un bloc de code copie uniquement le code. Survoler un lien HTTP ou HTTPS pour vérifier sa destination, puis cliquer pour copier son adresse. Les images distantes ne sont pas téléchargées et le HTML reste du texte.

Les questions, les données du crawl et les réponses de l’**Analyse locale** conservent leurs caractères d’origine. Si le formatage échoue ou si une réponse dépasse 32 768 caractères UTF-16, le chat affiche le texte intégral sans mise en forme.

![Réponse simulée sur les redirections de la démo, avec texte en gras, tableau et liste numérotée](markdown.png)

## Utiliser sa session sur le Mac

Au premier démarrage, le chat interroge les logiciels installés sur le Mac. Cette vérification ne demande aucune génération. L’application n’a pas de formulaire de clé ou de mot de passe. Elle lance le programme officiel qui gère sa propre connexion. Chaque envoi à un fournisseur peut consommer du quota sur le compte utilisé.

| Mode choisi | Au prochain démarrage |
|---|---|
| Automatique | Codex si connecté, sinon Claude Code si connecté. Sans session disponible, les règles locales répondent. |
| Codex ou Claude Code | Le logiciel choisi est conservé. Si sa session est indisponible, le chat reste en local jusqu’à la reconnexion. |
| Analyse locale | Aucun modèle requis. Les états des logiciels sont vérifiés seulement si on ouvre le menu. |

Cliquer sur le modèle ou **Analyse locale** en bas à gauche du champ de question. Ouvrir **Mode de réponse** pour choisir un logiciel ou **Automatique**. La flèche circulaire actualise les connexions et les modèles. Si un logiciel installé est déconnecté, le sélectionner, copier sa commande de connexion, la lancer dans le Terminal et suivre les indications du logiciel. Revenir dans Sillage puis cliquer sur **Vérifier** si nécessaire. Pour changer de compte, effectuer l’opération dans le logiciel concerné.

| Programme | Vérifier dans le Terminal | Ouvrir une session |
|---|---|---|
| [Codex](https://developers.openai.com/codex/auth/) | `codex login status` | `codex login` |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude auth status` | `claude auth login` |

Ne jamais publier la sortie brute des commandes d’état, qui peut contenir des informations de compte. Le menu de connexion indique la version du logiciel et son état de connexion. Il masque les identifiants de compte. Un logiciel connecté peut encore refuser une demande selon son quota, sa version ou la politique de l’organisation. Les [conditions d’Anthropic](https://code.claude.com/docs/en/legal-and-compliance) s’appliquent à l’utilisation de Claude Code.

### Si le Terminal et Sillage affichent des états différents

Si `claude auth status` confirme la connexion dans le Terminal, garder la session existante. Avec la version 0.4.2 ou ultérieure, ouvrir le sélecteur et actualiser les connexions. Sur macOS, Sillage transmet à Claude Code la variable système `USER` nécessaire à la reconnaissance du compte. Aucun jeton ni nom de compte n’est renvoyé à la fenêtre.

Vérifier l’emplacement du CLI avec `command -v codex` ou `command -v claude`. Depuis le Finder, Sillage cherche dans les emplacements habituels de macOS, Homebrew, `~/.local/bin`, `~/.npm-global/bin`, Volta, Bun et les liens courants NVM ou fnm. Un alias défini dans le shell n’est pas un exécutable. Pour un profil personnalisé, lancer l’exécutable de Sillage depuis un environnement qui définit `CODEX_HOME` ou `CLAUDE_CONFIG_DIR` avec un chemin absolu. Seul le logiciel concerné reçoit son propre chemin de profil. Les clés d’API ou jetons du shell ne sont pas transmis aux processus.

## Choisir le modèle et la réflexion

1. Cliquer sur le bouton en bas à gauche du champ de question. Dans le menu, choisir l’onglet **Claude Code** ou **Codex**. La consultation d’un autre catalogue conserve le modèle actif.
2. Saisir une partie du nom et cliquer sur un modèle. Au clavier, utiliser les flèches puis **Entrée**, ou **⌘1** à **⌘9** pour les neuf premières lignes visibles dans les résultats. Le choix du modèle active son fournisseur. L’étoile d’une ligne ajoute ou retire un favori. L’onglet étoile rassemble les favoris des sessions connectées.
3. Déplacer le curseur pour modifier la **Réflexion**, à la souris ou avec les flèches. Le libellé affiche le niveau demandé. **Auto** suit la valeur du logiciel lorsqu’elle est connue. La flèche à côté du niveau rétablit l’effort par défaut. Changer de modèle le rétablit aussi. Le curseur apparaît uniquement si le modèle annonce des niveaux de réflexion compatibles.
4. Cliquer dans le champ de question pour fermer le menu. **Échap** efface d’abord une recherche en cours, puis ferme le menu. Vérifier le modèle et l’effort affichés. Pour retrouver les deux URL de la démonstration sans contacter le fournisseur, choisir **Analyse locale** avant d’envoyer **Montre les 301**.

![Exemple de catalogue fictif dans le menu du chat](modeles.png)

Sillage garde les choix de chaque logiciel sur ce Mac, même après redémarrage. La flèche circulaire **Actualiser les modèles** relit la liste, par exemple après un changement de compte. La flèche de retour **Rétablir les réglages du CLI** retire les deux réglages pour le logiciel actif. Si un choix enregistré disparaît, l’envoi reste bloqué jusqu’à l’actualisation, la sélection d’une autre valeur ou la réinitialisation.

Un effort plus élevé peut allonger l’attente et consommer davantage de quota. L’option **Réflexion** règle l’effort demandé au modèle. Sillage affiche la réponse finale et les réglages demandés. Le service peut adapter ou refuser une demande selon le modèle, le compte et les politiques de l’organisation. Le raisonnement interne reste privé.

Les modèles viennent du [catalogue Codex](https://developers.openai.com/codex/app-server/) ou des [informations de modèle de Claude Code](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo). Sillage filtre les noms de passerelles privées et les identifiants personnalisés. En cas d’indisponibilité du catalogue, les valeurs par défaut restent utilisables. Pour Claude Code, des alias génériques sont aussi proposés, avec un avertissement. Les niveaux de réflexion restent désactivés jusqu’au retour du catalogue. Voir les [paramètres de Codex](https://developers.openai.com/codex/config-reference/) et les [niveaux d’effort de Claude Code](https://code.claude.com/docs/en/model-config#adjust-effort-level).

### Envoyer une question

Le destinataire est indiqué sous le champ. **Entrée**, le bouton **Envoyer** ou un clic sur une suggestion transmettent directement la question et les compteurs au logiciel actif. **Maj + Entrée** ajoute une ligne. Tout texte collé dans la question fait partie de l’envoi. Sillage ne joint automatiquement ni les URL, ni le HTML, ni les échanges antérieurs.

**Arrêter** interrompt une demande en cours. Une demande refusée ou interrompue n’est jamais rejouée chez un autre fournisseur. Pour rester sur le Mac, choisir **Mode de réponse → Analyse locale** avant de poser la question.

## Comprendre un refus ou une interruption

L’alerte apparaît dans le chat et la question reste modifiable. **Analyse locale** traite cette question sur le Mac. Si l’autre logiciel est connecté, **Passer à Codex** ou **Passer à Claude Code** peut être proposé. Cette action ne transmet rien. Pour utiliser la nouvelle session, relire la question puis cliquer sur **Envoyer**.

| Message | Action |
|---|---|
| Quota d’utilisation atteint | Attendre le renouvellement ou choisir l’autre logiciel. L’alerte affiche l’heure locale si le fournisseur donne un horodatage exploitable. |
| Limite de requêtes atteinte | Attendre le délai indiqué. Une erreur HTTP 429 seule ne permet pas de déduire le solde de l’abonnement. |
| Crédits insuffisants ou plafond de dépenses atteint | Vérifier les crédits ou la facturation du compte concerné. |
| Session absente ou expirée | Suivre la commande proposée dans le Terminal puis actualiser la connexion. |
| Accès refusé | Vérifier les droits du compte et les restrictions de l’organisation. |
| Modèle ou niveau indisponible | Actualiser le catalogue, choisir une valeur disponible ou rétablir les réglages du logiciel. |
| Connexion impossible ou service indisponible | Vérifier le réseau ou attendre le rétablissement du service. |
| Délai dépassé, contexte dépassé ou réponse trop volumineuse | Alléger la question, réduire l’effort ou demander une réponse courte. |
| Configuration incompatible ou réponse inexploitable | Vérifier la version et le fonctionnement du logiciel dans le Terminal. |

Une demande annulée remet le texte dans le champ. L’arrêt d’une génération en cours ne garantit pas que le fournisseur annule son décompte. Sillage ne mesure pas le quota restant avant la demande et ne relance jamais une génération après un refus.

## Utiliser Ollama

Installer [Ollama](https://ollama.com/download/mac) séparément. Avec le service local actif, télécharger un modèle compatible avec la mémoire disponible. Par exemple, pour un essai léger dans le Terminal, lancer `ollama pull qwen2.5:0.5b`. Ce petit modèle convient à un essai de connexion. Vérifier ses explications avec les observations locales avant d’agir.

1. Ouvrir le menu, puis **Mode de réponse → Autres modèles → Ollama**. Le mode automatique ne teste pas le serveur Ollama.
2. Sélectionner un modèle installé et poser une question.
3. Comparer le commentaire fourni par le modèle aux URL sélectionnées par Sillage.

Le connecteur interroge [la liste des modèles](https://docs.ollama.com/api/tags) sur `127.0.0.1:11434`. Il écarte les modèles marqués distants ou cloud et vérifie à nouveau la sélection avant [l’appel de chat](https://docs.ollama.com/api/chat). Aucun outil n’est fourni au modèle. Sillage ne suit pas les redirections. Il faut faire confiance au service qui écoute sur ce port. Pour désactiver les fonctions cloud du service, consulter la [configuration d’Ollama](https://docs.ollama.com/faq) et le réglage `OLLAMA_NO_CLOUD=1`.

Pour permettre à un client externe de consulter directement les données d’un audit, lire le [guide MCP](mcp.md). Cette opération distincte peut donner au client accès aux chemins et aux textes des pages.
