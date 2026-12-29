# Suivre un site dans le temps

**Outils → Suivi montre la santé d’un site d’un audit à l’autre, puis ce qui a changé entre deux visites.** Tu y retrouves les problèmes apparus ou résolus et les pages ajoutées, retirées ou modifiées. Tout se calcule sur ton Mac, à partir des audits déjà enregistrés.

L’écran arrive avec [Sillage Native](native.md) 0.5.0-beta.9. Sillage classique ne le propose pas encore.

## Essayer sur la démonstration

1. Ouvre **Démonstration**, puis **Outils → Suivi**. La santé est à 61 %, soit 4 points de moins qu’à la visite précédente.
2. Sous **Problèmes apparus**, ouvre **Lien interne en erreur**. Deux pages mènent maintenant à `/lampe-iris`, qui répond 404.
3. Choisis **Pages modifiées**, puis **Titres modifiés**. Le titre de `/nuancier` s’affiche avant et après. Il est devenu vide.
4. Dans le menu **Santé**, choisis **Titre absent ou vide**. La courbe suit ce seul contrôle.

## Lire la courbe

**La santé est la part des pages lues sans aucune erreur.** Les avertissements n’y comptent pas. Une seule page en erreur suffit à la garder sous 100 %. Le menu propose aussi les pages lues, celles qui ont une erreur ou un avertissement, et chaque contrôle qui a trouvé quelque chose.

- Un point est un audit. Clique dessus pour voir ce qu’il a changé, ou utilise les flèches puis Entrée.
- Un point creux est une visite partielle. Survole-le pour lire sa date et son nombre d’URL.
- Les points sont à égale distance, quel que soit le temps entre deux visites.

**La courbe ne relie que des audits qui se comparent.** L’écran dit combien d’audits de cette adresse n’y sont pas.

| Écarté de la courbe | Pourquoi |
|---|---|
| Un audit d’un autre [serveur](serveurs.md) | Une préproduction n’est pas le site en ligne. Elle a sa propre courbe. |
| Un audit fait avec d’autres [réglages](crawl.md) | Quelques dossiers, une liste ou la version mobile ne montrent pas les mêmes pages. |
| Une visite arrêtée avant la moitié des pages | Elle en dit trop peu. |
| Un audit qui n’a pas fait les mêmes contrôles | Des images contrôlées d’un seul côté feraient baisser la santé sans que le site ait changé. Un sitemap lu d’un seul côté fausse de même les avertissements. |

Une mesure absente laisse un vide. Elle ne devient jamais un zéro.

**Ton [tri](tri.md) vaut pour toute la courbe.** Un contrôle ignoré aujourd’hui disparaît aussi des anciens audits, et un contrôle que tu crées s’y applique.

## Lire ce qui a changé

| Partie | Ce qu’elle contient |
|---|---|
| Problèmes apparus | Un défaut absent de l’audit d’avant, sur une page connue ou nouvelle. Un nouveau lien cassé compte aussi sur une page qui en avait déjà un. |
| Problèmes résolus | Le défaut a disparu d’une page relue. « Adresse retirée » désigne une adresse déjà en erreur ou redirigée, qui a quitté le site. |
| Pages ajoutées | Des pages nouvelles, ou rétablies après une suppression ou une redirection. |
| Pages retirées | Elles répondent 404 ou 410, redirigent, ou plus aucune page lue n’y mène. |
| Pages modifiées | Titre, méta-description, H1, canonique, noindex ajouté ou retiré, et texte largement modifié. |
| Non vérifié | L’un des deux audits n’a pas pu lire la page ou faire le contrôle. Rien n’y est dit nouveau, corrigé ou retiré. |

**Supprimer une page ne corrige pas ses défauts.** Ceux d’une page qui répondait bien se comptent à part, sous « Partis avec leur page ».

Un problème apparu propose **Voir dans l’audit technique**, où tu peux l’ignorer ou le cocher, et [**Copier en ticket**](tri.md#copier-en-ticket).

Les menus **Avant** et **Après** choisissent deux autres audits. Pour fixer un seuil et exporter un verdict, utilise [Comparer](../README.md#lire-un-contrôle).

### Quand un texte est « largement modifié »

Sillage ne garde pas le texte des pages. Il compare leur nombre de mots et une empreinte de 64 bits, qui varie peu quand le texte varie peu. Une page est signalée si plus de 12 bits ont changé, ou si son nombre de mots a été multiplié ou divisé par 1,5. Sur 300 mots, en réécrire la moitié suffit presque toujours, un cinquième environ une fois sur deux. Ni une petite retouche, ni une page de moins de 50 mots ne sont signalées.

## Être prévenu

Une [visite planifiée](automatisation.md#être-prévenu) refait le crawl chaque jour ou chaque semaine, le place sur la courbe et t’avertit d’une nouvelle erreur.

## Demander au chat ou à un agent

Le chat répond à « Qu’est-ce qui a changé ? », « Quels titres ont changé ? » ou « Quelle est la santé du site ? ». Un agent y répond avec trois [outils](mcp.md#outils).

| Outil | Ce qu’il donne |
|---|---|
| `list_audits {"health":true}` | La santé de chaque audit, et lesquels se comparent à l’audit ouvert |
| `audit_changes` | Les défauts nouveaux, persistants, résolus ou partis avec leur page |
| `page_changes` | Les pages ajoutées, retirées ou modifiées, avec leur titre ou leur description avant et après |

## Limites

- Chaque changement montre ses 1 000 premières preuves. Le total reste exact.
- Les mesures se recalculent à chaque ouverture, avec les règles d’aujourd’hui. Rien ne s’ajoute sur le disque. La courbe de 180 audits se remplit [en quelques secondes](performance.md#courbe-du-suivi). Un audit trop ancien pour un contrôle manque à la courbe de ce contrôle.
- Un changement ne dit ni sa cause, ni son effet dans Google. Le tableau [En perte](google.md#les-huit-tableaux) rapproche les clics perdus et les défauts de chaque page.
