# Signaler une vulnérabilité dans Sillage

**Gardez les détails confidentiels.** Ne publiez ni scénario de reproduction ni correctif révélant la faille dans une issue, une discussion ou une demande de fusion.

## Comment prévenir les mainteneurs

1. Utilisez le [signalement privé de Sillage](https://github.com/feedain9/sillage-seo/security/advisories/new) ou cherchez **Report a vulnerability** dans l’onglet de sécurité du dépôt. Si ce bouton est disponible, utilisez le [formulaire privé de GitHub](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).
2. Si le formulaire est absent, demandez aux mainteneurs d’ouvrir un canal privé. Une issue publique peut se limiter à « Pouvez-vous indiquer un moyen de vous contacter en privé pour une question de sécurité ? ». Attendez de disposer de ce canal pour transmettre le rapport.

## Que transmettre en privé

- La version de Sillage ou le commit, le système et le mode de lancement.
- Le composant concerné, les conditions nécessaires et l’impact observé.
- Les étapes minimales pour reproduire le problème dans un environnement autorisé avec des données fictives.

Remplacez les noms de domaine, chemins et paramètres réels, même si les paramètres sont masqués dans un rapport de comparaison. Les audits bruts, la base SQLite, les captures d’écran et les journaux des connecteurs peuvent contenir des informations confidentielles. Ne joignez aucun fichier client, cookie, jeton ou identifiant de connexion.

## Avant de signaler

Le [modèle de menace](docs/SECURITY.md) dit ce que Sillage protège, ce que chaque protection laisse passer et les risques déjà acceptés.
