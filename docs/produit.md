# Sillage — analyse produit

**La première tâche à réussir est de retrouver les pages à corriger.** Si une fiche produit renvoie une erreur 404, la personne chargée du SEO doit pouvoir identifier les pages qui y envoient encore du trafic, transmettre ces liens à l’équipe de développement et vérifier la correction après publication.

L’hypothèse à tester est qu’un échange en français, relié aux résultats exacts du crawl, raccourcit ce travail. Le test doit aussi fonctionner quand aucun service d’IA n’est disponible. Les fonctions décrites comme cibles ci-dessous sont des propositions produit.

## Ce qui existe déjà

Comparaison de la documentation publique consultée le 20 décembre 2026. Les capacités sont celles qu’annoncent les éditeurs et les mainteneurs. Les performances et la qualité des réponses restent à mesurer sur les mêmes sites.

| Produit | Capacités documentées | Conséquence pour Sillage |
|---|---|---|
| Screaming Frog SEO Spider | La [version 24](https://www.screamingfrog.co.uk/blog/seo-spider-24/) introduit le pilotage par MCP et les comparaisons automatiques. La [version 25](https://www.screamingfrog.co.uk/blog/seo-spider-25/) étend la configuration et le diagnostic par un assistant. L’outil sait déjà [rapprocher les URL de deux environnements](https://www.screamingfrog.co.uk/seo-spider/tutorials/how-to-compare-crawls/) et [interroger plusieurs fournisseurs IA](https://www.screamingfrog.co.uk/seo-spider/tutorials/how-to-crawl-with-chatgpt/). | Comparer le temps entre une alerte et une correction vérifiée. Le nombre de modèles compatibles explique peu la valeur du produit. |
| [Scouter](https://github.com/lokoe-mehdi/scouter) · MIT | Assistant intégré Dr. Brief, serveur MCP, catégorisation des pages. L’architecture documentée s’appuie sur PostgreSQL et ClickHouse. | Référence pour une équipe qui partage ses audits. Sur un Mac individuel, mesurer le temps d’installation et le nombre de services à administrer. |
| [OpenSpider](https://github.com/wojcikdominik/openspider) · Apache-2.0, marque et logo exclus | Application Rust et Tauri, stockage SQLite par crawl, CLI et serveur MCP en lecture seule par défaut. Des agents comme Codex et Claude peuvent interroger les résultats. | Candidat prioritaire à un essai d’import ou d’intégration avant d’investir dans un second moteur de rendu JavaScript. |
| [SiteOne Crawler](https://github.com/janreges/siteone-crawler) · MIT | Automatisation en ligne de commande et rapports IA structurés par page en JSON et HTML. | Candidat pour alimenter Sillage à partir de crawls existants. Vérifier si ses exports conservent les liens source-cible et les motifs d’exclusion nécessaires à l’audit. |

Trois usages de l’IA méritent des commandes distinctes. Un **chat intégré** répond dans Sillage. Un **serveur MCP** expose des opérations à un assistant externe. Un **traitement par page** applique une même consigne à un ensemble de documents. Le premier se teste avec une question sur un crawl existant. Le dernier demande aussi une estimation du volume envoyé et du coût avant lancement.

## Construire, importer ou contribuer

Pour le premier essai, un moteur HTML indépendant permet de vérifier chaque étape sur un petit site connu. L’équipe maîtrise la définition des observations, les règles de comptage et les informations que reçoit un agent. Elle assume aussi la maintenance du protocole HTTP, des redirections, des directives d’exploration et du traitement des erreurs.

Avant d’augmenter fortement la taille des crawls ou d’intégrer Chromium, comparer le moteur local, un import OpenSpider et un import SiteOne sur le même corpus de test. Vérifier les URL demandées, codes observés, liens internes, redirections, blocages et limites de parcours. Relever les données perdues à l’import, le temps de traitement, la mémoire maximale et les dépendances nécessaires sur Mac. Si un import conserve les preuves indispensables, privilégier un adaptateur. Si une lacune est utile à tous les consommateurs de l’outil amont, proposer une contribution à ce projet.

La base publique de Sillage doit rester indépendante. Utiliser des exemples synthétiques et les standards publiés pour les tests. Documenter l’origine et la licence de tout composant réutilisé. Garder hors du dépôt les données des clients, les programmes tiers installés et les résultats de leur décompilation.

## Matrice des décisions à prendre en charge

| Utilisateur et décision | Question type | Preuve attendue | Risque à éviter |
|---|---|---|---|
| Consultant SEO, préparer un ticket | Quelles pages pointent vers des 404 ? | URL des sources, cible, statut mesuré et identifiant du crawl | Confondre cibles en erreur et pages à modifier |
| Responsable e-commerce, valider une catégorie | Quelles fiches portent une directive `noindex` ? | URL, directive observée et provenance HTML ou en-tête HTTP | Présenter une directive comme une preuve d’absence dans Google |
| Équipe éditoriale, corriger des titres | Quelles pages partagent le même titre ? | Groupes d’URL et règle de normalisation appliquée | Déduire qu’un titre identique implique un contenu dupliqué |
| Développeur, accepter une livraison | Quels liens fonctionnaient avant la mise en ligne et échouent maintenant ? | Paire de crawls comparables, source, cible et deux statuts | Classer une URL non revisitée comme corrigée |
| Agence, partager un diagnostic | Puis-je transmettre ce résultat sans exposer l’audit complet ? | Extrait limité aux lignes utiles, paramètres sensibles masqués, date et règle | Transmettre du HTML privé, des identifiants ou des données d’un autre client |

Une URL bloquée par `robots.txt` reste de statut inconnu pour cette visite. [Google explique](https://developers.google.com/search/docs/crawling-indexing/block-indexing) qu’un robot empêché de lire la page peut ignorer son `noindex`. Un crawl HTML seul ne voit pas non plus les liens exclusivement créés [lors du rendu JavaScript](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics). Ces deux limites doivent apparaître dans les réponses concernées.

## Un scénario de référence

Dans un site fictif, `/boutique` et `/guides` contiennent chacune un lien vers `/produit/bleu`. Cette cible répond 404. La page `/archives` est bloquée par les règles d’exploration.

> **Quelles pages faut-il corriger ?**
>
> Deux pages vérifiées, `/boutique` et `/guides`, pointent vers une même cible en erreur, `/produit/bleu` (404). Le contenu de `/archives` n’a pas pu être vérifié.

Cette réponse illustre le comportement recherché. Une ligne de preuve représente un couple source-cible distinct. Répéter le même lien dans le pied de page et dans le corps du document conserve un seul couple. Une troisième page pointant vers la même cible augmente le nombre de sources, sans augmenter le nombre de cibles en erreur.

Trois prolongements forment un même parcours produit.

1. **Vérifier.** Sélectionner le chiffre « deux » ouvre les deux sources du crawl utilisé. Le filtre reste attaché à cet audit même après un nouveau crawl. Les nombres sont calculés localement. Un modèle peut suggérer une correction sous réserve de connaître l’URL de remplacement.
2. **Rejouer.** Enregistrer la question sous forme de règle lisible, avec son périmètre, la version de la règle et le mode de rendu. Rejouer la règle sur le même jeu de données doit rendre exactement les mêmes couples, quel que soit le fournisseur IA.
3. **Prévenir une régression.** En intégration continue, signaler un couple dont la cible est passée de 200 à 404. Pour une cible absente du nouveau parcours, afficher « non vérifiée » et préciser la cause connue. Distinguer également un lien réellement retiré d’une page source qui n’a pas été relue.

## Comment décider si le produit mérite d’être adopté

Faire réaliser ce scénario avec l’outil habituel du participant puis avec Sillage, en alternant l’ordre d’un participant à l’autre. Utiliser deux variantes équivalentes du site pour réduire l’effet de mémorisation. Conserver les mesures avec le consentement des participants, sans collecte automatique des URL clientes.

| Critère | Mesure proposée | Décision associée |
|---|---|---|
| Exactitude | Comparer sources, cibles et statuts à un résultat attendu écrit à la main. Introduire une page bloquée, un délai dépassé et une limite de parcours. | Chaque écart de comptage ou conclusion infondée doit être corrigé avant d’automatiser un verdict. |
| Temps utile | Chronométrer du lancement jusqu’au ticket correctement documenté. Séparer installation, crawl et interprétation. | Si l’assistant ne fait pas gagner de temps à exactitude égale, améliorer d’abord le filtrage et les preuves. |
| Confiance | Demander au participant de retrouver le lien fautif et d’expliquer ce qui reste inconnu. | Une réponse impossible à justifier indique une lacune de présentation ou de couverture. |
| Autonomie | Rejouer le test sans connexion à un modèle, puis avec chaque connecteur disponible. Examiner le contexte envoyé. | Même constat local dans tous les cas. Toute transmission inattendue bloque l’activation du connecteur. |
| Réutilisation | Lors du déploiement suivant, observer si l’équipe reprend la règle et vérifie le correctif sans refaire l’analyse à la main. | C’est le signal principal pour investir dans les comparaisons et les intégrations de livraison. |
