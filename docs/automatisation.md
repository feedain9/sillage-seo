# Planifier un crawl sur le Mac

Ouvrir **Outils → Planification**. Avec une visite réelle sélectionnée, le formulaire reprend l’adresse, la limite et les [réglages du crawl](crawl.md) de cet audit. **Options du crawl** permet de les changer. Ceux qui ne valent que pour ce site, comme une liste d’adresses, disparaissent quand on en saisit un autre. Depuis la démonstration, l’adresse reste vide. Choisir un site en ligne qu’on est autorisé à explorer, une première date dans les 12 prochains mois et un rythme quotidien ou hebdomadaire. Cliquer sur **Planifier** autorise les visites de ce site aux échéances indiquées.

Le planificateur fonctionne dans Sillage. La fenêtre doit rester ouverte, éventuellement réduite. Aucun service macOS ni démarrage à la connexion n’est installé. Après une veille ou une fermeture, une seule visite par planification en retard est rattrapée. Une visite déjà prise en charge puis interrompue est signalée comme telle. **Exécuter maintenant** relance la collecte sans déplacer une échéance future.

## Pendant une visite

Un bandeau montre au-dessus du tableau le nombre d’URL lues. **Voir** ouvre la planification, où **Arrêter la visite** l’interrompt. Sa progression est abandonnée et la prochaine échéance reste prévue.

Dans Sillage Native, tout le reste répond pendant ce temps, comme ouvrir un audit ou poser une question. Seul un crawl lancé à la main doit attendre la fin de la visite, et inversement. Sillage classique ne fait qu’une chose à la fois.

## Lire les résultats

Chaque visite terminée rejoint l’historique et la courbe du [suivi](suivi.md). **Ouvrir l’audit** mène au tableau. La référence est le dernier audit antérieur de la même URL initiale, du même mode de rendu et de la même version, mobile ou non. Un audit qui compte moins de la moitié des pages, ou une simple liste d’adresses, passe après les autres. Une référence manquante ou un résultat incomplet est signalé. Pour choisir une autre référence ou un autre contrôle, ouvrir **Comparer**.

## Être prévenu

Une visite planifiée avertit quand le site se dégrade ou ne répond plus. Un bandeau s’affiche dans la fenêtre et macOS montre une notification, sauf si Sillage est déjà au premier plan. **Voir** ouvre le [suivi](suivi.md) sur les deux audits comparés.

| Dans cet ordre | Exemple |
|---|---|
| Moins de la moitié des pages, alors que les deux visites sont allées au bout du site | « 12 URL au lieu de 40 », quand un menu ne mène plus nulle part |
| Pages passées en noindex | « 3 pages passées en noindex » |
| Pages connues que robots.txt refuse maintenant à Googlebot ou Bingbot | « Accès refusé à Googlebot ou Bingbot par robots.txt (8 pages) » |
| Nouveaux défauts de gravité **Erreur**, des plus répandus aux plus rares | « Lien interne en erreur (2 pages) » |
| Visite en échec | « Le site ne répond pas, ou son robots.txt est illisible ou demande un délai trop long. » |

L’alerte cite trois problèmes, puis compte les autres. Les avertissements et les informations restent dans le suivi. Un problème que tu [ignores](tri.md) n’alerte pas. Un contrôle que tu as créé avec la gravité **Erreur** alerte sous le nom que tu lui as donné.

- **Une alerte attend d’être vue ou fermée.** D’ici là, la visite suivante se compare au même audit, celui d’avant le problème. Sans cela, une page cassée la veille passerait pour ancienne. Si tout est réparé entre-temps, l’alerte disparaît. Elle reste après une visite partielle, ou si cet audit a été supprimé, car rien ne prouve alors la réparation.
- **Un même problème ne se répète pas chaque jour.** La notification ne revient que si son texte change.
- **Une visite en échec ne remplace pas un problème déjà signalé.** Rien ne dit qu’il a disparu.
- Dans Sillage Native, macOS demande l’autorisation d’envoyer des notifications à la première planification. En cas de refus, le bandeau reste. Le choix se modifie dans **Réglages Système → Notifications**.

## Gérer les visites

**Mettre en pause** suspend les prochaines échéances. **Réactiver** repart de la prochaine date future. **Supprimer** demande une confirmation et conserve les audits terminés. Pour effacer les audits, utiliser l’historique. Inversement, supprimer un audit n’arrête pas les futures visites du site.

## Fonctionnement local

- La base `planification.sqlite` conserve les réglages, l’échéance suivante, la date de la dernière tentative, son état, la référence éventuelle de l’audit et l’alerte pas encore vue. Les URL peuvent contenir des paramètres sensibles. Les fichiers restent dans le dossier utilisateur de Sillage.
- Une vérification a lieu peu après ouverture puis toutes les 30 secondes. Le moteur réserve l’échéance dans SQLite avant le départ. Un crawl lancé à la main diffère la visite automatique. Une seule visite peut s’exécuter à la fois. La limite est de 50 planifications.
- Une visite attend que le Mac ait un réseau, par exemple à la sortie de veille. Sillage Native attend aussi que le nom du site réponde, deux minutes au plus. Passé ce délai, la visite part et affiche son échec. L’échéance suivante reste prévue.
- Pendant un crawl, Sillage Native empêche le Mac de se mettre en veille tout seul. L’écran peut s’éteindre. Fermer le capot endort toujours le Mac.
- La date suivante suit le calendrier local du Mac. Une heure inexistante lors du passage à l’heure d’été est décalée dans la journée. L’heure de départ initiale est réutilisée le lendemain ou la semaine suivante.
- Un [serveur local ou une préproduction](serveurs.md) ne se planifie pas. Il peut être éteint à l’échéance. Un [site protégé](crawl.md#site-protégé-par-un-mot-de-passe) non plus, car Sillage n’enregistre jamais son mot de passe.
- Le crawl planifié applique les mêmes limites réseau, règles robots et réglages que le crawl lancé à la main. Son fichier temporaire est séparé du point de reprise manuel.
- Les visites planifiées n’appellent ni Google, ni Ollama, ni les assistants externes. Une alerte ne quitte pas le Mac.

## Reprendre les visites de Sillage classique

Dans Sillage Native, **Historique → Importer les audits** copie aussi les visites planifiées. Elles arrivent en pause, pour qu’un site ne soit pas visité deux fois. **Réactiver** chacune, puis la mettre en pause dans Sillage classique. Un nouvel import ne crée pas de doublon.
