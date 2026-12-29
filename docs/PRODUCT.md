# Produit

À lire avant d’ajouter, de retirer ou de renommer une fonction. L’[analyse produit](produit.md) donne le contexte et la [feuille de route](roadmap.md) ce qui est livré ou prévu.

## Pour qui, quel problème

Une personne chargée du référencement doit retrouver les pages à corriger, donner les liens exacts à l’équipe de développement, puis vérifier la correction. Elle n’est pas toujours développeuse.

Les agents de code sont le second public. Ils lisent l’audit depuis le dépôt du site, corrigent, puis contrôlent leur correction avant la mise en ligne.

**Sillage réussit quand une correction est vérifiée**, pas quand il affiche beaucoup de problèmes.

## Ce qui tranche entre deux options

1. **Juste avant d’être complet.** Les chiffres se calculent en local, à partir de l’audit. Aucun modèle n’en produit. Une règle entre dans l’audit avec un cas correct, un défaut et un cas inconnu testés. Un site sans défaut n’en déclenche aucune.
2. **« Inconnu » est un résultat.** Une page bloquée, trop lourde ou jamais relue n’est ni cassée ni corrigée. Elle garde cet état dans la fenêtre, les exports et les réponses aux agents.
3. **Chaque constat montre sa preuve.** Une URL et une mesure que la personne peut ouvrir, jamais le texte du site. Une [idée de lien](maillage.md) n’est pas un constat. Elle cite les mots de la page à relier, et la personne relit la phrase.
4. **Tout marche sans IA et sans compte.** Un modèle explique un résultat, il n’en est pas la source.
5. **Les données restent sur le Mac.** Quand quelque chose part, la fenêtre dit vers qui. Voir [SECURITY.md](SECURITY.md).
6. **Le même résultat partout.** La fenêtre, la ligne de commande, les agents et les rapports partagent les règles de `src/`. Le [tri](tri.md) d’un site vaut partout où ses problèmes sont comptés. Les moteurs TypeScript et Rust relèvent les mêmes signaux. Une fonction absente d’un côté est annoncée dans le [guide des deux applications](native.md). Un crawl demandé par un agent rejoint le même historique que les autres, sous le nom de l’agent.
7. **Un audit enregistré reste lisible.** Une nouvelle version ouvre les anciens historiques sans changer leurs identifiants, leurs dates ni leurs captures. Trier un problème ne modifie aucun audit. Sillage n’efface jamais de lui-même un audit lancé par la personne.
8. **Le chemin court.** Lancer un crawl ou envoyer une question part sans confirmation. Seuls en demandent une la suppression, l’import de l’historique, l’envoi à Google et le premier accès d’un agent à un site ou à un serveur.

## Ce que Sillage ne fait pas

- **Vendre ou recopier des données externes.** Le trafic, les positions et les liens entrants d’Ahrefs ou de Semrush restent hors du périmètre.
- **Conclure au-delà d’un crawl.** Un constat ne prouve ni une désindexation, ni une perte de trafic.
- **Modifier un site.** Sillage n’envoie que des lectures. La correction revient à la personne ou à son agent.
- **Se cacher.** Il se présente comme `SillageBot`, même en version mobile, et respecte robots.txt sur tout site en ligne, y compris ceux dont il contrôle les liens.
- **Contenir ce qui ne lui appartient pas.** Ni programme tiers, ni résultat de décompilation, ni donnée de client. Les exemples et les tests sont fictifs.

## Mots à employer

| Dire | Pour |
|---|---|
| Site | L’adresse publique, telle que les moteurs de recherche la voient |
| Serveur | La machine locale ou la préproduction qui répond à sa place |
| Crawl, visite | Le parcours des pages |
| Audit | Le résultat enregistré de ce parcours |
| Référence | L’audit d’avant, auquel un autre se compare |
| Santé | La part des pages lues sans aucune erreur |
| Constat, preuve | Ce que dit une règle, et l’URL ou la mesure qui le montre |
| Ignoré | Un constat que la personne accepte. Il ne compte plus, et se rétablit |
| Fait | Une correction qu’elle annonce. « Corrigé » demande un audit plus récent |
| Lien à ajouter, idée | Une page en cite une autre sans la lier. C’est une piste, jamais un défaut. Elle ne compte pas dans la santé |
| Mes contrôles | Ceux qu’elle a créés pour un site, à côté de ceux de Sillage |
| Inconnu, non vérifié | Une donnée manque. Jamais « corrigé » |

## Où va Sillage

- **Une seule application.** Sillage Native fait maintenant tout ce que fait la version classique. Elle la remplacera une fois notariée par Apple. D’ici là, les deux restent publiées.
