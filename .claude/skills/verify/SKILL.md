---
name: verify
description: "Vérifie un changement de Sillage en le lançant et en essayant de le casser. À utiliser avant de livrer tout changement de comportement, pas pour la doc ou les tests seuls."
---

Chaque outil ci-dessous construit le code présent, démarre son propre [site fictif](site.mjs) sur un port libre et travaille dans un dossier temporaire. L’application installée, son historique, ses autorisations et les comptes d’IA du Mac ne sont jamais touchés. Rien ne sort de l’ordinateur.

Dans un worktree neuf, lancer d’abord `npm ci && npm exec -- install-electron` (moins d’une minute).

## 1. Lancer ce que le changement touche

Depuis la racine du dépôt, avec `V=.claude/skills/verify`.

| Fichiers modifiés | Commande | Durée |
|---|---|---|
| `desktop/` | `node $V/fenetre.mjs` | 1 s + le scénario |
| `native/`, `desktop/native-*` | `node $V/fenetre.mjs --native` | 30 s après un changement, 3 min la première fois : lui donner un délai de 10 min |
| Crawl, lecture du HTML, robots, sitemap, réseau, en TypeScript ou en Rust | `node $V/moteurs.mjs` | 10 s |
| Rendu JavaScript, `desktop/render.ts`, `native/render/`, `native/src/crawl_render.rs`, `src/webkit.ts` | `node $V/moteurs.mjs --rendu`, puis `node tooling/render-smoke.mjs` et `node tooling/native-render-smoke.mjs` | 15 s, 30 s et 15 s |
| `src/mcp*`, règles de l’audit | `node $V/agent.mjs` | 4 s |
| `src/cli.ts`, comparaison, export | `node $V/site.mjs`, puis `node src/cli.ts` | 4 s par visite |

Toucher à un seul des deux moteurs de crawl est presque toujours un oubli. `moteurs.mjs` compare leurs audits et leurs requêtes sur le même serveur. Avec `--rendu`, les deux confient leurs pages à WebKit. Chromium se vérifie dans la fenêtre classique. Les règles de l’audit n’existent qu’en TypeScript.

`fenetre.mjs` et `agent.mjs` lisent un scénario sur l’entrée standard. Sans scénario, ils affichent leurs commandes.

```sh
V=.claude/skills/verify
node $V/fenetre.mjs <<'EOF'
écrire Adresse du site = SITE
cliquer Lancer le crawl
attendre 18 sur 18 URL
cliquer /guide
attendre Liens cassés · 1
photo fiche
EOF

node $V/agent.mjs <<'EOF'
refuser
! crawl_site {"url":"http://SITE"}
accepter
crawl_site {"url":"http://SITE"}
audit_findings {"code":"broken_link"}
voir /supprimee
EOF
```

En ligne de commande, `site.mjs` affiche l’adresse du site, puis celle qui reçoit ses commandes. Le laisser en arrière-plan.

```sh
node src/cli.ts crawl http://localhost:<site> 50 > $TMPDIR/avant.json
curl -d corrige http://localhost:<commandes>
node src/cli.ts crawl http://localhost:<site> 50 > $TMPDIR/apres.json
node src/cli.ts check $TMPDIR/avant.json $TMPDIR/apres.json   # code 2, car /lourde reste inconnue
```

Regarder les photos, elles montrent ce que le texte ne dit pas. Pour une correction, jouer aussi le scénario sur le code d’avant, dans un second worktree. Il doit échouer.

## 2. Essayer de le casser

Le site fictif compte 18 URL. 11 pages répondent 200 et 3 redirigent, dont une boucle. `/supprimee` répond 404, avec un lien depuis `/guide` et un depuis `/catalogue`. `/panne` répond 500, `/brouillon` est en noindex, robots.txt interdit `/prive` et `/lourde` dépasse 2 Mio. Un autre compte est un bug, ou un changement voulu à expliquer.

Prendre les cas du changement. `site …` est une étape de scénario. `moteurs.mjs` reçoit la même commande en argument, entre guillemets et sans le mot `site`, comme `node $V/moteurs.mjs --rendu 'quand /app.js arrete'`. Il dit OK quand le site doit être lu en entier et l’a été. Dans les autres états, il affiche un bilan à comparer à ce tableau. Avec `http://localhost:3000` en argument, il lit un autre serveur.

| Changement | Cas à jouer | Ce qui doit se passer |
|---|---|---|
| Réseau, reprise | `site quand /p1 redemarre 2000`, puis avec `coupe`, puis avec `/` | 18 URL, seule `/lourde` échoue |
| | `site arrete` avant la visite | Au bout de 5 s, message « ne répond pas » |
| | `site toujours /p1 redemarre 300` | `/p1` échoue aussi, la visite continue |
| | `site quand /p1 arrete` | Au bout de 15 s, message « ne répond plus depuis /p1 ». Après `site demarre`, **Reprendre** finit la visite |
| | `site ralentit 300`, **Suspendre**, `demandes`, `relancer`, **Reprendre**, `demandes 2` | Seuls robots.txt et la page en cours à la pause sont redemandés |
| Robots, noindex | `site ferme` | 18 URL lues quand même, avec un avertissement. Ce serveur est à la personne |
| Audit, comparaison | Deux visites avec `site corrige` entre elles, puis **Comparer** | 17 URL à la deuxième visite, 2 liens résolus. Le lien vers `/lourde`, jamais lue, reste « non vérifié » |
| Adresses | `http://169.254.169.254/` | Refus, dans la fenêtre comme pour un agent |
| Rendu JavaScript, dans les deux fenêtres | Options du crawl, **Rendu JavaScript**, limite de 50 | 19 URL et « Titre créé par le script », malgré une page qui interroge son serveur sans fin |
| | Le même, avec `site quand /app.js arrete` avant la visite | Message « ne répond plus depuis /app.js ». Après `site demarre`, **Reprendre** finit la visite, toujours avec le rendu |
| | Un crawl sans rendu, un autre avec, puis **Comparer** | « Un deuxième crawl est nécessaire », sans erreur. Après un troisième sans rendu, la référence est le premier et le deuxième est grisé |
| Agents | `refuser`, puis `accepter` et chaque outil modifié | Aucune visite sans accord. L’outil échoue si le `jeton` de `/compte` apparaît |
| | `accepter`, `crawl_site {"url":"http://SITE","limit":50,"javascript":true}`, puis le même sans `javascript` | 19 URL et « Titre créé par le script » les deux fois, la seconde comparée à la première. Avec `"javascript":false`, 18 URL et l’annonce de pages presque vides |
| Visites d’agents | Avec `--native`, `agent claude-code` trois fois, `agent codex-mcp-client {"limit":3}`, `agent codex-mcp-client {"url":"http://SITE/panne"}`, un crawl depuis la fenêtre, puis **Comparer** | Chaque visite s’affiche sous le nom de l’agent. Dès la troisième, seule la dernière est dépliée. Celle de `/panne` n’entre pas dans l’historique. La référence proposée est #3, pas celle de 3 pages |
| Interface | `taille 1080x680`, les deux thèmes, `/hostile`, le long chemin d’`/archives`, `touche Entrée` et `Échap` | Le titre hostile reste du texte. Échap ferme un niveau par appui, puis Entrée rouvre le même écran. `photo` échoue si un contenu dépasse en largeur |
| Suppression | Avec puis sans `répondre Supprimer` avant le clic | Sans réponse, rien n’est supprimé |
| Google, dans les deux fenêtres | `fichier <jeton.txt>`, **Importer un accès Google**, `123456789` en **Numéro de propriété GA4**, puis **Vérifier et envoyer…** sans et avec `répondre Envoyer à Google` | `envois 0`, puis `envois 1` et « 4 URL rapprochées sur 5 reçues ». Une fois cet audit supprimé, ou un autre ouvert dans ce panneau, il faut réimporter l’accès |
| Format SQLite | `npm run build && node tooling/migration-smoke.mjs` | Un ancien profil s’ouvre sans perte |

Google est [simulé](../../../tooling/google-fake.cjs). `jeton.txt` contient `jeton-fictif-essai`. Un jeton qui finit par `expire` reçoit 401, une autre propriété 403, une clé API avec `QUOTA` 429. Les sessions Codex ou Claude Code se vérifient avec `tooling/session-smoke.mjs`, après `npm run build`.

## 3. Dire ce qui a été lancé et ce que ça a montré

Finir par `npm run check`, et par `npm run test:native` si Rust a changé. Compter une minute chacun, deux la première fois. Citer les commandes, les comptes obtenus et ce qui n’a pas été vérifié. Si l’application n’a pas démarré, donner l’erreur. Un plantage laisse un rapport dans `~/Library/Logs/DiagnosticReports`.

## 4. Ranger

Les outils ferment tout seuls ce qu’ils ont ouvert, même interrompus. Arrêter seulement le `site.mjs` lancé en arrière-plan. Sans `SILLAGE_SHOTS=<dossier>`, les photos vont dans un dossier temporaire dont le chemin est affiché.

## Ce qui fait perdre du temps

- `attendre` refuse un texte déjà affiché avant la dernière action. Prendre un texte plus précis, ou `voir`. Les numéros d’audit, comme #5, ne s’affichent que dans **Comparer**.
- Un compteur peut sauter des nombres. Écrire `attendre re=\b[3-9] / 20`, pas `attendre 5 / 20`.
- La fenêtre native ne connaît que les touches Entrée et Échap. Essayer les autres dans la fenêtre classique, qui partage la même interface.
- Les boîtes de dialogue sont simulées. Les vraies, dans `native/desktop/src/dialogs.rs`, ne s’ouvrent que dans une application empaquetée.
- Deux `--native` lancés ensemble dans un même worktree se gênent pendant la construction.
- Les fenêtres d’essai sont invisibles, celles des `tooling/*-smoke.mjs` aussi, pour ne pas gêner la personne devant ce Mac. Les regarder avec `photo`. `npm start` et une application empaquetée s’affichent.
- `node src/cli.ts mcp install` écrit dans la configuration de `claude` et de `codex`. L’essayer avec `env -i HOME=<dossier vide> PATH=/usr/bin:/bin`, sinon un relais de terminal peut viser les vrais comptes.
- Laisser `SILLAGE_LIVE_TEST` et `SILLAGE_TEST_OLLAMA` vides. Ils ouvrent un vrai site et un vrai modèle.
