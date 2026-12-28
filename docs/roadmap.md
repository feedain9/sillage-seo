# Feuille de route

**La version 0.5, en bêta, ajoute l’audit technique complet et les agents au parcours de la 0.4, de la découverte d’une erreur à sa vérification.** Les [versions publiques](https://github.com/feedain9/sillage-seo/releases) ciblent les Mac Apple Silicon. Les paquets de test sont signés localement. Les pistes de la prochaine étape restent à prioriser avec les utilisateurs.

## 0.1 · Du crawl au diagnostic vérifiable

Le premier parcours comprend le crawl HTML public, la fiche de page, les sources et cibles des liens, les filtres techniques, la recherche, l’historique, l’export JSON et deux adaptateurs IA facultatifs. La [démonstration](../README.md#essayer-en-une-minute) fournit un cas reproductible sans réseau.

Pour la validation produit, faire essayer le même problème de liens cassés à un consultant SEO et à un développeur. Mesurer le temps avant identification des bonnes pages sources et le nombre de faux diagnostics. Vérifier si chacun sait distinguer une cible absente de l’échantillon d’une cible correctement vérifiée.

## 0.2 · Comparaison et non-régression

| Parcours livré | Vérification |
|---|---|
| Rouvrir un audit de la 0.1 | Migration de trois audits fictifs, conservation des identifiants, dates et captures JSON, indexation des liens. Les anciennes limites inconnues restent absentes. |
| Comparer deux visites de la même URL de départ | Affichage des sources, des cibles et des observations datées. Un lien retiré peut être distingué d’une cible rétablie. Les dates inversées sont refusées lorsqu’elles sont connues. |
| Filtrer par évolution | La démo montre deux nouveaux liens vers une même 404, deux persistants et deux résolus. Un audit tronqué permet de tester l’état « non vérifié ». |
| Interroger le chat | « Quelles nouvelles pages en 404 ? » donne une page. « Quels liens vers des 404 sont nouveaux ? » donne deux liens. Les preuves et le verdict sont calculés localement. |
| Enregistrer et rejouer un contrôle | Dix contrôles, seuil de nouvelles anomalies, export et relecture d’une règle JSON. La commande `check` sépare succès, régression, couverture insuffisante et erreur technique. |
| Partager le rapport | Export JSON ou CSV avec le verdict, les observations, les réserves et la méthode de vérification. Les paramètres des URL sont masqués par défaut. Les cellules CSV susceptibles de lancer une formule sont neutralisées. |

La [règle d’exemple](../examples/aucune-nouvelle-404.json) est exécutable. Les deux audits sont choisis au moment de la vérification pour permettre de réutiliser la règle sur plusieurs sites.

```json
{
  "version": 1,
  "name": "Aucun nouveau lien vers une 404",
  "check": "links404",
  "threshold": 0
}
```

Depuis la racine du dépôt, `node src/cli.ts check --demo examples/aucune-nouvelle-404.json` renvoie 1. Avec un seuil de 2, le même exemple renvoie 0. Sur un site réel, conserver le [rapport complet](../README.md#automatiser-un-contrôle) pour comprendre chaque résultat incertain avant de valider une livraison.

## 0.3 · Maillage, couverture et reprise

| Fonction livrée | Validation reproductible |
|---|---|
| Jusqu’à 10 000 URL et reprise SQLite | `npm run benchmark` interrompt le parcours synthétique à mi-chemin puis vérifie la file, les liens, la sauvegarde et la relecture. Le test de bureau vérifie une fermeture complète. |
| Rendu JavaScript dans Chromium | Un script et des données JSON de même origine ajoutent un titre et un lien. Le test contrôle aussi l’isolation de la session, l’annulation et les restrictions de requêtes. |
| Sitemaps XML, fichiers gzip et index | La démo déclare 15 URL, dont une sans lien entrant observé. Les tests couvrent les erreurs de lecture, les cycles, les limites et les exclusions. |
| Maillage interactif | Recherche d’une page, recentrage sur une source ou une destination, navigation par groupes et ouverture de la fiche depuis le graphe. |
| Chaînes, boucles et textes identiques | Une chaîne de deux sauts, une boucle, deux pages au texte identique. Un test dédié traverse une chaîne de 10 000 URL. |

Les [mesures et plafonds](performance.md) précisent les conditions de l’essai. La détection des doublons recherche une égalité du texte normalisé. La vue de maillage représente les voisins directs d’une URL. Les deux fonctions sont disponibles dans l’application et les résultats d’analyse dans `insights`.

### Prochain essai produit

Tester deux déploiements autorisés, avec le même périmètre et le même mode de rendu. Mesurer la fréquence des contrôles incertains, le coût des ressources JavaScript, les coupures liées aux plafonds et le temps nécessaire pour vérifier les corrections. Évaluer ensuite les améliorations suivantes.

- Importer des listes d’URL. Rapprocher les URL de deux modes de rendu avec une correspondance explicite.
- Réduire le volume de données transféré à l’interface pour les sites denses et mesurer la latence sur les plus gros rapports.

## 0.4 · Questions composées et connecteurs

| Fonction livrée | Scénario de vérification |
|---|---|
| [Chat de données et Ollama](chat.md) | Afficher les deux pages 200 sans description à plus d’un clic. Contrôler les lignes du tableau et demander une explication à un modèle local. |
| [Serveur MCP](mcp.md) | Depuis un client en stdio, vérifier les deux régressions de liens sur les captures fictives, puis ouvrir une capture JSON ou SQLite. |
| [Search Console, GA4 et PageSpeed](google.md) | Comparer les sources par URL, vérifier la période et l’appareil, exporter les mesures et déconnecter la session. |
| [Audit GEO](geo.md) | Identifier les deux refus pour OAI-SearchBot sur la démo et retrouver une erreur de syntaxe JSON-LD. |
| [Planification](automatisation.md) | Vérifier le rattrapage d’une visite manquée et l’archivage. |
| [Rapports](rapports.md) | Préparer et relire le même bilan en HTML et PDF hors ligne. |

## 0.5 · Audit technique et agents

Livrée en bêta dans [Sillage Native](native.md). La version classique la recevra avec sa prochaine publication.

| Fonction livrée | Scénario de vérification |
|---|---|
| [Audit technique de 124 contrôles](audit.md) | Sur la démonstration, ouvrir **Liens internes** et retrouver les quatre liens vers `/lampe-iris` et `/catalogue.pdf`. Un site sans défaut ne déclenche aucune règle dans les tests et chacune a son cas en défaut. |
| Contenus proches, canoniques contradictoires, hreflang non réciproques, images sans alternative | Mêmes tests, avec deux moteurs qui doivent relever les mêmes signaux. |
| Images, CSS et JavaScript | Sur la démonstration, ouvrir **Images** et retrouver l’image introuvable et la photo de 1,8 Mio. Un test suspend la visite pendant un fichier et la reprend sans redemander les autres. |
| [Agents par projet](mcp.md) | Installer une fois, autoriser un site dans un worktree, le retrouver dans un autre et retirer l’accès sans reconnexion. |
| [Serveur local ou préproduction](serveurs.md) | Corriger un lien cassé sur un serveur local, l’explorer, puis retrouver le lien dans les problèmes résolus par rapport au site en ligne. |
| [Rendu JavaScript dans WebKit](architecture.md#rendu-javascript) | Explorer une application Vite locale avec **Rendu JavaScript**, puis retrouver ses titres et ses liens. Les deux applications passent les mêmes pages d’essai, dont celles qui tentent de joindre un autre serveur. Demander ensuite à un agent d’auditer la même application et retrouver les mêmes pages. |
| [Crawls des agents dans l’historique](mcp.md#retrouver-ses-crawls) | Fenêtre ouverte, demander un crawl à un agent. L’audit apparaît avec le nom de l’agent, s’ouvre et se compare au dernier audit complet du site. |
| [Mesures Google dans Sillage Native](google.md) | Sur la démonstration, trier par sessions puis exporter le tableau. Sur un audit réel, importer un accès, refuser l’envoi, puis l’accepter. Rien ne part avant l’accord. |

## Pistes pour la suite

1. **Une seule application.** Porter dans Sillage Native le PDF et les visites planifiées. Elle remplacera alors la version classique.
2. **Préproductions protégées.** Explorer une préproduction derrière un mot de passe, la protection de Vercel ou Cloudflare Access, sans enregistrer l’identifiant dans un audit ni le montrer à un agent.
3. **Du constat au correctif.** Un agent peut déjà relier un constat au code du dépôt. Mesurer la justesse de ce lien sur plusieurs gabarits, puis proposer une demande de fusion vérifiée par un nouveau crawl.
4. **Qualité des mesures.** Confronter les rapprochements à des propriétés Google autorisées et étudier CrUX en distinguant données de terrain et tests de laboratoire.
5. **Surveillance.** Étudier un service macOS facultatif pour les visites lorsque la fenêtre est fermée, et les notifications de régression.
6. **Assistant.** Mesurer les erreurs d’interprétation du français. Proposer le partage de passages choisis avec aperçu et vérifier la résistance aux consignes insérées dans les pages.

## Distribution et maintenance

Pour passer des paquets de test à une distribution vérifiée par Apple, préparer la signature Developer ID et la notarisation. Installer le DMG sur un Mac vierge, vérifier la mise à niveau de la base et la désinstallation. Publier les empreintes des fichiers avec chaque version. Étendre ensuite le support à Windows et Linux après adaptation des chemins d’exécutables, de l’annulation des processus et des installateurs.

Chaque nouvelle règle doit disposer d’un cas valide, d’une anomalie, d’un résultat inconnu et d’une preuve associée. La [matrice produit](produit.md) précise les scénarios d’adoption. L’[architecture](architecture.md) décrit les limites actuelles.
