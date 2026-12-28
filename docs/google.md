# Croiser les mesures Google avec un crawl

Disponible dans Sillage classique, et dans [Sillage Native](native.md) à partir de la 0.5.0-beta.8.

Ouvrir un audit, puis **Outils → Google**. Chaque ligne représente une URL du crawl. Cliquer sur son chemin pour consulter sa fiche, sur un en-tête pour changer le tri ou sur **Détail PageSpeed** pour lire les temps et la date du test. La recherche filtre le tableau. Les compteurs et les exports conservent le périmètre de l’audit.

Sur un domaine `.test`, le bandeau **Données fictives** identifie un jeu de mesures calculé sur le Mac. Changer les dates puis choisir **Actualiser la démo** recalcule les exemples. Ce mode désactive l’import des accès et les appels Google. Les réponses du chat et les exports portent aussi la mention de démonstration.

## Première utilisation sur un site public

1. Choisir les sources utiles. Search Console et GA4 demandent une autorisation de lecture. PageSpeed peut fonctionner seul sans compte.
2. Pour Search Console, indiquer le préfixe exact enregistré, par exemple `https://www.exemple.fr/`, ou la propriété de domaine `sc-domain:exemple.fr`. Pour GA4, saisir le numéro de propriété, par exemple `123456789`. Un identifiant de collecte commençant par `G-` désigne un autre objet.
3. Choisir une période de 1 à 366 jours inclus. Par défaut, Sillage propose 28 jours se terminant trois jours avant la date UTC courante. Une mesure PageSpeed a toujours lieu au moment de la demande.
4. Pour PageSpeed, cocher une à cinq pages dans le tableau et choisir mobile, bureau ou les deux. Seules les pages HTML en 200 de la même origine, sans paramètres ni fragment et dont l’adresse ne dépasse pas 2 048 caractères, peuvent être envoyées.
5. Lire l’aperçu puis cliquer sur **Vérifier et envoyer…**. Une fenêtre native récapitule les données transmises et demande une confirmation. Vérifier notamment les chemins susceptibles de contenir des identifiants. Elle coupe une adresse de plus de 200 caractères, que l’aperçu montre en entier. **Arrêter la série** interrompt les demandes en cours. Les appels déjà partis peuvent être décomptés du quota.

Les demandes sont indépendantes. Par exemple, pour ajouter PageSpeed à un tableau de trafic déjà chargé, décocher Search Console et GA4, puis choisir les pages. Les mesures des sources non sélectionnées restent en mémoire. La relance remplace les mesures demandées, y compris si certaines deviennent indisponibles. Une interruption conserve le dernier tableau terminé.

Ces mesures portent toujours sur la version en ligne. L’audit d’un [serveur local ou d’une préproduction](serveurs.md) les reçoit pour les mêmes adresses, sans rien dire de la correction en cours. Si l’adresse publique du site n’est pas connue, le panneau l’explique et n’envoie rien.

## Autoriser Search Console et GA4

Activer les API utilisées dans le projet Google Cloud. Donner à l’identité utilisée le droit de consulter la [propriété Search Console](https://support.google.com/webmasters/answer/7687615) et, si nécessaire, la [propriété Google Analytics](https://developers.google.com/analytics/devguides/reporting/data/v1/quickstart). Pour un compte de service, utiliser l’adresse `client_email` de ce compte.

**Importer un accès Google** ouvre un sélecteur de fichiers local. Sillage accepte deux formats de 64 Kio maximum.

| Format                 | Utilisation                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jeton OAuth temporaire | Fichier texte contenant uniquement le jeton d’accès, sans le mot `Bearer`, ou JSON contenant `access_token`. Utiliser les portées de lecture nécessaires. Un jeton expiré doit être remplacé.                                                                                                                                                                                                                                |
| Compte de service      | Fichier JSON Google de type `service_account` avec une clé privée RSA. Sillage produit localement une assertion signée et demande un jeton temporaire au [service OAuth de Google](https://developers.google.com/identity/protocols/oauth2/service-account) à chaque série confirmée. Seule l’assertion, qui contient l’adresse du compte et les portées demandées, part dans cette requête. La clé privée reste sur le Mac. |

Les portées sont `https://www.googleapis.com/auth/webmasters.readonly` et `https://www.googleapis.com/auth/analytics.readonly`. Pour un compte de service, seules les portées des sources cochées sont demandées. Le jeton importé conserve les droits qui lui ont été accordés. Sillage ne demande aucun mot de passe, ne renouvelle pas un jeton importé et ne propose pas de connexion Google par navigateur.

Conserver les fichiers d’accès à l’écart du dépôt et des dossiers partagés. Privilégier un accès temporaire lorsqu’il est disponible. Un fichier de compte de service donne accès aux ressources autorisées tant que sa clé reste active. Voir les [précautions de gestion des clés de compte de service](https://cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys).

## Données envoyées et lecture du tableau

**Search Console** reçoit la propriété, la période et une demande de [statistiques de recherche Web par page](https://developers.google.com/webmaster-tools/v1/searchanalytics/query). Une seule requête récupère jusqu’à 25 000 lignes de données finalisées. Les URL sont rapprochées localement avec leur protocole, hôte, chemin et paramètres. Les clics et impressions affichés sont ceux des pages rapprochées. La position est une moyenne calculée par Google. L’API peut ne renvoyer que les principales lignes.

**Google Analytics 4** reçoit le numéro de propriété, les dates et une requête [runReport](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport) pour les 25 000 premières lignes par sessions décroissantes. La dimension [fullPageUrl](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema) contient l’hôte, le chemin et les paramètres, sans protocole. Une session peut concerner plusieurs pages. Le résumé affiche le maximum sur une URL pour éviter de présenter une somme par page comme un total de sessions du site. Les fuseaux horaires et les définitions de session et de clic peuvent différer.

Aucune liste des URL du crawl n’est jointe à ces deux demandes. Les lignes Google sans correspondance sont écartées. Un tiret peut indiquer une page absente des résultats, une différence d’adresse, un seuil de confidentialité ou un échec. Un zéro correspond à une mesure reçue. Le nombre de lignes rapprochées et la période de chaque source figurent sous le tableau.

**PageSpeed Insights** reçoit chaque URL cochée et la stratégie mobile ou bureau. Il peut charger les ressources et suivre les redirections de la page. Deux profils pour cinq pages représentent dix appels successifs au maximum. Le [service PageSpeed](https://developers.google.com/speed/docs/insights/v5/get-started) accepte les requêtes sans clé. Pour utiliser le quota d’un projet, activer son API, restreindre une clé à PageSpeed Insights et importer un fichier texte contenant cette clé via **Clé API facultative**. Sillage utilise [l’en-tête X-Goog-Api-Key](https://cloud.google.com/docs/authentication/api-keys-best-practices). Il réserve les jetons OAuth aux deux autres sources.

Les résultats [Lighthouse de PageSpeed](https://developers.google.com/speed/docs/insights/rest/v5/pagespeedapi/runpagespeed) sont des tests de laboratoire. Le score de performance est sur 100. Le panneau affiche aussi le rendu du plus grand élément visible (LCP en millisecondes), l’instabilité visuelle (CLS sans unité) et le temps de blocage total (TBT en millisecondes). Un astérisque indique une URL finale différente. Les conditions du test peuvent changer entre deux mesures.

## Chat, fichiers et durée de conservation

Après avoir ouvert le tableau, revenir au crawl et demander par exemple « Quelles pages ont le plus de sessions GA4 ? », « Quels scores PageSpeed sur mobile ? » ou « Quelles sont les opportunités SEO ? ». La dernière question classe jusqu’à dix URL par impressions décroissantes parmi celles en position moyenne de 4 à 15 avec au moins une impression. Cette sélection éditoriale mérite une vérification des requêtes et du contenu de chaque page.

En mode local, le chat lit les résultats sans nouvel appel. Avec un assistant externe, une question sur ces mesures part avec leur résumé, sans autre confirmation. Ce résumé ne contient ni adresse de page ni propriété. Le texte saisi dans la question pourrait en contenir.

Les accès restent en mémoire dans le processus principal de l’application. La fenêtre ne les reçoit jamais. Sillage Native les confie à son service Node le temps de chaque demande, par un tube privé. **Déconnecter**, ouvrir le panneau Google d’un autre audit, supprimer l’audit ou fermer la fenêtre retire la session. Cette action laisse intacts le fichier d’origine, les autorisations chez Google et les éventuels exports. Les mesures ne sont pas ajoutées à la base SQLite.

Les boutons **CSV** et **JSON** enregistrent toutes les lignes du crawl, sans paramètres d’URL ni identifiants de propriété. Les domaines et chemins restent visibles. Le champ `page` est l’indice dans la liste du crawl, à partir de zéro. Il distingue deux URL dont les chemins deviennent identiques après masquage. Un export de démonstration porte `demo=true`.

## Dépannage

| Signal                      | Vérification                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP 400 ou 404             | Contrôler le préfixe exact, le numéro GA4 et la plage de dates. Pour un compte de service, vérifier aussi la clé et l’horloge du Mac.                                                  |
| HTTP 401 ou 403             | Remplacer le jeton expiré. Vérifier que l’identité a accès à la propriété, que l’API est activée et que ses règles de quota autorisent la demande.                                     |
| HTTP 429                    | Attendre avant de relancer. Sur PageSpeed, la série s’arrête aussi sur 401 ou 403.                                                                                                     |
| Rapport limité ou incomplet | Réduire la période, vérifier le domaine et comparer les adresses exactes. Chaque réponse est limitée à 16 Mio. Les requêtes expirent après 30 secondes, ou 90 secondes pour PageSpeed. |

Les [tests unitaires](../tests/google.test.ts) injectent les réponses Google en mémoire. Le [test Electron](../tooling/google-smoke.mjs) vérifie la démonstration puis le parcours d’autorisation avec un audit synthétique, un jeton factice et quatre réponses simulées. Il vérifie notamment qu’un refus bloque tout envoi. `npm run test:native` joue ce parcours dans la fenêtre de Sillage Native, avec un [Google simulé](../tooling/google-fake.cjs). Le profil temporaire est supprimé à la fin. Après installation des dépendances et d’Electron, les commandes suivantes ne nécessitent ni compte ni quota.

```sh
node --test tests/google.test.ts
npm run build
env -u ELECTRON_RUN_AS_NODE node tooling/google-smoke.mjs
```
