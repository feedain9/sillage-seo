# Planifier un crawl sur le Mac

Ouvrir **Outils → Planification**. Avec une visite réelle sélectionnée, le formulaire reprend l’URL, la limite, le mode de rendu et le sitemap. Depuis la démonstration, l’adresse reste vide. Choisir un site en ligne qu’on est autorisé à explorer, une première date dans les 12 prochains mois et un rythme quotidien ou hebdomadaire. Cliquer sur **Planifier** autorise les visites de ce site aux échéances indiquées.

Le planificateur fonctionne dans Sillage. La fenêtre doit rester ouverte, éventuellement réduite. Aucun service macOS ni démarrage à la connexion n’est installé. Après une veille ou une fermeture, une seule visite par planification en retard est rattrapée. Une visite déjà prise en charge puis interrompue est signalée comme telle. **Exécuter maintenant** relance la collecte sans déplacer une échéance future.

## Lire les résultats

Chaque visite terminée rejoint l’historique. **Ouvrir l’audit** mène au tableau. La comparaison automatique porte sur les nouveaux liens internes vers des 404, par rapport à la dernière visite antérieure de la même URL initiale et du même mode de rendu, ou à une plus large si elle compte moins de la moitié des pages. Une référence manquante ou un résultat incomplet est signalé. Pour choisir une autre référence ou un autre contrôle, ouvrir **Comparer**.

**Mettre en pause** suspend les prochaines échéances. **Réactiver** repart de la prochaine date future. **Supprimer** demande une confirmation et conserve les audits terminés. Pour effacer les audits, utiliser l’historique. Inversement, supprimer un audit n’arrête pas les futures visites du site.

## Fonctionnement local

- La base `planification.sqlite` conserve les réglages, l’échéance suivante, la date de la dernière tentative, son état et la référence éventuelle de l’audit. Les URL peuvent contenir des paramètres sensibles. Les fichiers restent dans le dossier utilisateur de Sillage.
- Une vérification a lieu peu après ouverture puis toutes les 30 secondes. Le moteur réserve l’échéance dans SQLite avant le départ. Une opération manuelle en cours diffère la visite automatique. Une seule visite peut s’exécuter à la fois. La limite est de 50 planifications.
- La date suivante suit le calendrier local du Mac. Une heure inexistante lors du passage à l’heure d’été est décalée dans la journée. L’heure de départ initiale est réutilisée le lendemain ou la semaine suivante.
- Un [serveur local ou une préproduction](serveurs.md) ne se planifie pas. Il peut être éteint à l’échéance.
- Le crawl planifié applique les mêmes limites réseau, règles robots et options de rendu que le crawl lancé à la main. Son fichier temporaire est séparé du point de reprise manuel. Un arrêt d’une visite automatique abandonne sa progression.
- Les visites planifiées n’appellent ni Google, ni Ollama, ni les assistants externes. Les résultats se consultent dans Sillage.
