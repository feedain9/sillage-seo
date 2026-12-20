# Historique des versions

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
