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

## Demander une explication

**Analyse locale** fonctionne sans modèle. Pour demander un commentaire, sélectionner Codex, Claude Code ou Ollama dans le menu sous le champ. L’aperçu indique exactement la consigne et les compteurs proposés. Vérifier le texte de la question, qui peut lui-même contenir des noms, URL ou informations confidentielles. Une annulation empêche l’envoi.

## Utiliser Ollama

Installer [Ollama](https://ollama.com/download/mac) séparément. Avec le service local actif, télécharger un modèle compatible avec la mémoire disponible. Par exemple, pour un essai léger dans le Terminal, lancer `ollama pull qwen2.5:0.5b`. Ce petit modèle convient à un essai de connexion. Vérifier ses explications avec les observations locales avant d’agir.

1. Dans le menu des modes de réponse, actualiser les connexions et choisir **Ollama**.
2. Sélectionner un modèle installé, poser une question et lire l’aperçu.
3. Après confirmation, comparer le commentaire fourni par le modèle aux URL sélectionnées par Sillage.

Le connecteur interroge [la liste des modèles](https://docs.ollama.com/api/tags) sur `127.0.0.1:11434`. Il écarte les modèles marqués distants ou cloud et vérifie à nouveau la sélection avant [l’appel de chat](https://docs.ollama.com/api/chat). Aucun outil n’est fourni au modèle. Sillage ne suit pas les redirections. Il faut faire confiance au service qui écoute sur ce port. Pour désactiver les fonctions cloud du service, consulter la [configuration d’Ollama](https://docs.ollama.com/faq) et le réglage `OLLAMA_NO_CLOUD=1`.

Pour permettre à un client externe de consulter directement les données d’un audit, lire le [guide MCP](mcp.md). Cette opération distincte peut donner au client accès aux chemins et aux textes des pages.
