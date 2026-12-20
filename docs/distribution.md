# Partager et maintenir Sillage

## Partager les sources

Cloner le [dépôt public](https://github.com/feedain9/sillage-seo) avec `git clone https://github.com/feedain9/sillage-seo.git`. Le ZIP contient les sources et les fichiers de collaboration sous `.github`. Le bundle conserve l’historique Git et permet une copie hors ligne.

```sh
git clone Sillage-0.4.2.bundle Sillage
cd Sillage
git fsck --full
git status
git tag --list
```

Après le clonage hors ligne, Git utilise le fichier local comme origine. Pour récupérer les mises à jour du dépôt public, exécuter `git remote set-url origin https://github.com/feedain9/sillage-seo.git` puis `git fetch --tags`.

## Vérifications d’une version

1. Vérifier les informations de version dans le manifeste npm, le fichier de verrouillage et [l’historique des versions](../CHANGELOG.md). Partir d’un arbre Git propre.
2. Sur Mac Apple Silicon, reprendre [les instructions de démarrage](../README.md#démarrer-depuis-le-dépôt) puis exécuter `npm run test:desktop` et `npm run benchmark`. Conserver les conditions de mesure avec les résultats.
3. Vérifier les licences de toutes les dépendances embarquées et les [mentions tierces](../third-party/README.md). Examiner les changements des CLI facultatifs. Ne joindre aucun identifiant, contenu client ou fichier de progression.
4. Exécuter `npm run package:mac`. Vérifier les parcours de bureau avec le binaire du DMG selon [le guide de contribution](../CONTRIBUTING.md). Tester une installation propre et une mise à niveau sur des profils de test.
5. Pour une diffusion du binaire au public, prévoir la signature Developer ID et la [notarisation Apple](https://www.electronjs.org/docs/latest/tutorial/code-signing). La commande fournie utilise une signature ad hoc locale. Les restrictions de macOS sur les téléchargements peuvent donc empêcher l’ouverture du DMG sur un autre Mac.

### Produire les archives depuis une branche publique

Les commandes suivantes supposent que le tag existe et que `main` pointe sur le commit à livrer. Le bundle inclut l’historique de ces références, avec leurs métadonnées Git. Examiner cet historique avant tout partage.

```sh
version=$(node -p "require('./package.json').version")
mkdir -p dist
git archive --prefix="Sillage-$version/" --format=zip -o "dist/Sillage-$version-sources.zip" "v$version"
git bundle create "dist/Sillage-$version.bundle" HEAD refs/heads/main --tags
git bundle verify "dist/Sillage-$version.bundle"
cp dist/Sillage-arm64.dmg "dist/Sillage-$version-arm64.dmg"
cd dist
shasum -a 256 "Sillage-$version-sources.zip" "Sillage-$version.bundle" "Sillage-$version-arm64.dmg" > "SHA256SUMS-$version.txt"
shasum -a 256 -c "SHA256SUMS-$version.txt"
```

## Préparer GitHub

- Activer les issues et vérifier les étiquettes `bug` et `enhancement`. Les formulaires demandent des cas reproductibles sur des données fictives.
- Activer les signalements privés ou fournir un canal aux contributeurs, selon [SECURITY.md](../SECURITY.md).
- Examiner [le workflow](../.github/workflows/ci.yml) et la consommation de minutes macOS avant d’activer Actions. Il utilise un runner Apple Silicon et Node 24, des permissions en lecture et des actions épinglées. Il exécute les tests et produit un DMG de contrôle sans le publier.
- Une fois la vérification distante réussie, envisager de la rendre obligatoire sur `main`. Les protections de branche et les signalements privés sont des réglages de l’hébergeur.
