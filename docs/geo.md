# Audit GEO

Sillage examine ce que le site publie pour les moteurs de recherche et les robots d’IA. L’audit aide à répondre à trois questions. Un robot a-t-il le droit de visiter cette URL selon `robots.txt` ? La page présente-t-elle un obstacle technique à l’indexation ? Quels passages et quelles références méritent une relecture ?

L’analyse est locale. Elle ne lance aucune requête auprès d’un moteur d’IA et ne mesure aucune citation, part de voix ou position. Elle ne produit pas de note de visibilité. Pour savoir si Google montre une page dans ses réponses, et combien de visites viennent de ChatGPT ou de Gemini, ouvre [**Outils → Google**](google.md#les-huit-tableaux). [Google décrit les principes de référencement utiles aux fonctionnalités génératives](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).

![Décisions robots.txt par agent et par URL sur la démonstration](geo.png)

## Essai hors ligne

Ouvrir la démonstration puis **Outils → Audit GEO**. Choisir **OAI-SearchBot** et **Refus du robot choisi**. Sur les 24 URL, deux sont concernées. Sélectionner `/atelier` pour voir la directive correspondante et ouvrir la fiche. Sur `/prive`, le robot de Sillage est lui-même exclu. Seule la règle d’accès est observable.

Changer le filtre en **Syntaxe JSON incorrecte** pour retrouver `/le-bois`. Sur les 17 documents HTML analysés, trois contiennent du JSON-LD. Une erreur de syntaxe est présente. Le filtre **Avec référence externe** isole `/journal`.

```sh
node src/cli.ts geo --demo
node src/cli.ts demo 'Quelles URL sont refusées à Claude-SearchBot ?'
node src/cli.ts demo 'Quelles pages ont du JSON-LD invalide ?'
node src/cli.ts geo audit.json > geo.json
```

La commande `geo` renvoie les compteurs dans `summary`, les décisions par agent dans `robots` et les preuves par URL dans `rows`. Le JSON local contient les URL complètes. Pour une diffusion à un client, consulter [les rapports personnalisés](rapports.md).

## Règles d’accès

| Usage documenté | Agents examinés | Documentation officielle |
|---|---|---|
| Recherche | `OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot` | [OpenAI](https://developers.openai.com/api/docs/bots), [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers) |
| Visite demandée par une personne à son assistant | `ChatGPT-User`, `Claude-User`, `Perplexity-User` | Les mêmes pages |
| Collecte pouvant servir à l’entraînement | `GPTBot`, `ClaudeBot`, `Google-Extended`, `__usage_ai-training` | Les mêmes pages, [Google](https://developers.google.com/crawling/docs/google-extended) et le [projet de norme](https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal) |

- **Une visite demandée peut passer outre.** OpenAI et Perplexity préviennent que `robots.txt` ne s’applique pas toujours à `ChatGPT-User` et `Perplexity-User`. Anthropic dit que `Claude-User` le respecte.
- **`Google-Extended` ne visite rien.** Ce nom règle seulement l’usage de tes pages par Gemini, entraînement et réponses compris. Il ne change rien à la recherche Google. Pour les AI Overviews et le Mode IA, le réglage se trouve dans Search Console.
- **`__usage_ai-training` est une préférence commune contre l’entraînement.** Anthropic la reconnaît depuis le 30 octobre 2026 et Google l’annonce pour début 2027. Une règle écrite pour tous les robots (`*`) ne la concerne pas. Un groupe au nom de `ClaudeBot` ou de `Google-Extended` passe avant elle.

Sillage effectue les requêtes sous son propre nom. Il applique localement `robots-parser` pour chaque agent à chaque URL, paramètres compris. Le numéro de ligne correspond à la directive retenue dans le fichier lu au moment de la visite. Après une reprise, le site peut avoir changé ses règles entre deux URL. En cas de doute, relever le fichier actuel puis relancer un crawl complet.

- **Accord par défaut** indique qu’aucune restriction applicable n’a été identifiée. Une réponse 404 ou 410 pour `robots.txt` est traitée comme un fichier vide.
- **Refus** indique une directive applicable. Un refus à des fins d’entraînement peut être volontaire et n’entre pas dans le compteur des restrictions de recherche. Une URL refusée par plusieurs robots de recherche compte une seule fois dans ce compteur.
- **Inconnu** indique qu’aucune décision exploitable n’est disponible. Une erreur de lecture de `robots.txt` interrompt les visites. Les captures 0.3 et antérieures ne possèdent pas de collecte GEO. Celles d’avant la 0.5.0-beta.9 ne connaissent que `OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`, `GPTBot` et `ClaudeBot`. Relancer le crawl complète ces données.

Un accord ne garantit pas l’accès réel. Le pare-feu, un contrôle d’identité ou une réponse différente selon l’agent peuvent intervenir. Les signaux distincts des directives `Allow` et `Disallow` sortent du périmètre. Avant toute modification, vérifier la politique d’accès et les journaux côté serveur.

## Preuves sur la page

| Mesure                           | Interprétation et vérification                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTML 200 sans exclusion repérée  | Réponse HTML 200 exploitable, aucune directive générique `noindex` dans les métadonnées ou `X-Robots-Tag`, canonique absente ou identique. Vérifier la canonique retenue et l’indexation effective séparément. Consulter la [documentation de Google sur noindex](https://developers.google.com/search/docs/crawling-indexing/block-indexing).                                                            |
| JSON-LD                          | Nombre de blocs `application/ld+json`, erreurs de syntaxe JSON, types simples déclarés à la racine ou dans `@graph`. Comparer les valeurs aux informations publiées et contrôler les [critères applicables aux données structurées](https://developers.google.com/search/docs/appearance/structured-data/sd-policies). La validité du schéma et l’éligibilité aux résultats enrichis restent à contrôler. |
| Structure                        | Nombre de balises H2 et de paragraphes contenant des mots. Vérifier que les intertitres expliquent le plan du document.                                                                                                                                                                                                                                                                                   |
| Passages                         | Paragraphes de 20 à 120 mots inclus. Ce choix interne permet de repérer des paragraphes courts à relire. Il ne correspond à aucune longueur optimale de citation. Le découpage par mots convient mal aux écritures sans séparation.                                                                                                                                                                       |
| Références externes potentielles | URL HTTP(S) distinctes d’une autre origine présentes dans un lien de paragraphe, citation ou élément `cite`, ou dans l’attribut `cite` de `q` et `blockquote`. Les fragments sont ignorés. Ouvrir la page puis vérifier la source, son autorité et le lien avec l’affirmation. Une référence peut être commerciale ou sans rapport avec le sujet.                                                         |

Le collecteur utilise l’arbre HTML déjà analysé, après rendu si celui-ci est activé et réussi. Seuls les documents HTML 200 lisibles produisent des mesures éditoriales. Pour la structure, les passages et les références, les zones `nav`, `header`, `aside`, `footer`, les éléments `hidden` et les scripts sont exclus. L’affichage CSS réel peut différer. Les liens externes ne déclenchent aucun téléchargement.

La lecture JSON-LD est bornée à 16 blocs, 64 Kio par bloc, 256 entrées par bloc et 12 noms de types distincts par page. Les noms simples de 64 caractères au plus sont retenus. Les dépassements de budget signalent une lecture partielle. Aucun contexte distant n’est chargé. Le compteur de références s’arrête à 256.

Les champs GEO stockent les décisions, les numéros de ligne, des compteurs et les noms de types. Les paragraphes, les URL de référence et le JSON-LD brut ne sont pas ajoutés à la capture. Le chat local peut sélectionner les URL concernées. Pour le chat externe, la fonction `geoStats` expose uniquement des compteurs à libellés fixes. La question saisie par l’utilisateur peut elle-même révéler des informations.
