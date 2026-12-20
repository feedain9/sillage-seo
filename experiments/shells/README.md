# Comparer les coques Tauri et Electron sur macOS

Cette expérience mesure le délai de démarrage et le poids des deux coques qui affichent la démo de Sillage. Elle ouvre brièvement douze fenêtres successives et n’installe aucune application.

## Reproduire la mesure

Utiliser une session graphique macOS, Node.js 24.13 ou supérieur, les dépendances du dépôt installées par `npm ci`, Rust stable et les outils de développement Apple. Depuis ce dossier, deux niveaux sous la racine du dépôt, exécuter les commandes suivantes.

```sh
node prepare.mjs
cargo build --release --locked --offline
node bench.mjs > results.json
```

Si le cache Rust est vide, exécuter au préalable `cargo fetch --locked` avec accès au registre. Après une modification de l’interface, reprendre les trois commandes pour reconstruire les deux coques avec les mêmes ressources. Garder la session déverrouillée et éviter les tâches lourdes durant les mesures.

## Ce qui est mesuré

- Le script de préparation crée la démo fictive avec `demo()` et compile `desktop/ui.tsx` en mode production. Le navigateur reçoit une façade locale de `window.sillage`, avec des données en mémoire uniquement. Il ne dispose d’aucune commande de crawl ni de connexion à un assistant.
- Tauri embarque les fichiers web dans le binaire Rust et utilise WKWebView en navigation privée. Electron lance le binaire fourni par le dépôt avec le même HTML, le même JavaScript et les mêmes styles. Chaque processus reçoit un profil temporaire distinct et un environnement réduit. Les fenêtres s’ouvrent sans prendre le focus. Le ralentissement des animations en arrière-plan est désactivé dans la fenêtre de test Electron pour éviter de suspendre la mesure si elle est recouverte.
- Le chronomètre du parent part juste avant la création du processus. Une fois les 24 lignes présentes, le navigateur attend deux rappels de `requestAnimationFrame` puis vérifie la hauteur de la première ligne. Le titre du document sert de signal à la coque native. Le chronomètre s’arrête à la réception de ce signal sur la sortie standard. Il s’agit d’un indicateur de rendu, sans capture des pixels à l’écran.
- Un premier lancement par moteur sert au préchauffage. Cinq paires suivent, en inversant l’ordre à chaque paire. Le JSON contient les cinq durées brutes et les médianes en millisecondes.
- Les tailles en octets correspondent au binaire Rust avec interface intégrée et à la somme des fichiers d’Electron.app, de son script et de l’interface, hors liens symboliques. Le WebKit fourni par macOS est exclu. Ces chiffres décrivent les coques des prototypes, sans installateur, moteur de crawl, dépendances du serveur local ni navigateur supplémentaire pour les sites JavaScript.

## Limites

Le test dépend de la charge du Mac et des caches du système. Cinq essais renseignent sur la variabilité locale. Ils ne mesurent ni le débit du crawl, ni le temps de réponse du chat, ni l’utilisation mémoire. Une mesure de la mémoire limitée au processus principal omettrait notamment les processus WebKit et Chromium qui assurent le rendu.
