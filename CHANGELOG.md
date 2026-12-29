# Historique des versions

## Sillage Native 0.5.0-beta.9 · 29 décembre 2026

- **Les mesures Google disent quoi reprendre.** **Outils → Google** tire huit tableaux de Search Console, GA4 et PageSpeed. Ils montrent les requêtes presque en première page, les pages peu cliquées, celles qui se font concurrence ou perdent des clics, et celles que Google connaît hors du crawl. Une page en perte affiche d’abord la raison lue dans le crawl, comme une 404. Le [guide](docs/google.md#les-huit-tableaux) donne la règle de chaque tableau.
- **Visibilité dans les IA.** Un tableau réunit les impressions et les clics de chaque page dans les AI Overviews et le Mode IA de Google, et les sessions venues de ChatGPT, Gemini, Copilot ou d’un autre assistant.
- **Vraie indexation.** Coche des pages et demande à Search Console si Google les a indexées, sinon pourquoi. Leur adresse part seulement après ton accord, sans paramètres. PageSpeed ajoute l’avis des vrais visiteurs de Chrome.
- Le chat répond à ces questions, comme « Quelles pages ont perdu des clics ? ». Un assistant externe ne reçoit que des comptes.
- **Dix agents IA suivis dans robots.txt.** L’audit GEO ajoute les visites demandées par une personne à ChatGPT, Claude ou Perplexity, `Google-Extended` et la préférence commune contre l’entraînement, `__usage_ai-training`. Un nouveau contrôle signale une page que l’assistant d’une personne ne pourrait pas ouvrir. Un audit plus ancien garde ces décisions « inconnues » jusqu’au prochain crawl. Le [guide](docs/geo.md) dit quels éditeurs respectent robots.txt.
- **Choisir ce que lit un crawl.** **Options du crawl** accepte une liste d’adresses, des dossiers à lire ou à exclure, des paramètres à ignorer et la version mobile. Les agents et le terminal ont les mêmes réglages. L’audit d’une partie du site ne conclut pas sur le reste. Le [guide](docs/crawl.md) décrit chaque option.
- **Vérifier une correction sans tout relire.** Donne la liste des pages corrigées, ou laisse un agent le faire. Sillage les compare au dernier audit qui a exploré le site, même après plusieurs vérifications.
- **Liens cassés vers d’autres sites.** Une option, éteinte par défaut, demande une fois chaque adresse liée, 500 au plus. C’est le 126ᵉ contrôle. Sans elle, Sillage ne sort jamais du site exploré.
- **Site protégé par un mot de passe.** Sillage ouvre une préproduction en authentification HTTP simple. Le mot de passe ne part que vers elle. Il n’est jamais enregistré, ni donné à un agent.
- **Rapports en PDF.** **Outils → Rapports → Exporter PDF** imprime le rapport sur des pages A4, comme dans Sillage classique.
- **Visites planifiées.** **Outils → Planification** refait un crawl chaque jour ou chaque semaine, avec tous ses réglages. Le chat et les audits restent utilisables pendant ce temps. Une visite manquée se rattrape à la réouverture, ou quand le réseau revient. **Importer les audits** copie aussi celles de Sillage classique, en pause. Le [guide](docs/automatisation.md) décrit le fonctionnement.
- **Suivre un site dans le temps.** **Outils → Suivi** trace la santé du site d’un audit à l’autre, ou n’importe quel contrôle. Entre deux visites, il montre les problèmes apparus ou résolus et les pages ajoutées, retirées ou modifiées, avec leur titre avant et après. Une page que la visite n’a pas relue n’est jamais dite supprimée. Le [guide](docs/suivi.md) explique comment lire la courbe.
- **Alertes.** Une visite planifiée prévient d’une nouvelle erreur, de pages fermées aux moteurs ou d’un site qui ne répond plus, dans la fenêtre et par une notification du Mac. L’alerte attend d’être vue. Le [guide](docs/automatisation.md#être-prévenu) dit ce qui la déclenche.
- **Trier les problèmes.** Dans l’audit technique, ignore un constat, une page, un dossier ou un contrôle entier. Coche ce que tu as corrigé, et le crawl suivant le confirme ou le signale encore. La santé, le suivi, les alertes et les rapports suivent. **Copier en ticket** prépare le texte pour GitHub ou un courriel. Le [guide](docs/tri.md) décrit chaque choix.
- **Créer ses propres contrôles.** Choisis une donnée et une condition, comme un titre qui ne contient pas le nom de la marque. Sillage annonce combien de pages il signale avant de l’enregistrer, puis l’applique à tous les audits du site.
- La fiche d’une page liste ses problèmes et mène à chacun dans l’audit technique.
- **Liens internes à ajouter.** Un nouvel écran montre les pages qui en citent une autre sans la lier, avec les mots où poser le lien. Celles que Google affiche beaucoup et que ton site relie peu passent d’abord. Le chat, les agents et le terminal les donnent aussi. Le [guide](docs/maillage.md) explique comment Sillage reconnaît une page.
- **Un agent suit aussi le site.** `page_changes` donne les pages ajoutées, retirées ou modifiées. `audit_changes` ne compte plus comme inconnu un défaut parti avec sa page. `list_audits` peut donner la santé de chaque audit.
- Le chat répond à « Qu’est-ce qui a changé ? » et à « Quelle est la santé du site ? ».
- Le Mac ne se met plus en veille tout seul pendant un crawl.
- Sillage Native fait maintenant tout ce que fait la version classique.
- Correction d’une visite refusée par un mot de passe (HTTP 401), qui restait en pause et bloquait la suivante.
- Un site qui ne répond pas est annoncé comme tel. Sillage parlait seulement de son robots.txt.
- Dans le chat, « à 2 clics ou plus » ne donnait que les pages à 2 clics exactement. Même correction pour « ou moins », « minimum » et « maximum ».
- **Mise à niveau.** Un site déjà autorisé le reste. Ses agents lisent aussi ton tri et tes contrôles, sans pouvoir les changer. L’accord revient une fois si un agent veut contrôler les liens vers d’autres sites. Un ancien audit ne garde pas les mots des pages. Relance un crawl pour savoir quels liens ajouter. Une session d’agent déjà ouverte garde la bêta 8 et ne lit pas les nouveaux audits. En ouvrir une nouvelle.

## Sillage Native 0.5.0-beta.8 · 28 décembre 2026

- **Mesures Google.** **Outils → Google** affiche les clics Search Console, les sessions GA4 et les scores PageSpeed en face de chaque URL, comme dans Sillage classique. L’accès importé reste en mémoire et disparaît à la fermeture. Rien ne part chez Google sans confirmation. Le [guide](docs/google.md) explique comment préparer l’accès.
- **Rendu JavaScript pour les agents.** Un agent lit aussi les applications affichées par le navigateur, dans WebKit comme la fenêtre. Sillage le lui propose quand les pages reçues sont presque vides. En ligne de commande, l’option est `--javascript`. Les crawls suivants gardent ce mode et restent comparables. Le [guide](docs/mcp.md#demander-un-audit) donne un exemple.
- **Plus de pages lues avec le rendu JavaScript.** Sillage exécute aussi le code qu’une page fabrique elle-même, comme avec Alpine ou certaines pages Vue, et lit les morceaux de HTML que ses scripts chargent, comme avec htmx, Turbo ou jQuery. Ces pages ressortaient vides ou incomplètes. Depuis les sources, Sillage classique fait de même.
- **Comparer** ne choisit plus d’office un audit fait dans l’autre mode de rendu, ce qui affichait une erreur. Il le laisse dans la liste, grisé, et demande un nouveau crawl si aucun autre ne convient. En ligne de commande, le message dit lequel des deux audits a exécuté les scripts.
- Les confirmations s’affichent dans la fenêtre de Sillage Native, et non plus dans une alerte à part.
- **Mise à niveau.** Un site ou un serveur déjà autorisé le reste. Son accord n’annonçait pas les demandes des scripts. La question revient donc une fois, au premier crawl d’agent avec rendu.

## Sillage Native 0.5.0-beta.7 · 28 décembre 2026

- **Rendu JavaScript.** Sillage Native peut exécuter les scripts d’une page avant de l’analyser, comme la version classique. L’option se trouve dans **Options du crawl**. Elle fonctionne aussi sur un serveur de développement, après une pause et dans **Comparer**. Les pages s’affichent dans WebKit, le moteur de Safari, alors que Google utilise Chromium. Une page qui dépend du navigateur peut donc différer. L’[architecture](docs/architecture.md#rendu-javascript) détaille les règles et les limites.
- **Comparer depuis le premier audit d’un site.** Quand un agent a revérifié le site après cet audit, **Comparer** oppose directement les deux. S’il existe d’autres audits plus récents, Sillage propose d’en choisir un au lieu de demander un deuxième crawl.
- Correction d’un audit dont l’assistant, la comparaison et les exports ne répondaient plus. Il suffisait qu’un texte de la page contienne un séparateur de ligne invisible (U+2028).
- Depuis les sources, le rendu JavaScript de Sillage classique attend aussi une page encore occupée à calculer. Il ne signale plus comme incomplète une page dont l’adresse contient une barre verticale, qui range sa route après `#` ou qui précharge la suivante. Une page ne peut plus demander une impression, comme dans Sillage Native.

## 0.4.7 · 28 décembre 2026

- **Sécurité du rendu JavaScript.** Une page ne peut plus contacter un autre serveur en dehors des contrôles de Sillage. Toutes les versions précédentes qui proposent cette option sont concernées. La mise à jour est conseillée à qui l’utilise.

## Sillage Native 0.5.0-beta.6 · 28 décembre 2026

- **Les crawls des agents dans l’historique.** Un crawl demandé à Claude Code, à Codex ou à un autre agent apparaît dans la fenêtre en quelques secondes, avec le nom de l’agent. Il s’ouvre, se compare et se supprime comme les autres. À partir de trois visites d’agents de suite sur un même site, seule la dernière reste dépliée. Le [guide](docs/mcp.md#retrouver-ses-crawls) précise ce qui est enregistré.
- **Un historique qui ne grossit pas sans fin.** Sillage garde les 20 dernières visites d’agents de chaque site en ligne, et les 20 dernières sur l’ensemble des serveurs. Il n’efface jamais de lui-même une visite lancée dans la fenêtre, ni un audit complet que seules de petites vérifications ont suivi.
- **Une petite vérification ne sert plus de référence.** Un audit qui compte moins de la moitié des pages à comparer passe après les plus larges, dans la fenêtre, dans le chat et pour les agents. C’est aussi le cas d’un audit fait pendant une panne du site. À l’ouverture, Sillage affiche lui aussi l’audit complet plutôt que les trois pages vérifiées par un agent.
- **Mise à niveau.** Un site déjà autorisé pour un projet le reste. Ses prochains crawls seront enregistrés. Dès le premier, la bêta 5 ne peut plus ouvrir l’historique. Une session d’agent déjà ouverte garde l’ancienne version. En ouvrir une nouvelle.

## Sillage Native 0.5.0-beta.5 · 27 décembre 2026

- **Vérifier avant la mise en ligne.** Sillage explore un serveur de développement ou une préproduction, puis compare le résultat au site en ligne. Il suffit de saisir `localhost:3000` dans la fenêtre, de le demander à un agent ou d’ajouter `--server` en ligne de commande. Les pages gardent l’adresse du site. Les contrôles qui dépendent de l’hébergement passent en « inconnu ». Le [guide](docs/serveurs.md) détaille les règles et les limites.
- **Accord séparé pour les agents.** Un agent demande un accord pour les serveurs de ce Mac, puis pour chaque préproduction, adresse du réseau privé ou vrai nom de domaine qui mène à ce Mac, comme ceux de DDEV. Un projet déjà autorisé ne donne accès à aucun serveur.
- **Un serveur qui redémarre ne fausse pas l’audit.** Sillage l’attend 15 secondes, ou 5 avant sa première réponse. S’il ne revient pas, la visite s’arrête, indique la page en cause et peut reprendre dans la fenêtre.
- Une adresse saisie sans `http` ni `https` est acceptée dans la fenêtre, par les agents et en ligne de commande.
- Quand aucune page n’a pu être lue, le message donne la cause au lieu d’enregistrer un audit vide.
- Depuis les sources, le rendu JavaScript de Sillage classique accepte les projets Vite, Next et Astro en développement. Pour tous les sites, il attend désormais la fin des chargements en cascade avant de lire la page. Une page qui interroge son serveur en continu ne bloque plus le rendu.
- Échap ferme aussi l’écran **Outils**, après le contrôle déplié. Un écran ou les options du crawl rendent le clavier au bouton qui les a ouverts. Les formulaires d’**Outils** gardent ce qui y est saisi jusqu’à la fermeture de Sillage.
- Correction de la saisie perdue à l’ouverture. Une adresse, une question ou des options saisies avant l’affichage du premier audit restent en place.
- Correction d’un export qui gardait les droits du fichier remplacé. Il n’est plus lisible par les autres comptes du Mac.
- **Mise à niveau.** Une visite suspendue dans la bêta 4 peut être reprise. Après l’enregistrement d’un premier audit de serveur, la bêta 4 ne peut plus ouvrir l’historique.

## Sillage Native 0.5.0-beta.4 · 26 décembre 2026

- **Audit technique.** 124 contrôles en 17 thèmes signalent les liens cassés, redirections, canoniques, hreflang, textes proches, images, en-têtes de sécurité et données structurées. Chaque constat donne l’URL en preuve et la correction. Une donnée manquante reste « inconnue ». La [page de l’audit](docs/audit.md) compare cette couverture aux listes publiques d’Ahrefs et de Semrush.
- **Agents.** `sillage-mcp install` configure Codex, Claude Code et Paradev en une fois, pour tous les projets. L’agent demande l’accord de la personne avant d’explorer un site. Le choix vaut pour le dépôt et tous ses worktrees. Quinze outils permettent d’auditer, de relire les audits enregistrés et de vérifier une correction. Ils répondent aussi [en ligne de commande et en HTTP local](docs/mcp.md).
- **Images, CSS et JavaScript.** Une option demande une fois chaque fichier du site, 500 au plus. Elle repère les fichiers introuvables, lourds, sans compression ou sans cache.
- **Mise à niveau.** Terminer dans la bêta 3 toute visite suspendue, car la bêta 4 ne la reprend pas et propose seulement de la supprimer. Les audits enregistrés restent lisibles. Les nouveaux contrôles y sont « inconnus » jusqu’au prochain crawl.
- Correction de liens et de textes perdus par le moteur Rust quand une balise de lien n’était pas fermée autour d’un bloc.
- Correction de règles robots.txt ignorées par le moteur Rust quand le fichier contient une marque d’ordre des octets ailleurs qu’au début.
- Correction d’une visite suspendue illisible quand les fichiers temporaires de SQLite avaient disparu.
- Correction d’un audit impossible à enregistrer quand une page répond avec un code hors norme, comme HTTP 999.

## Sillage Native 0.5.0-beta.3 · 20 décembre 2026

- Le crawl lancé depuis la fenêtre Tauri se déroule entièrement en Rust. Le moteur gère HTTP et HTTPS, les directives de robots, les sitemaps XML et gzip, les métadonnées HTML, les empreintes de texte et les signaux GEO.
- Chaque visite enregistre la page et ses nouvelles destinations dans la même transaction SQLite. La bêta reprend les visites suspendues dans la bêta 2. Le chat, les rapports et le serveur MCP conservent Node.js.
- Le [protocole de comparaison](docs/native.md#mesurer-la-parité-et-les-performances) contrôle chaque page et chaque lien de 10 000 documents simulés. Des tests sur un serveur HTTP isolé couvrent aussi les en-têtes, les redirections, les délais et les limites de lecture.

## Sillage Native 0.5.0-beta.2 · 20 décembre 2026

- Le script de création du DMG vérifie les deux exécutables ARM64 avec la syntaxe de `lipo` acceptée par Xcode 26.6. Cette version est la première bêta distribuée sur GitHub.

## Sillage Native 0.5.0-beta.1 · 20 décembre 2026

- Une application Tauri distincte reprend l’interface React. Elle embarque Node.js pour la collecte HTTP et les assistants. Rust gère la file de découverte, l’historique SQLite, les groupes de contenus identiques, les chaînes et boucles de redirection et la couverture du sitemap.
- L’import volontaire lit les audits classiques sans modifier la base d’origine. Les comparaisons tiennent compte de la date de visite, même si les audits ont été importés dans le désordre.
- Le [guide de la bêta](docs/native.md) précise les fonctions disponibles, les essais de parité et le coût des échanges entre les deux moteurs. Sillage classique 0.4.6 reste la version stable.

## 0.4.6 · 20 décembre 2026

- Le chat affiche les réponses des assistants en Markdown, dans les deux thèmes. Il garde le début des longues réponses à l’écran et permet de copier la réponse complète ou un bloc de code.
- Les liens web se copient sans ouverture automatique. Le chat conserve le HTML sous forme de texte et ne charge aucune image distante.
- Un banc d’essai macOS compare le démarrage et le poids de la même interface dans Tauri et Electron. La version installable utilise toujours Electron.

## 0.4.5 · 20 décembre 2026

- Le chat transmet la question et les compteurs au logiciel affiché dès l’appui sur Entrée, le clic sur la flèche ou le choix d’une suggestion. La fenêtre de confirmation du chat est supprimée. Le mode **Analyse locale** reste disponible avant l’envoi et après un refus.
- La répétition de la touche Entrée ne renvoie pas la demande. Les alertes de quota restent visibles dans le chat. Les confirmations Google et celles des suppressions sont conservées.

## 0.4.4 · 20 décembre 2026

- Le chat conserve la question en cas d’erreur et distingue le quota d’utilisation, la limite de requêtes, la facturation, les droits, la connexion, la configuration et les problèmes de modèle. Le message inclut un horaire de reprise si le service le communique.
- Le menu des modèles regroupe les onglets des fournisseurs, la recherche, les favoris, les raccourcis clavier et un curseur de réflexion. Un changement de fournisseur après un refus attend une nouvelle confirmation avant tout envoi.
- L’application adopte un thème sombre et un thème clair, avec une préférence mémorisée sur le Mac. Les rapports imprimables conservent un fond blanc.

## 0.4.3 · 20 décembre 2026

- Le chat propose le modèle et le niveau de réflexion annoncés par Codex et Claude Code. Les deux logiciels conservent leurs propres réglages après redémarrage.
- L’aperçu avant envoi et le commentaire de l’assistant indiquent les réglages demandés. Un avertissement accompagne les niveaux susceptibles de consommer davantage de quota.
- L’utilisateur peut actualiser le catalogue ou revenir aux valeurs par défaut. Le chat signale tout choix devenu indisponible avant de permettre un autre envoi.

## 0.4.2 · 20 décembre 2026

- Correction d’un faux état déconnecté de Claude Code sur macOS. Le processus du CLI reçoit à nouveau le nom d’utilisateur système et dispose de 15 secondes pour vérifier sa session. Une connexion existante peut être réutilisée sans nouvelle authentification.
- Le test de régression vérifie la reconnaissance du compte par Claude Code et l’absence du nom de compte dans les informations transmises à la fenêtre.

## 0.4.1 · 20 décembre 2026

- Le chat reconnaît les sessions actives de Codex et Claude Code au démarrage. Il retient le mode choisi sur le Mac et permet d’actualiser la connexion après authentification dans le Terminal.
- Chaque aperçu permet de répondre localement à la question sans perdre le choix de l’assistant. Une session explicitement choisie et déconnectée ne provoque aucun transfert vers un autre fournisseur.
- Ollama reste disponible sous **Autres modèles**. La détection automatique ne contacte plus son serveur.
- Les tests Electron reproduisent la déconnexion et le retour d’une session avec des exécutables fictifs.

## 0.4.0 · 20 décembre 2026

- Le chat combine statuts, liens, profondeur, texte et critères SEO. Chaque sélection peut être rouverte. Ollama rejoint Codex et Claude Code pour les explications facultatives.
- Les clients MCP peuvent lire les résultats d’une démonstration ou d’un audit choisi, avec masquage des paramètres des URL par défaut.
- Le panneau Google rapproche les données de Search Console, GA4 et PageSpeed Insights. Une démonstration autonome permet de tester les mesures et les exports sans compte.
- Les nouvelles visites enregistrent les signaux GEO. Les rapports personnalisés s’exportent en HTML et PDF.
- Le planificateur effectue les visites quotidiennes et hebdomadaires dans l’application. La référence automatique respecte le mode de rendu.
- Les audits archivés restent lisibles. Terminer tout crawl en pause en 0.3 avant la mise à niveau, car le format de collecte a évolué.

## 0.3.0 · 20 décembre 2026

- Le crawler accepte jusqu’à 10 000 URL. La collecte de bureau s’exécute dans un thread dédié. Elle tient un point de reprise SQLite en cas de suspension ou de fermeture.
- Chromium peut exécuter les scripts du site dans une session isolée. Le HTML initial reste le mode par défaut.
- Le lecteur de sitemaps et d’index XML, y compris au format gzip, fait ressortir les URL sans lien entrant observé, les pages hors sitemap, les anomalies et les réponses manquantes.
- La carte de maillage permet de suivre les liens en amont et en aval de chaque page. Les vues associées regroupent les chaînes, les boucles et les textes identiques.
- Le chat local ouvre les nouveaux diagnostics. En ligne de commande, `insights` accepte les captures des deux modes. `crawl` prend en charge les options `--checkpoint` et `--sitemap`.
- Les comparaisons exigent désormais le même mode de rendu. Un changement de sitemap émet une réserve de couverture.
- Les audits précédents restent accessibles. Le calcul des doublons de contenu nécessite les empreintes des nouvelles captures.

## 0.2.0 · 20 décembre 2026

- Comparaison de deux audits et classement des observations en quatre états.
- Dix contrôles, règles JSON, commandes `compare` et `check`, rapports JSON et CSV.
- Ajout des métadonnées et index de liens SQLite avec préservation des captures existantes.

## 0.1.0 · 20 décembre 2026

- Première application de bureau pour macOS Apple Silicon.
- Crawl HTML public, fiches, filtres, historique SQLite et export JSON.
- Assistant local en français et connexions facultatives aux CLI Codex et Claude Code.
