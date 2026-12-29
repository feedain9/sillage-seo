# Contribuer à Sillage

Suivre la [procédure de démarrage](README.md#démarrer-depuis-le-dépôt) avec Node.js 24.13+ et npm. Lire [l’architecture](docs/architecture.md) pour distinguer les observations d’un audit, les différences entre deux audits et le verdict d’une règle.

## Vérifier hors ligne

Une fois les dépendances et Electron installés, lancer les commandes suivantes depuis la racine du dépôt. `npm run check` vérifie le format, TypeScript et les tests. `npm run format` permet de corriger la mise en forme.

```sh
npm run check
node src/cli.ts compare --demo
env -u SILLAGE_LIVE_TEST npm run test:desktop
```

Le parcours Electron utilise des profils temporaires. Il vérifie la démonstration, le chat local, les filtres, le changement de seuil, la lecture et l’écriture de règles, les exports et la migration d’une base fictive 0.1. Les tests de connecteurs utilisent des exécutables simulés. Ils vérifient les refus de quota, une limite temporaire, une session expirée et le maintien du brouillon sans nouvelle transmission. Pour l’interface, suivre le [guide visuel](docs/interface.md). Le [parcours des sessions](tooling/session-smoke.mjs) couvre les catalogues, le choix du modèle et du niveau de réflexion, l’envoi direct par clic ou au clavier, le retour aux valeurs par défaut et la persistance des préférences. Aucun compte IA n’est nécessaire pour ces vérifications.

Pour essayer un changement dans la fenêtre, avec un agent ou sur les deux moteurs, utiliser les [outils de vérification](.claude/skills/verify/SKILL.md). Ils démarrent un site fictif qui tombe en panne sur commande, sans toucher aux données du Mac.

Pour tester le comportement en intégration continue, exécuter `node src/cli.ts check --demo`. **Le code 1 est attendu** avec la règle par défaut. Deux nouveaux liens pointent vers une même cible 404. La commande `compare` produit le rapport et renvoie 0 si le traitement réussit.

## Ajouter un contrôle à l’audit technique

1. Déclarer la règle dans [`src/technical-rules.ts`](src/technical-rules.ts), avec sa gravité, son périmètre et une correction. L’évaluer dans `src/technical-page.ts`, `src/technical-graph.ts` ou `src/technical-resources.ts`. Une donnée absente donne `undefined`, donc « inconnu ». Si son constat cite une cible, la ranger dans `perTarget` ou `oneTarget`, sauf quand elle n’est qu’un exemple.
2. Si la règle demande un nouveau relevé, l’ajouter dans `src/technical-collect.ts` **et** dans `native/src/html_technical.rs`. Compléter ensuite [`tests/fixtures/technical.json`](tests/fixtures/technical.json). Le banc de parité y compare les deux moteurs.
3. Tester un cas correct, un défaut et un cas inconnu dans `tests/technical-rules.test.ts`. Un test échoue tant qu’une règle n’a pas de cas en défaut.
4. Ajouter le code dans [`docs/audit.md`](docs/audit.md). Un test compare la page aux règles.

Une condition que chaque personne réglerait à sa façon, comme le nom de sa marque dans le titre, n’a pas besoin d’une règle. Elle se crée dans la [fenêtre](docs/tri.md#créer-ses-propres-contrôles). Pour y proposer une nouvelle donnée, l’ajouter à `fields` dans [`src/own-rules.ts`](src/own-rules.ts), avec un cas inconnu testé.

La preuve cite une URL et une mesure, jamais le texte du site.

## Ajouter un filtre ou une comparaison

1. Décrire le cas utilisateur et la différence entre observation, recommandation et absence de données.
2. Ajouter des pages HTML fictives ou un graphe minimal dans `tests/`. Tester le cas normal, l’anomalie et la couverture partielle.
3. Pour un filtre d’audit, ajouter son calcul et son libellé dans `src/audit.ts`. Utiliser le même filtre pour le compteur, le tableau et la CLI.
4. Pour une comparaison, déclarer le contrôle dans `src/contracts.ts` et son unité de comptage dans `src/compare.ts`. Distinguer une cible, une page source et un couple source-cible. Vérifier les quatre états, notamment le retrait du lien sur une source relue et le cas d’une cible jamais revisitée.
5. Relier les questions reconnues au contrôle dans `src/comparison-chat.ts`. Vérifier que la fenêtre, la CLI et les exports retrouvent les mêmes lignes. Si le texte transmis à un agent évolue, mettre à jour les tests de confidentialité et la description des données envoyées.

Pour changer le seuil d’un contrôle existant, une règle JSON suffit. Les seuls champs admis sont `version` (1), `name`, `check` et `threshold`. Un fichier de règle peut peser jusqu’à 64 Kio. Tester la valeur exacte du seuil et son dépassement. Seules les lignes `new` comptent. Le dépassement donne une régression même si la couverture est partielle. Sinon, des données insuffisantes doivent produire le code 2, un succès le code 0 et une entrée invalide le code 3.

## Préserver l’historique et les exports

Toute modification du schéma SQLite doit conserver les identifiants, les dates et le texte des instantanés existants. Utiliser une transaction, tester deux ouvertures successives, la suppression en cascade et le retour en arrière en cas d’erreur. Une information absente d’un ancien audit reste inconnue. Les tests de référence sont dans [`tests/history.test.ts`](tests/history.test.ts) et [`tooling/migration-smoke.mjs`](tooling/migration-smoke.mjs).

Pour les rapports, vérifier le masquage des paramètres d’URL **après** le calcul, le maintien des observations distinctes, l’option `--include-query` et la neutralisation des formules CSV. L’export brut d’un audit contient les paramètres et les métadonnées d’origine. Employer des données fictives, même pour les tests d’erreur.

## Ajouter un fournisseur

Utiliser un protocole public ou un binaire officiel installé par l’utilisateur. Conserver l’authentification chez le fournisseur. Vérifier les conditions d’intégration de l’éditeur. Couvrir les cas de déconnexion, d’annulation, de dépassement de délai, de résultat incomplet et de refus de l’utilisateur. Les tests de routine ne doivent jamais dépenser le quota d’un compte.

## Partager une modification

Indiquer la version du système, la version de Node, les tests exécutés et les limites observées. Utiliser uniquement des exemples fictifs dans les rapports publics. Ne pas joindre de sauvegardes SQLite, exports clients, identifiants, fichiers propriétaires ou extraits décompilés. Expliquer l’origine de chaque nouvelle dépendance et vérifier sa licence.

Pour tester le parcours réel facultatif sur une page publique de l’IANA, exécuter `SILLAGE_LIVE_TEST=1 npm run test:desktop`. Ce test utilise un profil temporaire distinct et n’appelle aucun modèle.

Pour vérifier le paquet Apple Silicon, tester les deux parcours avec le binaire effectivement généré.

```sh
npm run package:mac
env -u ELECTRON_RUN_AS_NODE -u SILLAGE_LIVE_TEST node tooling/smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
env -u ELECTRON_RUN_AS_NODE node tooling/migration-smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
env -u ELECTRON_RUN_AS_NODE node tooling/workspace-smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
env -u ELECTRON_RUN_AS_NODE node tooling/google-smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
env -u ELECTRON_RUN_AS_NODE node tooling/session-smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
env -u ELECTRON_RUN_AS_NODE node tooling/triage-smoke.mjs dist/Sillage-darwin-arm64/Sillage.app
```

## Vérifier les connecteurs

`npm run test:desktop` utilise des profils jetables. Le parcours des sessions utilise deux exécutables fictifs. Il teste la sélection, l’absence de fenêtre de confirmation dans le chat, la reconnexion, le mode hors ligne et la persistance du choix. Le parcours Google simule l’import d’un jeton, l’annulation de la confirmation et les réponses des trois services. `npm run test:native` le rejoue dans la fenêtre native, avec un [Google simulé](tooling/google-fake.cjs). Le client MCP interroge le serveur compilé sur des données fictives. Les tests de routine ne demandent aucune génération à un modèle.

Pour tester Ollama sur une machine disposant du modèle local `qwen2.5:0.5b`, lancer `SILLAGE_TEST_OLLAMA=1 node tooling/workspace-smoke.mjs` après la compilation. Ce test envoie une question fixe au modèle local sur les données de démonstration. Ne jamais utiliser un profil réel ni activer cette option sur un service non maîtrisé.

## Vérifier un changement de collecte

Le script `npm run benchmark` reconstruit deux sites synthétiques de 1 000 et 10 000 URL. Il vérifie la reprise, l’intégrité du graphe et l’archivage. Comparer les résultats avec les [conditions de mesure](docs/performance.md). Un test de reprise après arrêt brutal utilise un processus enfant et une base jetable.

Le rendu JavaScript existe deux fois, dans [`desktop/render.ts`](desktop/render.ts) pour Chromium et dans [`native/render/main.swift`](native/render/main.swift) pour WebKit. Une règle changée d’un côté se change de l’autre, avec sa page dans [`tooling/render-cases.ts`](tooling/render-cases.ts). `npm run test:desktop` et `npm run test:native` y jouent les mêmes pages. Le dialogue avec WebKit existe deux fois lui aussi, dans [`crawl_render.rs`](native/src/crawl_render.rs) pour la fenêtre et dans [`webkit.ts`](src/webkit.ts) pour les agents et la ligne de commande.

Les tests de bureau incluent un cycle complet de suspension, fermeture, redémarrage et reprise. Son transport fictif est injecté dans un répertoire temporaire par le test. Aucune option de l’application distribuée ne permet d’activer ce transport.

Pour une nouvelle version, suivre le [guide de distribution](docs/distribution.md). Pour signaler une vulnérabilité, lire [SECURITY.md](SECURITY.md) avant de créer une issue.
