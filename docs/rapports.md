# Rapports personnalisés

Sélectionner un audit enregistré puis ouvrir **Outils → Rapports**. Renseigner l’agence et le client, choisir les sections, puis vérifier l’aperçu. **Exporter HTML** crée un document autonome ouvrable hors connexion. **Exporter PDF** imprime la même version sur des pages A4 dans l’application. Les deux exports utilisent les données enregistrées. Aucun nouveau crawl ni appel à un assistant n’est nécessaire.

L’aperçu affiche un extrait comprenant au plus trois actions et cinq URL. Cliquer sur une URL pour ouvrir la fiche d’origine. Le rapport exporté inclut les lignes retenues jusqu’au plafond choisi. La date affichée correspond à la capture, en UTC. Les résultats portent sur le périmètre exploré. Une interruption de collecte apparaît en tête du document.

![Personnalisation et aperçu sur le site fictif Maison Orme](rapport.png)

## Exemple en ligne de commande

Créer un fichier `options.json` avec les champs à personnaliser.

```json
{
  "agency": "Studio Exemple",
  "client": "Maison Orme",
  "sections": ["summary", "seo", "geo", "actions"],
  "priority": "all",
  "filter": "",
  "redact": true,
  "limit": 50
}
```

```sh
node src/cli.ts report --demo options.json > rapport.html
node src/cli.ts report audit.json > rapport-complet.html
```

La CLI fusionne les options indiquées avec les valeurs par défaut. Le fichier d’options est limité à 64 Kio. Les propriétés inconnues, valeurs invalides et sections en double sont refusées. Pour intégrer le moteur en TypeScript, appeler `reportHtml(crawl, { ...defaultReportOptions, client: 'Maison Orme' })` depuis `src/report.ts`.

| Champ              | Valeurs acceptées                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agency`, `client` | Texte simple, 100 caractères chacun. Par défaut, le nom affiché est Sillage et le client est omis.                                                    |
| `sections`         | Une ou plusieurs sections parmi `summary`, `seo`, `geo`, `actions`. Toutes sont incluses par défaut.                                                  |
| `priority`         | `all` par défaut, ou `high`, `medium`, `low` pour ne retenir que les constats de la priorité indiquée.                                                |
| `filter`           | Fragment littéral d’URL de 256 caractères au plus. Recherche sans distinction de casse sur les URL complètes, avant masquage. Valeur vide par défaut. |
| `redact`           | `true` masque les paramètres d’URL par défaut. `false` les conserve. Les fragments sont toujours retirés.                                             |
| `limit`            | Entier de 1 à 500. Le tableau est limité à 50 URL par défaut.                                                                                         |

## Lecture du rapport

Le filtre URL s’applique à la synthèse, aux compteurs [GEO](geo.md) et au détail. Les contrôles de titres dupliqués et de liens cassés conservent le contexte de la capture complète. Ainsi, `"filter": "/collection"` et `"priority": "high"` retiennent la page de collection de la démo, même si sa cible en erreur est hors filtre.

La priorité concerne les constats et les actions. Les compteurs de synthèse et GEO restent calculés sur l’ensemble des URL retenues par le filtre de texte. Les lignes sont ordonnées selon la priorité la plus élevée parmi les constats retenus, puis dans l’ordre du crawl. Le tableau précise le nombre affiché et le total disponible.

| Priorité | Contrôles concernés                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Haute    | Erreur HTTP, source de lien vers une erreur HTTP, échec de lecture                                                                   |
| Moyenne  | Titre absent ou dupliqué, H1 absent, syntaxe JSON incorrecte dans un bloc JSON-LD                                                    |
| Basse    | Description ou canonique absente, redirection, noindex, restriction dans robots.txt, canonique différente, analyse JSON-LD partielle |

Ces priorités servent au tri. Une exclusion volontaire peut être parfaitement adaptée. Les seules restrictions d’entraînement ne déclenchent aucune action. Une ligne sans constat priorisé est indiquée comme observation quand toutes les priorités sont affichées.

Dans la fenêtre, un constat [ignoré](tri.md) ne figure pas dans le rapport. L’en-tête en donne le nombre. Les contrôles créés pour ce site rejoignent les constats et le plan d’action, avec une priorité haute, moyenne ou basse selon leur gravité. En ligne de commande, `report` lit un fichier et ne connaît pas ce tri.

Le plan d’action regroupe les conseils par nombre d’URL dans le tableau exporté. Il respecte les sections de contrôle sélectionnées. Si seule la section d’actions est choisie, les contrôles SEO et GEO alimentent ensemble le plan.

## Confidentialité

Le HTML inclut les styles dans le document et interdit les scripts ainsi que les ressources distantes. Les URL sont présentées comme du texte. Les titres, descriptions, contenus des pages et valeurs brutes du filtre ne figurent pas dans le document. Plusieurs URL distinctes peuvent devenir visuellement identiques après retrait des paramètres. Les chemins, les noms renseignés et le domaine restent visibles. Vérifier le fichier avant de le partager.
