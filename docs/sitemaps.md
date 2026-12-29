# Lire un sitemap avec Sillage

Un sitemap permet de comparer les URL déclarées par un site aux pages que ses liens internes rendent accessibles. Pour un audit donné, renseigner l’URL complète du document XML sur la même origine que le site. Par exemple, pour `https://boutique.test/`, utiliser `https://boutique.test/sitemap.xml`.

## Ce que le résultat permet de vérifier

Le [moteur de crawl](../src/crawler.ts) donne la priorité aux liens trouvés sur les pages. Quand la file de navigation est épuisée, il lit le sitemap fourni et ajoute les URL encore inconnues dans la limite du budget de pages. Ces nouvelles URL entrent dans la file à la profondeur zéro. Cette valeur ne prouve donc pas qu’une page se trouve à un clic de l’accueil. Une visite limitée à une [liste d’adresses](crawl.md#une-liste-dadresses) lit le sitemap pour s’y comparer, sans ajouter ses pages. Des dossiers choisis ou exclus s’appliquent aussi à elles.

Le [calcul de couverture](../src/insights.ts) distingue plusieurs situations.

| Observation                                                               | Interprétation                                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| URL déclarée et réponse disponible                                        | La cible a été vérifiée. Sillage signale les statuts HTTP à partir de 300 et les pages marquées `noindex`.                                                         |
| URL déclarée sans réponse exploitable                                     | Budget atteint, exclusion par `robots.txt` ou échec de lecture possible. Son état reste inconnu.                                                                   |
| Page HTML en 200 déclarée sans lien entrant observé depuis une autre page | Candidate à une vérification du maillage, sauf pour la page de départ. Une page inaccessible au robot ou un lien ajouté par JavaScript peut expliquer le résultat. |
| Page HTML en 200 observée hors du sitemap                                 | Vérifier si son omission est intentionnelle et si tous les fichiers de l’index ont pu être lus.                                                                    |

Par exemple, si le menu relie l’accueil à `/blog` et que le sitemap déclare aussi `/catalogue`, le moteur peut découvrir cette dernière page par le XML seul. Même avec une réponse 200, il faut rechercher un lien entrant dans le périmètre pertinent avant de conclure qu’elle est orpheline.

![Une page du sitemap de démonstration sans lien entrant observé](sitemap.png)

## Formats acceptés

Le [lecteur XML](../src/sitemap.ts) suit les chemins `urlset/url/loc` et `sitemapindex/sitemap/loc`. Il accepte l’espace de noms du [protocole Sitemaps 0.9](https://www.sitemaps.org/protocol.html), avec ou sans préfixe, et tolère les documents sans espace de noms. Les balises d’extensions comme `image:loc` ne créent pas de pages.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://boutique.test/blog</loc></url>
  <url><loc>https://boutique.test/catalogue?type=bois&amp;tri=prix</loc></url>
</urlset>
```

Le parseur décode les entités XML prédéfinies, les références numériques et les sections CDATA. Une déclaration DTD, une entité inconnue ou une erreur de syntaxe invalide le document entier. Aucune entité externe n’est chargée. Les entrées sans `loc` unique, avec un élément imbriqué dans `loc` ou une adresse relative sont écartées. Lire une adresse dans le sitemap n’implique aucune requête vers cette page.

### Fichiers gzip

L’adresse `https://boutique.test/sitemap.xml.gz` peut désigner une liste de pages ou un index. Chaque document est traité séparément. Un index peut donc mélanger des fichiers XML ordinaires et des fichiers compressés.

Le [décodeur](../src/decode.ts) reconnaît le suffixe `.gz`, les types MIME `application/gzip` et `application/x-gzip` et l’en-tête HTTP `Content-Encoding: gzip`. Même si plusieurs de ces indications sont présentes, Sillage ne décompresse le fichier qu’une fois. Les encodages combinés, les archives imbriquées ou endommagées et le XML qui ne respecte pas UTF-8 entraînent une erreur sur ce seul document. Le lecteur poursuit les autres branches de l’index.

Le téléchargement s’arrête au-delà de 2 Mio. [Node.js zlib](https://nodejs.org/api/zlib.html#class-options) limite aussi à 2 Mio la sortie de `gunzipSync` avec `maxOutputLength`. Ainsi, un fichier de 300 Kio qui produit 3 Mio de XML dépasse le budget. Dans ce cas, répartir les URL entre plusieurs sitemaps plus petits et fournir leur index. Ces règles de décompression concernent uniquement les sitemaps. Pour les pages HTML, les scripts et `robots.txt`, le moteur demande et accepte uniquement des corps sans compression HTTP.

## Périmètre et budgets de la version 0.3

Toutes les lectures passent par le transport du crawler. Les sitemaps enfants et les redirections doivent rester sur le même schéma HTTP(S), le même hôte public et le même port que l’origine de départ. Le lecteur refuse les identifiants dans les URL, retire les fragments et conserve les paramètres. Il vérifie `robots.txt` avant chaque requête de document. Les URL de page déclarées restent visibles dans le rapport même si le crawler est ensuite empêché de les visiter.

| Ressource             | Limite de Sillage                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| URL de page déclarées | 10 000 URL distinctes sur l’ensemble des fichiers, dans l’ordre de découverte. Le budget du crawl peut être inférieur.                                 |
| Documents             | 25 emplacements au total, racine comprise. Parcours des index en largeur, de la profondeur 0 à 3.                                                      |
| Redirections          | Cinq sauts maximum par document. Les cycles et les lectures répétées sont bloqués.                                                                     |
| XML                   | 2 Mio par document reçu, 2 Mio après décompression éventuelle et 64 niveaux de balises.                                                                |
| Réponses HTTP         | Le lecteur attend un document en 200. Un 429 ou un 503 interrompt le parcours. Les autres erreurs permettent de poursuivre les branches indépendantes. |

Dans une capture JSON, `sitemap.url` désigne la racine demandée, `urls` contient les adresses de page uniques et `files` compte les documents ayant fait l’objet d’une tentative de lecture, échecs compris. Une redirection ne compte pas comme un nouveau document. `skipped` inclut les entrées ou documents écartés, y compris les doublons. Ce compteur ne mesure donc pas le nombre de pages manquantes. `errors` contient les diagnostics. Une erreur de sitemap ajoute le motif de couverture partielle `sitemap` au crawl. La capture brute peut contenir des paramètres confidentiels.

Pour vérifier ces comportements sans réseau, exécuter `node --test tests/sitemap.test.ts tests/decode.test.ts`. Les [tests du lecteur](../tests/sitemap.test.ts) injectent des réponses synthétiques. Les [tests de décodage](../tests/decode.test.ts) construisent les archives en mémoire et vérifient les deux plafonds indépendamment.
