# Croiser les mesures Google avec un crawl

**Outils → Google** rapproche Search Console, GA4 et PageSpeed Insights des pages de l’audit. Huit tableaux en tirent ce qu’il faut reprendre. Rien ne part chez Google sans ton accord.

Ces tableaux arrivent avec [Sillage Native](native.md) 0.5.0-beta.9. Sillage classique les recevra à sa prochaine publication.

![Pages du crawl avec leurs clics, leur évolution et leur position, sur des données fictives](google.png)

## Essai hors ligne

Ouvre la démonstration, puis **Outils → Google**. Le bandeau **Données fictives** annonce des mesures calculées sur le Mac. Changer les dates puis choisir **Actualiser la démo** les recalcule. Aucun accès ne s’importe et rien ne part. Le chat et les exports portent la même mention.

## Les huit tableaux

| Carte | Ce qui y entre |
|---|---|
| **Pages du crawl** | Toutes les pages de l’audit. L’évolution compare les clics à ceux de la période d’avant, de même durée. |
| **Réponses des IA** | Impressions et clics dans les AI Overviews et le Mode IA, d’après Search Console. Sessions venues de ChatGPT, Gemini, Copilot, Perplexity, Claude ou d’un autre assistant, d’après GA4. |
| **Presque en première page** | Requêtes au-delà de la 10e position et jusqu’à la 20e, avec au moins 10 impressions, si aucune page du site n’est mieux placée. La dernière colonne cite les mots absents du titre et du H1. |
| **Peu cliquées** | Pages en première page de Google qui reçoivent moins de la moitié des clics attendus, avec au moins 10 clics d’écart. Le taux attendu est la médiane des pages de ton site à ces positions. Il en faut cinq avec 50 impressions. |
| **En concurrence** | Requêtes que plusieurs pages se partagent, chacune avec au moins 20 % des impressions et 10 impressions. Les versions de langue sont écartées, comme les requêtes où une page est déjà première. |
| **En perte** | Pages qui ont perdu au moins 10 clics et 30 %. La raison vient d’abord du crawl, comme une page en 404 ou en noindex, puis de Google, comme une position en recul. |
| **Écarts avec le crawl** | Pages que Google montre alors que le crawl ne les a pas trouvées, ou y relève un problème. Celles que tes [réglages](crawl.md) écartent sont signalées ainsi. Ensuite, les pages indexables sans impression connue. |
| **Vitesse et indexation** | Pages que tu as cochées, avec leur état dans l’index de Google, leur score PageSpeed et l’avis des vrais visiteurs de Chrome. |

Une carte **inconnu** manque de mesures et dit quoi demander. Cliquer sur un en-tête trie le tableau. La flèche d’une ligne ouvre ses dix premières requêtes et ses autres mesures. Un chemin en gras ouvre la fiche de la page.

## Première demande

1. **Importer un accès Google**, préparé [plus bas](#autoriser-search-console-et-ga4). PageSpeed s’en passe.
2. Cocher **Search Console** et indiquer le préfixe exact enregistré, par exemple `https://www.exemple.fr/`, ou la propriété de domaine `sc-domain:exemple.fr`. Pour **GA4**, saisir le numéro de propriété, par exemple `123456789`. Un identifiant qui commence par `G-` désigne un autre objet.
3. Choisir une période de 1 à 366 jours. Sillage propose 28 jours. Search Console finit de compter en [deux à trois jours](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data) : une période plus récente s’arrête au dernier jour complet, et celle d’avant garde la même durée.
4. Lire l’aperçu, puis **Vérifier et envoyer…**. Une fenêtre du Mac récapitule ce qui part et demande ton accord. Elle montre dix adresses au plus et coupe les plus longues. L’aperçu les montre toutes en entier.

**Arrêter la série** interrompt les demandes. Celles déjà parties peuvent compter dans le quota.

Les demandes sont indépendantes. Une source non cochée garde ses mesures. Une source redemandée perd les anciennes, même si Google refuse la nouvelle demande. Un arrêt conserve le dernier tableau terminé.

## Vérifier l’indexation ou la vitesse d’une page

Coche des pages dans n’importe quel tableau, puis **Mesurer n pages…**.

- **Indexation.** 50 pages au plus par demande, y compris hors du crawl. Google en accepte [2 000 par jour et par site](https://developers.google.com/webmaster-tools/limits). Il donne ce qu’il sait déjà de la page, sans la tester en direct.
- **Vitesse.** 5 pages au plus, en mobile, en bureau ou les deux. Elles doivent être en HTML, répondre 200 et appartenir à l’origine explorée.

Une page dont l’adresse porte des paramètres, ou dépasse 2 048 caractères, ne se coche pas. Un paramètre peut contenir un jeton.

Google mesure toujours la version en ligne. L’audit d’un [serveur local ou d’une préproduction](serveurs.md) reçoit les mesures des mêmes adresses, sans rien dire de la correction en cours. Si l’adresse publique du site est inconnue, le panneau l’explique et n’envoie rien.

## Autoriser Search Console et GA4

Active les API utilisées dans un projet Google Cloud. Donne à l’identité choisie le droit de consulter la [propriété Search Console](https://support.google.com/webmasters/answer/7687615) et, si besoin, la [propriété Google Analytics](https://developers.google.com/analytics/devguides/reporting/data/v1/quickstart). Pour un compte de service, c’est l’adresse `client_email`.

Sillage accepte deux fichiers, de 64 Kio au plus.

- **Jeton OAuth temporaire.** Un fichier texte qui contient seulement le jeton, sans le mot `Bearer`, ou un JSON avec `access_token`. Un jeton expiré se remplace.
- **Compte de service.** Le JSON de Google, de type `service_account`. Sillage signe une demande sur le Mac et reçoit un [jeton temporaire](https://developers.google.com/identity/protocols/oauth2/service-account) à chaque série confirmée. La clé privée ne part pas.

Les portées sont `webmasters.readonly` et `analytics.readonly`, en lecture seule. Un compte de service ne demande que celles des sources cochées. Un jeton importé garde les droits qu’il a reçus.

Range ces fichiers hors du dépôt et des dossiers partagés. Un compte de service donne accès tant que sa clé est active. Google détaille les [précautions à prendre](https://cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys).

## Ce qui part chez Google

| Demande | Google reçoit | Google renvoie |
|---|---|---|
| [Statistiques Search Console](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) | La propriété et les dates. Aucune adresse du crawl. | Quatre réponses de 25 000 lignes au plus : pages, période d’avant, réponses des IA, requêtes par page. |
| [Indexation](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) | La propriété et chaque adresse cochée. | L’état de la page dans l’index, la dernière visite de Google et l’adresse canonique retenue. |
| [GA4](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport) | Le numéro de propriété et les dates. Aucune adresse du crawl. | Les sessions par page, puis celles des assistants, par page et au total. |
| [PageSpeed Insights](https://developers.google.com/speed/docs/insights/v5/about) | Chaque adresse cochée et le profil. Google visite la page et suit ses redirections. | Un test Lighthouse et la mesure des visiteurs de Chrome. |

PageSpeed répond sans clé. Pour utiliser le quota d’un projet, restreins une clé à PageSpeed Insights et importe-la dans un fichier texte avec **Clé API facultative**.

Le rapprochement se fait sur le Mac, par adresse exacte. GA4 ne donne pas le protocole.

Search Console sert aussi à classer les [liens à ajouter](maillage.md). Les pages les plus affichées passent d’abord, et les recherches des visiteurs aident à trouver qui en parle.

## Lire les chiffres

- **Un tiret n’est pas un zéro.** Le tiret dit que la mesure manque. Le zéro a été reçu.
- **Les requêtes ne font pas le total de la page.** Google [tait les plus rares](https://developers.google.com/search/blog/2022/10/performance-data-deep-dive) et les compte quand même.
- **La position est une moyenne.** Une page vue une fois 2e et une fois 20e affiche 11.
- **Une réponse de 25 000 lignes est coupée.** Chaque tableau qui en vient le dit à côté de son nombre de lignes, et la colonne `partiel` du CSV aussi. Une page absente n’y vaut plus zéro.
- **Une session passe par plusieurs pages.** Le total des assistants vient donc d’un rapport à part. Une application qui ne dit pas d’où vient le visiteur compte en accès direct.
- **Les réponses des IA se mesurent depuis le 18 mai 2026.** Google n’en donne ni la position ni la question. Si ta période commence avant, leur part n’est pas calculée.
- **Search Console garde [seize mois](https://support.google.com/analytics/answer/13682862).** Au-delà, la période d’avant est inconnue.
- **Le score PageSpeed est un test en laboratoire**, qui change d’une mesure à l’autre. L’avis des visiteurs porte sur [28 jours](https://developers.google.com/speed/docs/insights/v5/about), au 75e centile. Quand une page a trop peu de visites, Google donne celui de tout le site, et le tableau le dit.

## Chat, fichiers et durée de conservation

Après avoir ouvert le panneau, reviens au crawl et demande par exemple « Quelles pages ont perdu des clics ? », « Quelles pages se font concurrence ? » ou « Combien de visites viennent de ChatGPT ? ». « Quelles sont les opportunités SEO ? » classe jusqu’à dix pages en position moyenne de 4 à 15, par impressions.

En mode local, le chat lit les mesures déjà reçues. Un assistant externe reçoit ta question et des comptes, sans adresse, requête ni propriété.

**CSV** enregistre le tableau affiché, avec toutes ses lignes, les mesures du détail et les dates de chaque source. **JSON** enregistre tout. Les paramètres d’URL et les propriétés n’y sont pas. Les chemins et les requêtes restent lisibles. Une page hors du crawl a un numéro `page` négatif.

Les accès et les mesures restent en mémoire et n’entrent pas dans l’historique. La fenêtre ne reçoit jamais un accès. Sillage Native le confie à son service Node, le temps d’une demande. **Déconnecter**, ouvrir ce panneau pour un autre audit, supprimer l’audit ou quitter l’application efface tout, sauf le fichier importé et les exports.

## Dépannage

| Signal | Vérification |
|---|---|
| HTTP 400 ou 404 | Le préfixe exact, le numéro GA4 et les dates. Pour un compte de service, aussi la clé et l’heure du Mac. |
| HTTP 401 ou 403 | Le jeton expiré, l’accès à la propriété, l’API activée et son quota. |
| HTTP 429 | Attendre. Les séries d’indexation et de vitesse s’arrêtent aussi sur 401 et 403. |
| Une seule partie manque | Le message la nomme. Son tableau reste inconnu, les autres se lisent normalement. |
| Google n’a pas tout renvoyé | Réduire la période ou choisir une propriété plus étroite. Une réponse est lue jusqu’à 16 Mio, pendant 30 secondes, ou 90 pour PageSpeed. |

Les [règles des tableaux](../tests/google-insights.test.ts) et les [demandes](../tests/google.test.ts) se testent avec des réponses inventées. Les deux fenêtres jouent le parcours avec un [Google simulé](../tooling/google-fake.cjs), sans compte ni quota.

```sh
node --test tests/google.test.ts tests/google-insights.test.ts
npm run build && env -u ELECTRON_RUN_AS_NODE node tooling/google-smoke.mjs
npm run test:native
```
